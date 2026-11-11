import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_TASKS, applyOperation } from '../dist/operations.js';
import { SharedListClient } from '../dist/sync.js';

function browserStorage() {
  const storage = {};
  Object.defineProperties(storage, {
    getItem: { value(key) { return this[key] ?? null; } },
    setItem: { value(key, value) { this[key] = String(value); } },
    removeItem: { value(key) { delete this[key]; } },
  });
  return storage;
}

const task = id => ({ id, text: `Task ${id}`, priority: 'today', completed: false });
const fullList = () => Array.from({ length: MAX_TASKS }, (_, index) => task(`task-${index}`));

async function until(predicate) {
  for (let index = 0; index < 100; index++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Sync condition timed out.');
}

function fixture(t, tasks = []) {
  const originals = new Map();
  const clients = [];
  const sockets = [];
  const statuses = [];
  const server = { snapshot: { revision: 1, tasks }, mode: 'normal', posts: [] };
  const seen = new Set();
  const setGlobal = (key, value) => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  setGlobal('localStorage', browserStorage());
  setGlobal('window', new EventTarget());
  setGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  setGlobal('location', new URL('http://localhost:5173'));
  setGlobal('WebSocket', class {
    static OPEN = 1;
    constructor() {
      this.readyState = 1;
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    close() { this.readyState = 3; this.onclose?.(); }
    send(message) { if (message === 'ping') this.onmessage?.({ data: 'pong' }); }
  });
  setGlobal('fetch', async (_url, options) => {
    if (options.method === 'POST') {
      const entry = JSON.parse(options.body);
      server.posts.push(entry);
      if (server.mode === 'offline') throw new TypeError('Network unavailable.');
      if (server.mode === 'server-error') return new Response('Unavailable', { status: 503 });
      if (!seen.has(entry.operationId)) {
        let next;
        try { next = applyOperation(server.snapshot.tasks, entry.action); }
        catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
        server.snapshot = { revision: server.snapshot.revision + 1, tasks: next };
        seen.add(entry.operationId);
        for (const socket of sockets) {
          if (socket.readyState === 1) socket.onmessage?.({ data: JSON.stringify(server.snapshot) });
        }
      }
    }
    return Response.json(server.snapshot);
  });
  const client = () => {
    const instance = new SharedListClient({ onStatus: value => statuses.push(value) });
    clients.push(instance);
    return instance;
  };
  t.after(() => {
    for (const instance of clients) instance.stop();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { server, statuses, client };
}

test('a locally rejected add is not queued, and a subsequent delete can still save', async t => {
  const { server, statuses, client } = fixture(t, fullList());
  const sync = client();
  sync.start();
  await until(() => sync.loaded && statuses.at(-1)?.state === 'saved');

  assert.doesNotThrow(() => sync.dispatch({ type: 'add', task: task('one-too-many') }));
  assert.equal(sync.getTasks().length, MAX_TASKS);
  assert.equal(sync.pending.length, 0);
  assert.equal(server.posts.length, 0);
  assert.equal(statuses.at(-1).state, 'error');
  assert.equal(Object.keys(localStorage).filter(key => key.startsWith('to-do.pending.')).length, 0);

  sync.dispatch({ type: 'delete', id: 'task-0' });
  await until(() => !sync.pending.length && statuses.at(-1)?.state === 'saved');
  assert.equal(server.snapshot.tasks.length, MAX_TASKS - 1);
  assert.equal(server.posts.length, 1);
});

test('remote changes can invalidate a queued add without blocking projection or later edits', async t => {
  const { server, statuses, client } = fixture(t);
  const sync = client();
  sync.start();
  await until(() => sync.loaded);
  server.mode = 'offline';
  sync.dispatch({ type: 'add', task: task('queued-add') });
  await until(() => statuses.at(-1)?.state === 'offline');

  server.snapshot = { revision: 2, tasks: fullList() };
  assert.doesNotThrow(() => {
    sync.acceptSnapshot(server.snapshot);
    sync.emitTasks();
    sync.getTasks();
  });
  assert.equal(sync.getTasks().length, MAX_TASKS);
  assert.equal(sync.pending.length, 1);

  server.mode = 'normal';
  sync.dispatch({ type: 'delete', id: 'task-0' });
  await sync.flush();
  await until(() => !sync.pending.length && !sync.refreshing);
  assert.equal(server.snapshot.tasks.length, MAX_TASKS - 1);
  assert.equal(server.snapshot.tasks.some(item => item.id === 'queued-add'), false);
  assert.equal(statuses.at(-1).state, 'error');
  assert.equal(Object.keys(localStorage).filter(key => key.startsWith('to-do.pending.')).length, 0);

  sync.dispatch({ type: 'complete', id: 'task-1', completed: true });
  await until(() => !sync.pending.length && statuses.at(-1)?.state === 'saved');
  assert.equal(server.snapshot.tasks.find(item => item.id === 'task-1').completed, true);
});

test('server errors retain optimistic edits across reload and retry them successfully', async t => {
  const { server, statuses, client } = fixture(t, [task('existing')]);
  let sync = client();
  sync.start();
  await until(() => sync.loaded);
  server.mode = 'server-error';
  sync.dispatch({ type: 'complete', id: 'existing', completed: true });
  await until(() => statuses.at(-1)?.state === 'offline');
  assert.equal(sync.pending.length, 1);
  assert.equal(server.snapshot.tasks[0].completed, false);
  sync.stop();

  sync = client();
  assert.equal(sync.getTasks()[0].completed, true);
  sync.start();
  await until(() => sync.loaded && statuses.at(-1)?.state === 'offline');
  assert.equal(sync.pending.length, 1);

  server.mode = 'normal';
  await sync.refresh();
  await until(() => !sync.pending.length && statuses.at(-1)?.state === 'saved');
  assert.equal(server.snapshot.tasks[0].completed, true);
});
