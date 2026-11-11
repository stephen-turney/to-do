import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const task = text => ({ id: randomUUID(), text, priority: 'today', completed: false });

async function mutate(request, action, operationId = randomUUID()) {
  const response = await request.post('/api/list', { data: { operationId, action } });
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  return response.json();
}

test.beforeEach(async ({ request }) => {
  const response = await request.get('/api/list');
  expect(response.status()).toBe(200);
  for (const item of (await response.json()).tasks) await mutate(request, { type: 'delete', id: item.id });
});

test('retrying the same operation saves once and returns the latest snapshot', async ({ request }) => {
  const first = task('Saved once');
  const operationId = randomUUID();
  const action = { type: 'add', task: first };
  const saved = await mutate(request, action, operationId);
  const duplicate = await mutate(request, action, operationId);
  expect(duplicate).toEqual(saved);
  expect(duplicate.tasks).toEqual([first]);

  const second = task('A later change');
  const later = await mutate(request, { type: 'add', task: second });
  const retriedAfterAnotherEdit = await mutate(request, action, operationId);
  expect(retriedAfterAnotherEdit).toEqual(later);
  expect(retriedAfterAnotherEdit.revision).toBe(saved.revision + 1);
  expect(retriedAfterAnotherEdit.tasks).toEqual([first, second]);
});

test('concurrent additions retain both tasks and advance the revision for each', async ({ request }) => {
  const before = await (await request.get('/api/list')).json();
  const first = task('Added from a phone');
  const second = task('Added from a laptop');
  await Promise.all([
    mutate(request, { type: 'add', task: first }),
    mutate(request, { type: 'add', task: second }),
  ]);
  const current = await (await request.get('/api/list')).json();
  expect(current.revision).toBe(before.revision + 2);
  expect(current.tasks.map(item => item.id).sort()).toEqual([first.id, second.id].sort());
});

test('task title edits preserve other fields and reject invalid or stale updates', async ({ request }) => {
  const item = task('Original task title');
  await mutate(request, { type: 'add', task: item });
  await mutate(request, { type: 'add', task: task('Keep the neighboring task') });
  await mutate(request, { type: 'note', id: item.id, note: 'Keep the task details.' });
  await mutate(request, { type: 'complete', id: item.id, completed: true });
  const before = await mutate(request, { type: 'priority', id: item.id, priority: 'later' });

  const action = { type: 'text', id: item.id, text: '  Revised task title  ' };
  const edited = await mutate(request, action);
  expect(edited.revision).toBe(before.revision + 1);
  expect(edited.tasks).toEqual(before.tasks.map(current => current.id === item.id ? { ...current, text: 'Revised task title' } : current));
  expect(await mutate(request, action)).toEqual(edited);
  for (const text of [null, 4, '', ' \n\t ', 'x'.repeat(501)]) {
    const rejected = await request.post('/api/list', {
      data: { operationId: randomUUID(), action: { type: 'text', id: item.id, text } },
    });
    expect(rejected.status()).toBe(400);
  }
  expect(await (await request.get('/api/list')).json()).toEqual(edited);

  const deleted = await mutate(request, { type: 'delete', id: item.id });
  expect(await mutate(request, action)).toEqual(deleted);
});

test('old retries remain deduplicated after more than 256 later operations', async ({ request }) => {
  const item = task('Do not restore this deleted task');
  const operationId = randomUUID();
  const action = { type: 'add', task: item };
  await mutate(request, action, operationId);
  const emptied = await mutate(request, { type: 'delete', id: item.id });
  const noOp = { type: 'delete', id: 'already-missing-task' };
  for (let offset = 0; offset < 260; offset += 32) {
    await Promise.all(Array.from({ length: Math.min(32, 260 - offset) }, () => mutate(request, noOp)));
  }

  const retried = await mutate(request, action, operationId);
  expect(retried).toEqual(emptied);
  expect(retried.tasks).toEqual([]);
  expect(await (await request.get('/api/list')).json()).toEqual(emptied);
});

test('a stale legacy import cannot restore a list that was deliberately emptied', async ({ request }) => {
  const legacy = task('An old browser task');
  await mutate(request, { type: 'add', task: legacy });
  const emptied = await mutate(request, { type: 'delete', id: legacy.id });
  expect(emptied.revision).toBeGreaterThan(0);
  expect(emptied.tasks).toEqual([]);

  const imported = await mutate(request, { type: 'import', tasks: [legacy] });
  expect(imported).toEqual(emptied);
  expect((await (await request.get('/api/list')).json()).tasks).toEqual([]);
});

test('API responses bypass caches and invalid requests cannot alter the list', async ({ request }) => {
  const initial = await request.get('/api/list');
  expect(initial.headers()['cache-control']).toBe('no-store');
  const before = await initial.json();

  const wrongMethod = await request.put('/api/list', { data: {} });
  expect(wrongMethod.status()).toBe(405);
  expect(wrongMethod.headers().allow).toBe('GET, POST');
  const malformed = await request.post('/api/list', {
    headers: { 'Content-Type': 'application/json' }, data: '{',
  });
  expect(malformed.status()).toBe(400);
  const wrongContentType = await request.post('/api/list', {
    headers: { 'Content-Type': 'text/plain' }, data: '{}',
  });
  expect(wrongContentType.status()).toBe(415);
  const invalidAction = await request.post('/api/list', {
    data: { operationId: randomUUID(), action: { type: 'complete', id: 'valid-id', completed: 'true' } },
  });
  expect(invalidAction.status()).toBe(400);
  expect((await request.get('/api/sync')).status()).toBe(426);
  expect((await request.get('/api/unknown')).status()).toBe(404);
  expect(await (await request.get('/api/list')).json()).toEqual(before);
});
