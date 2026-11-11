import { STORAGE_KEY, normalizeTasks } from './state.js';
import { applyOperation, validateOperation } from './operations.js';

const CACHE_KEY = 'to-do.cache.v1';
const QUEUE_PREFIX = 'to-do.pending.v1.';
const MIGRATED_KEY = 'to-do.migrated.v1';
const uniqueId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Online syncing still works when browser storage is unavailable. */ }
}

function snapshotFrom(value) {
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.tasks)) return null;
  return { revision: value.revision, tasks: normalizeTasks(value.tasks) };
}

function queueKeys() {
  try { return Object.keys(localStorage).filter(key => key.startsWith(QUEUE_PREFIX)); }
  catch { return []; }
}

export class SharedListClient {
  constructor({ onChange = () => {}, onStatus = () => {} } = {}) {
    this.onChange = onChange;
    this.onStatus = onStatus;
    this.legacyTasks = normalizeTasks(readJSON(STORAGE_KEY, []));
    this.snapshot = snapshotFrom(readJSON(CACHE_KEY, null)) ?? { revision: 0, tasks: this.legacyTasks };
    this.pending = [];
    this.loaded = false;
    this.running = false;
    this.flushing = false;
    this.failure = null;
    this.socketLost = false;
    this.retryAttempt = 0;
    this.controllers = new Set();

    // A fresh key per page avoids collisions when a new tab inherits session
    // storage. Reloads recover unfinished edits by adopting stored queues below.
    this.queueKey = `${QUEUE_PREFIX}${uniqueId()}`;

    const seen = new Set();
    // Adopt unfinished edits from earlier tabs as well as this tab's reload.
    // The server deduplicates operation IDs if two tabs retry the same edit.
    for (const key of queueKeys()) {
      const entries = readJSON(key, []);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        try {
          if (!entry || typeof entry.operationId !== 'string' || seen.has(entry.operationId)) continue;
          const action = validateOperation(entry.action);
          this.pending.push({ operationId: entry.operationId, action });
          seen.add(entry.operationId);
        } catch { /* Ignore malformed browser cache entries. */ }
      }
    }
    this.resume = () => {
      if (document.visibilityState === 'hidden') return;
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      void this.refresh();
    };
    this.offline = () => {
      this.failure = 'offline';
      this.emitStatus();
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.emitTasks();
    this.emitStatus();
    window.addEventListener('online', this.resume);
    window.addEventListener('focus', this.resume);
    window.addEventListener('offline', this.offline);
    document.addEventListener('visibilitychange', this.resume);
    void this.refresh();
  }

  stop() {
    this.running = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
    for (const controller of this.controllers) controller.abort();
    window.removeEventListener('online', this.resume);
    window.removeEventListener('focus', this.resume);
    window.removeEventListener('offline', this.offline);
    document.removeEventListener('visibilitychange', this.resume);
  }

  getTasks() {
    return this.pending.reduce((tasks, entry) => {
      if (entry.action.type === 'import' && this.snapshot.revision !== 0) return tasks;
      try { return applyOperation(tasks, entry.action); }
      catch {
        // A remote edit may invalidate an action that was valid when queued.
        // Keep it for a server decision without breaking the remaining edits.
        return tasks;
      }
    }, this.snapshot.tasks);
  }

  dispatch(action) {
    let validated;
    try {
      validated = validateOperation(action);
      applyOperation(this.getTasks(), validated);
    } catch {
      this.failure = 'error';
      this.emitStatus();
      return this.getTasks();
    }
    if (this.failure === 'error') this.failure = null;
    this.pending.push({ operationId: uniqueId(), action: validated });
    this.persistPending();
    this.emitTasks();
    this.emitStatus();
    void this.flush();
    return this.getTasks();
  }

  emitTasks() {
    const tasks = this.getTasks();
    const serialized = JSON.stringify(tasks);
    if (serialized === this.lastTasks) return;
    this.lastTasks = serialized;
    this.onChange(tasks);
  }

  emitStatus() {
    if (!this.running) return;
    const state = this.failure || (this.socketLost ? 'offline' : !this.loaded ? 'loading' : this.pending.length ? 'saving' : 'saved');
    const status = { state, pending: this.pending.length };
    const serialized = JSON.stringify(status);
    if (serialized === this.lastStatus) return;
    this.lastStatus = serialized;
    this.onStatus(status);
  }

  persistPending() {
    try {
      if (this.pending.length) writeJSON(this.queueKey, this.pending);
      else localStorage.removeItem(this.queueKey);
    } catch { /* The queue remains available in memory. */ }
  }

