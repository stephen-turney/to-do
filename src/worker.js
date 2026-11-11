import { DurableObject } from 'cloudflare:workers';
import { applyOperation, validateOperation } from '../app/dist/operations.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK } from '../app/dist/attachments.js';
import { nextRollover, rolloverCompletedTasks } from '../app/dist/completion.js';

const STORAGE_KEY = 'shared-list';
const MAX_BODY_BYTES = 1024 * 1024;
const apiPaths = new Set(['/api/list', '/api/sync']);
const encoder = new TextEncoder();
const attachmentPath = /^\/api\/tasks\/([A-Za-z0-9_-]{1,128})\/attachments\/([A-Za-z0-9_-]{1,128})$/;
const CLEANUP_PREFIX = 'attachment-cleanup:';
const mappingKey = (taskId, fileId) => `attachment:${taskId}:${fileId}`;
const cleanupKey = key => `${CLEANUP_PREFIX}${key}`;
const cleanupJob = (key, taskId, fileId, after = Date.now()) => ({ key, taskId, fileId, after });

const initialState = () => ({ revision: 0, tasks: [] });
const snapshot = state => ({ revision: state.revision, tasks: state.tasks });
const json = (value, status = 200, headers = {}) => Response.json(value, {
  status,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

class RequestError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function readBytes(request, maximum, message) {
  if (Number(request.headers.get('Content-Length')) > maximum) throw new RequestError(message, 413);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) { await reader.cancel(); throw new RequestError(message, 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function readOperation(request) {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new RequestError('Send list actions as JSON.', 415);
  }
  const bytes = await readBytes(request, MAX_BODY_BYTES, 'List action is too large.');
  let input;
  try { input = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new RequestError('Invalid JSON list action.'); }
  if (!input || typeof input !== 'object' || typeof input.operationId !== 'string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(input.operationId)) throw new RequestError('Invalid operation ID.');
  return { operationId: input.operationId, action: validateOperation(input.action) };
}

function uploadName(request) {
  let name;
  try { name = decodeURIComponent(request.headers.get('X-File-Name') || ''); }
  catch { throw new RequestError('Invalid filename.'); }
  if (!name.trim() || name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(name)) throw new RequestError('Invalid filename.');
  return name;
}

function uploadType(request) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
  return type.length <= 255 && /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(type) ? type : 'application/octet-stream';
}

function assertStateSize(state) {
  if (encoder.encode(JSON.stringify(state)).byteLength > MAX_BODY_BYTES) throw new RequestError('The list has reached its storage limit.', 413);
}

export class SharedList extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.bucket = env.ATTACHMENTS;
    this.uploadTail = Promise.resolve();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // Recover daily rollover and cleanup work after restarts or hibernation.
    ctx.blockConcurrencyWhile(async () => {
      await this.rollover();
      await this.scheduleAlarm();
    });
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    try {
      // Catch up before serving reads or accepting edits if an alarm was delayed.
      await this.rollover();
      const attachment = pathname.match(attachmentPath);
      if (attachment) {
        const [, taskId, fileId] = attachment;
        if (request.method === 'GET') return await this.downloadAttachment(taskId, fileId);
        if (request.method === 'DELETE') return await this.deleteAttachment(taskId, fileId);
        if (request.method === 'PUT') {
          // Read at most one bounded file body at a time, while ordinary task
          // edits remain free to proceed during the upload's network I/O.
          const upload = this.uploadTail.then(() => this.uploadAttachment(request, taskId, fileId));
          this.uploadTail = upload.catch(() => {});
          return await upload;
        }
        return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, PUT, DELETE' });
      }
      if (pathname === '/api/sync') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET' });
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'A WebSocket connection is required.' }, 426);
        const state = await this.ctx.storage.get(STORAGE_KEY) || initialState();
        const [client, server] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server);
        server.send(JSON.stringify(snapshot(state)));
        return new Response(null, { status: 101, webSocket: client });
      }
      if (pathname !== '/api/list') return json({ error: 'Not found.' }, 404);
      if (request.method === 'GET') return json(snapshot(await this.ctx.storage.get(STORAGE_KEY) || initialState()));
      if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
      const { operationId, action } = await readOperation(request);
      const result = await this.ctx.storage.transaction(async transaction => {
        let state = await transaction.get(STORAGE_KEY) || initialState();
        // Keep receipts separately from the list so a device reconnecting after
        // a long absence can never replay an acknowledged edit as a new one.
        // Convert receipts from the earlier bounded local-development format.
        if (Array.isArray(state.processed)) {
          for (let offset = 0; offset < state.processed.length; offset += 128) {
            const receipts = Object.fromEntries(state.processed.slice(offset, offset + 128)
              .map(id => [`operation:${id}`, true]));
            await transaction.put(receipts);
          }
          state = snapshot(state);
          await transaction.put(STORAGE_KEY, state);
        }
        const receiptKey = `operation:${operationId}`;
        if (await transaction.get(receiptKey)) return { state, changed: false };
        // Import only into a brand-new shared list. A stale browser must never
        // restore tasks that were intentionally deleted from an existing list.
        const applied = action.type === 'import' && state.revision !== 0
          ? state.tasks : applyOperation(state.tasks, action);
        const tasks = rolloverCompletedTasks(applied);
        const changed = JSON.stringify(tasks) !== JSON.stringify(state.tasks);
        const next = {
          revision: state.revision + (changed ? 1 : 0), tasks,
        };
        assertStateSize(next);
        let cleanupQueued = false;
        if (action.type === 'delete') {
          const removed = state.tasks.find(task => task.id === action.id);
          for (const file of removed?.attachments || []) {
            const key = mappingKey(removed.id, file.id);
            const mapping = await transaction.get(key);
            await transaction.put(key, { deleted: true });
            if (mapping?.key) {
              await transaction.put(cleanupKey(mapping.key), cleanupJob(mapping.key, removed.id, file.id));
              cleanupQueued = true;
            }
          }
        }
        await transaction.put({ [STORAGE_KEY]: next, [receiptKey]: true });
        return { state: next, changed, cleanupQueued };
      });
      const current = snapshot(result.state);
      if (result.changed) this.broadcast(current);
      await this.scheduleAlarm();
      if (result.cleanupQueued) this.ctx.waitUntil(this.cleanUp());
      return json(current);
    } catch (error) {
      if (error instanceof RequestError || error instanceof TypeError) return json({ error: error.message }, error.status || 400);
      console.error('Shared list request failed.', error);
      return json({ error: 'Unable to access the shared list. Please retry.' }, 500);
    }
  }

  async uploadAttachment(request, taskId, fileId) {
    if (!this.bucket) throw new RequestError('File storage is not configured.', 503);
    const name = uploadName(request);
    const type = uploadType(request);
    const existing = await this.ctx.storage.get([STORAGE_KEY, mappingKey(taskId, fileId)]);
    const state = existing.get(STORAGE_KEY) || initialState();
    const task = state.tasks.find(item => item.id === taskId);
    if (!task) throw new RequestError('Task not found.', 404);
    const mapping = existing.get(mappingKey(taskId, fileId));
    if (mapping?.deleted) throw new RequestError('This attachment was removed. Select the file again to upload a new copy.', 410);
    if (mapping?.key && task.attachments?.some(file => file.id === fileId)) return json(snapshot(state));
    if ((task.attachments?.length || 0) >= MAX_ATTACHMENTS_PER_TASK) throw new RequestError('Each task can have up to 10 attachments.', 409);

    const bytes = await readBytes(request, MAX_ATTACHMENT_BYTES, 'Files must be 25 MB or smaller.');
    const metadata = { id: fileId, name, size: bytes.byteLength, type, uploadedAt: new Date().toISOString() };
    const key = `attachments/${taskId}/${fileId}/${crypto.randomUUID()}`;
    // A durable staging job also removes a blob if an upload stops before its
    // metadata is committed. Successful attachment commits cancel this job.
    await this.ctx.storage.put(cleanupKey(key), cleanupJob(key, taskId, fileId, Date.now() + 60 * 60 * 1000));
    await this.scheduleAlarm();
    try {
      await this.bucket.put(key, bytes, { httpMetadata: { contentType: type } });
      const result = await this.ctx.storage.transaction(async transaction => {
        const current = await transaction.get(STORAGE_KEY) || initialState();
        const latest = current.tasks.find(item => item.id === taskId);
        if (!latest) throw new RequestError('Task not found.', 404);
        const saved = await transaction.get(mappingKey(taskId, fileId));
        if (saved?.deleted) throw new RequestError('This attachment was removed.', 410);
        if (saved?.key && latest.attachments?.some(file => file.id === fileId)) return { state: current, duplicate: true };
        if ((latest.attachments?.length || 0) >= MAX_ATTACHMENTS_PER_TASK) throw new RequestError('Each task can have up to 10 attachments.', 409);
        const tasks = current.tasks.map(item => item.id === taskId
          ? { ...item, attachments: [...(item.attachments || []), metadata] } : item);
        const next = { revision: current.revision + 1, tasks };
        assertStateSize(next);
        await transaction.put({ [STORAGE_KEY]: next, [mappingKey(taskId, fileId)]: { key, deleted: false } });
        await transaction.delete(cleanupKey(key));
        return { state: next, duplicate: false };
      });
      if (result.duplicate) await this.discardUpload(key, taskId, fileId);
      else this.broadcast(snapshot(result.state));
      return json(snapshot(result.state));
    } catch (error) {
      await this.discardUpload(key, taskId, fileId);
      throw error;
    }
  }

  async downloadAttachment(taskId, fileId) {
    if (!this.bucket) throw new RequestError('File storage is not configured.', 503);
    const saved = await this.ctx.storage.get([STORAGE_KEY, mappingKey(taskId, fileId)]);
    const task = saved.get(STORAGE_KEY)?.tasks.find(item => item.id === taskId);
    const metadata = task?.attachments?.find(file => file.id === fileId);
    const mapping = saved.get(mappingKey(taskId, fileId));
    if (!metadata || !mapping?.key || mapping.deleted) throw new RequestError('Attachment not found.', 404);
    const object = await this.bucket.get(mapping.key);
    if (!object) throw new RequestError('Attachment not found.', 404);
    const encoded = encodeURIComponent(metadata.name).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(object.body, {
      headers: {
        'Content-Type': metadata.type,
        'Content-Length': String(metadata.size),
        'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  async deleteAttachment(taskId, fileId) {
    const result = await this.ctx.storage.transaction(async transaction => {
      const state = await transaction.get(STORAGE_KEY) || initialState();
      const task = state.tasks.find(item => item.id === taskId);
      if (!task) throw new RequestError('Task not found.', 404);
      const key = mappingKey(taskId, fileId);
      const mapping = await transaction.get(key);
      const changed = task.attachments?.some(file => file.id === fileId) || false;
      const tasks = changed ? state.tasks.map(item => {
        if (item.id !== taskId) return item;
        const { attachments, ...rest } = item;
        const remaining = attachments.filter(file => file.id !== fileId);
        return { ...rest, ...(remaining.length ? { attachments: remaining } : {}) };
      }) : state.tasks;
      const next = { revision: state.revision + (changed ? 1 : 0), tasks };
      await transaction.put({ [STORAGE_KEY]: next, [key]: { deleted: true } });
      if (mapping?.key) await transaction.put(cleanupKey(mapping.key), cleanupJob(mapping.key, taskId, fileId));
      return { state: next, changed, cleanupQueued: Boolean(mapping?.key) };
    });
    const current = snapshot(result.state);
    if (result.changed) this.broadcast(current);
    if (result.cleanupQueued) this.ctx.waitUntil(this.cleanUp());
    return json(current);
  }

  async discardUpload(key, taskId, fileId) {
    await this.ctx.storage.put(cleanupKey(key), cleanupJob(key, taskId, fileId));
    await this.scheduleAlarm();
    this.ctx.waitUntil(this.cleanUp());
  }

  async rollover() {
    const result = await this.ctx.storage.transaction(async transaction => {
      const state = await transaction.get(STORAGE_KEY) || initialState();
      const tasks = rolloverCompletedTasks(state.tasks);
      if (tasks === state.tasks) return { state, changed: false };
      const next = { ...state, revision: state.revision + 1, tasks };
      await transaction.put(STORAGE_KEY, next);
      return { state: next, changed: true };
    });
    if (result.changed) this.broadcast(snapshot(result.state));
    return result.state;
  }

  async scheduleAlarm(retryAt = Infinity) {
    const jobs = this.bucket ? await this.ctx.storage.list({ prefix: CLEANUP_PREFIX }) : new Map();
    const state = await this.ctx.storage.get(STORAGE_KEY);
    const rolloverAt = state?.tasks.some(task => task.completed && !task.archivedAt) ? nextRollover() : Infinity;
    const earliest = [...jobs.values()].reduce((minimum, job) => Math.min(minimum, job.after), Math.min(rolloverAt, retryAt));
    if (!Number.isFinite(earliest)) return;
    const due = Math.max(Date.now() + 100, earliest);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > due) await this.ctx.storage.setAlarm(due);
  }

  async cleanUp() {
    if (!this.bucket) return;
    try {
      // Keep attachment commits from racing a cleanup decision while R2's
      // delete is in flight. This gate covers cleanup only, never file uploads.
      await this.ctx.blockConcurrencyWhile(async () => {
        const jobs = await this.ctx.storage.list({ prefix: CLEANUP_PREFIX });
        const due = [...jobs].filter(([, job]) => job.after <= Date.now())
          .sort(([, first], [, second]) => first.after - second.after).slice(0, 32);
        for (const [receipt, job] of due) {
          const mapping = await this.ctx.storage.get(mappingKey(job.taskId, job.fileId));
          if (mapping?.key === job.key && !mapping.deleted) {
            await this.ctx.storage.delete(receipt);
            continue;
          }
          try {
            await this.bucket.delete(job.key);
            await this.ctx.storage.delete(receipt);
          } catch {
            await this.ctx.storage.put(receipt, { ...job, after: Date.now() + 60_000 });
          }
        }
        await this.scheduleAlarm();
      });
    } catch (error) {
      console.error('Attachment cleanup will retry.', error);
      await this.scheduleAlarm(Date.now() + 60_000);
    }
  }

  async alarm() {
    await this.rollover();
    await this.cleanUp();
    await this.scheduleAlarm();
  }

  broadcast(state) {
    const message = JSON.stringify(state);
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(message); }
      catch { try { socket.close(1011, 'Reconnect to update the list.'); } catch { /* Already closed. */ } }
    }
  }

  webSocketMessage(socket, message) {
    if (message === 'ping') socket.send('pong');
  }

  webSocketClose(socket) {
    try { socket.close(1000); } catch { /* Already closed. */ }
  }

  webSocketError(socket) {
    try { socket.close(1011, 'Reconnect to update the list.'); } catch { /* Already closed. */ }
  }
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (apiPaths.has(pathname) || attachmentPath.test(pathname)) {
      const id = env.TODO_LIST.idFromName('shared-list');
      return env.TODO_LIST.get(id).fetch(request);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'Not found.' }, 404);
    return env.ASSETS.fetch(request);
  },
};
