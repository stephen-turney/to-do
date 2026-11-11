import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Run the real Worker methods with an in-memory Durable Object storage adapter.
// Only the platform base class and WebSocket configuration need substitutes.
const workerUrl = new URL('../../src/worker.js', import.meta.url);
const source = (await readFile(workerUrl, 'utf8'))
  .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject { constructor(ctx) { this.ctx = ctx; } }')
  .replace(/from '(\.\.\/[^']+)'/g, (_, path) => `from '${new URL(path, workerUrl).href}'`);
const { SharedList } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
globalThis.WebSocketRequestResponsePair ??= class {};

function storage(entries = {}) {
  const values = new Map(Object.entries(structuredClone(entries)));
  return {
    values, alarm: null,
    async get(key) { return Array.isArray(key) ? new Map(key.map(item => [item, structuredClone(values.get(item))])) : structuredClone(values.get(key)); },
    async put(key, value) {
      if (typeof key === 'string') values.set(key, structuredClone(value));
      else for (const [entry, stored] of Object.entries(key)) values.set(entry, structuredClone(stored));
    },
    async delete(key) { return values.delete(key); },
    async list({ prefix }) { return new Map([...values].filter(([key]) => key.startsWith(prefix))); },
    async transaction(callback) { return callback(this); },
    async getAlarm() { return this.alarm; },
    async setAlarm(timestamp) { this.alarm = timestamp; },
  };
}

async function instance(entries, bucket) {
  const messages = [];
  const ctx = {
    storage: storage(entries), messages,
    setWebSocketAutoResponse() {},
    blockConcurrencyWhile(callback) { return this.ready = Promise.resolve().then(callback); },
    getWebSockets() { return [{ send(message) { messages.push(JSON.parse(message)); } }]; },
    waitUntil(promise) { this.pending = promise; },
  };
  const worker = new SharedList(ctx, { ATTACHMENTS: bucket });
  await ctx.ready;
  return { worker, ctx };
}

const task = (id, extra = {}) => ({ id, text: id, priority: 'today', completed: false, ...extra });
const state = tasks => ({ revision: 10, tasks });
const done = (id = 'done') => task(id, { completed: true, completedAt: '2026-11-11T10:00:00.000Z' });

test('daily alarm rolls tasks into History with no R2 bucket and broadcasts once', async t => {
  let now = Date.parse('2026-11-11T10:59:59.000Z');
  t.mock.method(Date, 'now', () => now);
  const { worker, ctx } = await instance({ 'shared-list': state([done()]), 'operation:receipt': true });
  assert.equal(ctx.storage.alarm, Date.parse('2026-11-11T11:00:00.000Z'));
  now = ctx.storage.alarm;
  ctx.storage.alarm = null;
  await worker.alarm();
  const archived = await ctx.storage.get('shared-list');
  assert.equal(archived.tasks[0].archivedAt, '2026-11-11T11:00:00.000Z');
  assert.equal(archived.revision, 11);
  assert.equal(await ctx.storage.get('operation:receipt'), true);
  assert.deepEqual(ctx.messages, [archived]);
  assert.equal(ctx.storage.alarm, null);
  await worker.alarm();
  assert.equal((await ctx.storage.get('shared-list')).revision, 11);
  assert.equal(ctx.messages.length, 1);
});

test('cleanup failures retain the earlier daily rollover alarm', async t => {
  const now = Date.parse('2026-11-11T10:59:59.000Z');
  t.mock.method(Date, 'now', () => now);
  const job = { key: 'blob', taskId: 'removed', fileId: 'file', after: now - 1000 };
  const bucket = { async delete() { throw new Error('Temporary storage issue'); } };
  const { worker, ctx } = await instance({
    'shared-list': state([done()]),
    'attachment-cleanup:blob': job,
  }, bucket);
  assert.equal(ctx.storage.alarm, now + 100);
  ctx.storage.alarm = null;
  await worker.cleanUp();
  assert.equal(ctx.storage.alarm, Date.parse('2026-11-11T11:00:00.000Z'));
  assert.equal((await ctx.storage.get('attachment-cleanup:blob')).after, now + 60_000);
});

test('daily rollover preserves queued attachment cleanup and schedules its retry', async t => {
  const now = Date.parse('2026-11-11T11:00:00.000Z');
  t.mock.method(Date, 'now', () => now);
  const job = { key: 'blob', taskId: 'removed', fileId: 'file', after: now + 30_000 };
  const { worker, ctx } = await instance({
    'shared-list': state([done()]),
    'attachment-cleanup:blob': job,
  }, { async delete() {} });
  assert.equal((await ctx.storage.get('shared-list')).tasks[0].archivedAt, '2026-11-11T11:00:00.000Z');
  assert.deepEqual(await ctx.storage.get('attachment-cleanup:blob'), job);
  assert.equal(ctx.storage.alarm, job.after);
  ctx.storage.alarm = null;
  await worker.alarm();
  assert.deepEqual(await ctx.storage.get('attachment-cleanup:blob'), job);
  assert.equal(ctx.storage.alarm, job.after);
});

test('request catch-up adopts legacy completions, archives missed days, and preserves old receipts', async t => {
  let now = Date.parse('2026-11-11T12:00:00.000Z');
  t.mock.method(Date, 'now', () => now);
  const legacy = task('legacy', { completed: true });
  const { worker, ctx } = await instance({ 'shared-list': { ...state([legacy]), processed: ['old-receipt'] } });
  const adopted = await ctx.storage.get('shared-list');
  assert.equal(adopted.tasks[0].completedAt, '2026-11-11T12:00:00.000Z');
  assert.equal(adopted.tasks[0].archivedAt, undefined);
  now = Date.parse('2026-11-13T12:00:00.000Z');
  const response = await worker.fetch(new Request('https://example.test/api/list'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).tasks[0].archivedAt, '2026-11-13T11:00:00.000Z');
  const replay = await worker.fetch(new Request('https://example.test/api/list', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId: 'old-receipt', action: { type: 'delete', id: 'legacy' } }),
  }));
  assert.equal((await replay.json()).tasks.length, 1);
  assert.equal(await ctx.storage.get('operation:old-receipt'), true);
});

test('late offline completions archive immediately and duplicate requests cannot change their date', async t => {
  const now = Date.parse('2026-11-11T12:00:00.000Z');
  t.mock.method(Date, 'now', () => now);
  const { worker, ctx } = await instance({ 'shared-list': state([task('offline')]) });
  const send = action => worker.fetch(new Request('https://example.test/api/list', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId: 'complete-once', action }),
  }));
  const action = { type: 'complete', id: 'offline', completed: true, completedAt: '2026-11-10T12:00:00.000Z' };
  const completed = await (await send(action)).json();
  assert.equal(completed.tasks[0].archivedAt, '2026-11-11T11:00:00.000Z');
  const repeated = await (await send({ ...action, completedAt: '2026-11-11T12:00:00.000Z' })).json();
  assert.deepEqual(repeated, completed);
  assert.equal(ctx.messages.length, 1);
});