  acknowledge(operationId) {
    this.pending = this.pending.filter(entry => entry.operationId !== operationId);
    for (const key of queueKeys()) {
      const entries = readJSON(key, []);
      if (!Array.isArray(entries)) continue;
      const remaining = entries.filter(entry => entry.operationId !== operationId);
      try {
        if (remaining.length) writeJSON(key, remaining);
        else localStorage.removeItem(key);
      } catch { /* A later retry will be deduplicated by the server. */ }
    }
    this.persistPending();
  }

  acceptSnapshot(value) {
    const snapshot = snapshotFrom(value);
    if (!snapshot) throw new Error('Invalid list response');
    if (this.loaded && snapshot.revision < this.snapshot.revision) return;
    this.snapshot = snapshot;
    this.loaded = true;
    const stored = snapshotFrom(readJSON(CACHE_KEY, null));
    if (!stored || stored.revision <= snapshot.revision) writeJSON(CACHE_KEY, snapshot);
  }

  receiveSnapshot(value) {
    this.acceptSnapshot(value);
    this.emitTasks();
    this.emitStatus();
  }

  migrateLegacy() {
    if (this.migrationChecked) return;
    this.migrationChecked = true;
    if (readJSON(MIGRATED_KEY, false)) return;
    if (this.snapshot.revision > 0 || this.snapshot.tasks.length || !this.legacyTasks.length) {
      writeJSON(MIGRATED_KEY, true);
      return;
    }
    if (!this.pending.some(entry => entry.action.type === 'import')) {
      this.pending.unshift({ operationId: uniqueId(), action: validateOperation({ type: 'import', tasks: this.legacyTasks }) });
      this.persistPending();
    }
  }

  async request(method = 'GET', body) {
    const controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/list', {
        method,
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        const error = new Error(`Unable to sync (${response.status})`);
        error.permanent = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
        throw error;
      }
      return await response.json();
    } finally {
      clearTimeout(timeout);
      this.controllers.delete(controller);
    }
  }

  async refresh() {
    if (!this.running) return;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const snapshot = await this.request();
        if (!this.running) return;
        this.acceptSnapshot(snapshot);
        this.migrateLegacy();
        if (this.failure !== 'error') this.failure = null;
        this.emitTasks();
        this.connect();
        void this.flush();
      } catch (error) {
        if (!this.running) return;
        this.failure = error.permanent ? 'error' : 'offline';
        this.scheduleRetry();
      } finally {
        this.refreshing = null;
        this.emitStatus();
      }
    })();
    return this.refreshing;
  }

  async flush() {
    if (!this.running || !this.loaded || this.flushing || !this.pending.length) return;
    this.flushing = true;
    let rejected = false;
    try {
      while (this.running && this.pending.length) {
        const entry = this.pending[0];
        let snapshot;
        try {
          snapshot = await this.request('POST', entry);
        } catch (error) {
          if (!this.running) return;
          if (!error.permanent) throw error;
          // A rejected edit cannot succeed unchanged. Roll it back and let
          // later valid actions sync instead of poisoning the persistent queue.
          this.acknowledge(entry.operationId);
          this.failure = 'error';
          rejected = true;
          this.emitTasks();
          this.emitStatus();
          continue;
        }
        if (!this.running) return;
        this.acceptSnapshot(snapshot);
        if (entry.action.type === 'import') writeJSON(MIGRATED_KEY, true);
        this.acknowledge(entry.operationId);
        if (this.failure !== 'error') this.failure = null;
        this.emitTasks();
        this.emitStatus();
      }
    } catch (error) {
      if (!this.running) return;
      this.failure = error.permanent ? 'error' : 'offline';
      this.scheduleRetry();
    } finally {
      this.flushing = false;
      this.emitStatus();
      if (rejected && this.running) void this.refresh();
    }
  }

  scheduleRetry() {
    if (!this.running || this.retryTimer) return;
    const delay = Math.min(15000, 1000 * 2 ** Math.min(this.retryAttempt++, 4));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.refresh();
    }, delay);
  }

  connect() {
    if (!this.running || this.socket) return;
    const url = new URL('/api/sync', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      if (!this.running || this.socket !== socket) return socket.close();
      this.socketLost = false;
      this.retryAttempt = 0;
      this.awaitingPong = false;
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.awaitingPong) return socket.close();
        if (socket.readyState === WebSocket.OPEN) {
          this.awaitingPong = true;
          socket.send('ping');
        }
      }, 25000);
      this.emitStatus();
    };
    socket.onmessage = event => {
      if (!this.running || this.socket !== socket) return;
      if (event.data === 'pong') { this.awaitingPong = false; return; }
      try {
        this.acceptSnapshot(JSON.parse(event.data));
        this.emitTasks();
        this.emitStatus();
      } catch { /* Ignore malformed messages and recover on reconnect. */ }
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      clearInterval(this.pingTimer);
      if (!this.running) return;
      this.socketLost = true;
      this.emitStatus();
      this.scheduleRetry();
    };
  }
}
