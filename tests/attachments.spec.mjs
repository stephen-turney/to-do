import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';

const filePath = (taskId, attachmentId) => `/api/tasks/${taskId}/attachments/${attachmentId}`;
const taskRow = (page, text) => page.locator('.task:not(.drag-overlay)').filter({
  has: page.locator('.task-text', { hasText: text }),
});

async function mutate(request, action) {
  const response = await request.post('/api/list', { data: { operationId: randomUUID(), action } });
  expect(response.status()).toBe(200);
  return response.json();
}

async function createTask(request, text = 'Task with a file') {
  const task = { id: randomUUID(), text, priority: 'today', completed: false };
  await mutate(request, { type: 'add', task });
  return task;
}

async function upload(request, taskId, attachmentId, name, bytes, type = 'text/plain') {
  return request.put(filePath(taskId, attachmentId), {
    headers: { 'X-File-Name': encodeURIComponent(name), 'Content-Type': type },
    data: bytes,
  });
}

function oversizedUploadStatus(url, name) {
  return new Promise((resolve, reject) => {
    let receivedStatus;
    const request = httpRequest(url, {
      method: 'PUT',
      headers: {
        'Content-Length': 25 * 1024 * 1024 + 1,
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(name),
      },
    }, response => {
      receivedStatus = response.statusCode;
      response.on('error', error => { if (receivedStatus === undefined) reject(error); });
      response.resume();
      if (receivedStatus === undefined) reject(new Error('Oversized upload received no HTTP status.'));
      else resolve(receivedStatus);
      request.destroy();
    });
    request.on('error', error => {
      // The server can close the upload stream after returning an early 413.
      // An error before response headers remains a test failure.
      if (receivedStatus === undefined) reject(error);
    });
    request.setTimeout(10_000, () => request.destroy(new Error('Oversized upload did not receive an HTTP response.')));
    request.flushHeaders();
    // Exercise Content-Length rejection without sending the entire large body.
    request.write(Buffer.alloc(64 * 1024));
  });
}

async function saved(page) {
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#save-status')).toBeHidden();
}

async function add(page, text) {
  await page.getByRole('textbox', { name: 'New task', exact: true }).fill(text);
  await page.getByRole('textbox', { name: 'New task', exact: true }).press('Enter');
  await expect(taskRow(page, text)).toBeVisible();
  await saved(page);
}

async function attachFiles(page, text, files) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: `Attach files to ${text}`, exact: true }).click();
  await (await chooser).setFiles(files);
}

test.beforeEach(async ({ request }) => {
  const response = await request.get('/api/list');
  expect(response.status()).toBe(200);
  for (const task of (await response.json()).tasks) await mutate(request, { type: 'delete', id: task.id });
});

test('uploaded bytes and Unicode filenames download correctly and survive task changes', async ({ request }) => {
  const task = await createTask(request);
  const attachmentId = randomUUID();
  const filename = 'résumé "Q4".txt';
  const bytes = Buffer.from([0, 1, 2, 127, 128, 255, 10]);
  const response = await upload(request, task.id, attachmentId, filename, bytes);
  expect(response.status()).toBe(200);
  const uploaded = await response.json();
  const metadata = uploaded.tasks.find(item => item.id === task.id).attachments;
  expect(metadata).toHaveLength(1);
  expect(metadata[0]).toMatchObject({ id: attachmentId, name: filename, size: bytes.length, type: 'text/plain' });
  expect(Number.isNaN(Date.parse(metadata[0].uploadedAt))).toBe(false);

  await mutate(request, { type: 'priority', id: task.id, priority: 'now' });
  await mutate(request, { type: 'complete', id: task.id, completed: true });
  const current = await (await request.get('/api/list')).json();
  expect(current.tasks.find(item => item.id === task.id).attachments).toEqual(metadata);

  const download = await request.get(filePath(task.id, attachmentId));
  expect(download.status()).toBe(200);
  expect(await download.body()).toEqual(bytes);
  expect(download.headers()['content-disposition']).toMatch(/^attachment(?:;|$)/i);
  expect(download.headers()['content-disposition']).toContain(encodeURIComponent(filename));
  expect(download.headers()['x-content-type-options']).toBe('nosniff');
});

test('upload retries do not duplicate files and removed attachment IDs cannot be restored', async ({ request }) => {
  const task = await createTask(request);
  const attachmentId = randomUUID();
  const bytes = Buffer.from('Keep exactly one copy');
  const first = await upload(request, task.id, attachmentId, 'notes.txt', bytes);
  expect(first.status()).toBe(200);
  const snapshot = await first.json();
  const retry = await upload(request, task.id, attachmentId, 'notes.txt', bytes);
  expect(retry.status()).toBe(200);
  expect(await retry.json()).toEqual(snapshot);

  const removal = await request.delete(filePath(task.id, attachmentId));
  expect(removal.status()).toBe(200);
  const removed = await removal.json();
  expect(removed.tasks[0].attachments ?? []).toHaveLength(0);
  expect((await request.get(filePath(task.id, attachmentId))).status()).toBe(404);
  const oldRetry = await upload(request, task.id, attachmentId, 'notes.txt', bytes);
  expect([404, 409, 410]).toContain(oldRetry.status());
  expect(await (await request.get('/api/list')).json()).toEqual(removed);
});

test('concurrent upload attempts for one attachment keep one valid file', async ({ request }) => {
  const task = await createTask(request);
  const attachmentId = randomUUID();
  const bytes = Buffer.from('Both upload attempts contain the same document');
  const responses = await Promise.all([
    upload(request, task.id, attachmentId, 'concurrent.txt', bytes),
    upload(request, task.id, attachmentId, 'concurrent.txt', bytes),
  ]);
  for (const response of responses) expect(response.status()).toBe(200);
  const snapshots = await Promise.all(responses.map(response => response.json()));
  expect(snapshots[0]).toEqual(snapshots[1]);
  const current = await (await request.get('/api/list')).json();
  expect(current.tasks[0].attachments).toHaveLength(1);
  expect(current.tasks[0].attachments[0].id).toBe(attachmentId);
  const download = await request.get(filePath(task.id, attachmentId));
  expect(download.status()).toBe(200);
  expect(await download.body()).toEqual(bytes);
});

test('files disappear when their parent task is deleted', async ({ request }) => {
  const task = await createTask(request);
  const attachmentId = randomUUID();
  expect((await upload(request, task.id, attachmentId, 'temporary.txt', Buffer.from('temporary'))).status()).toBe(200);
  await mutate(request, { type: 'delete', id: task.id });
  expect((await request.get(filePath(task.id, attachmentId))).status()).toBe(404);
  expect([404, 409, 410]).toContain((await upload(request, task.id, attachmentId, 'temporary.txt', Buffer.from('temporary'))).status());
  expect((await (await request.get('/api/list')).json()).tasks).toHaveLength(0);
});

test('missing tasks, invalid filenames, oversize uploads, and attachment limits are rejected', async ({ request }) => {
  const missing = await upload(request, randomUUID(), randomUUID(), 'missing.txt', Buffer.from('missing'));
  expect(missing.status()).toBe(404);
  const task = await createTask(request);
  const invalidName = await request.put(filePath(task.id, randomUUID()), {
    headers: { 'X-File-Name': '%invalid', 'Content-Type': 'text/plain' }, data: Buffer.from('invalid'),
  });
  expect(invalidName.status()).toBe(400);
  const oversizeUrl = new URL(filePath(task.id, randomUUID()), test.info().project.use.baseURL);
  expect(await oversizedUploadStatus(oversizeUrl, 'too-large.bin')).toBe(413);
  for (let index = 0; index < 10; index++) {
    const accepted = await upload(request, task.id, randomUUID(), `file-${index}.txt`, Buffer.from(`${index}`));
    expect(accepted.status()).toBe(200);
  }
  const overLimit = await upload(request, task.id, randomUUID(), 'one-too-many.txt', Buffer.from('11'));
  expect([409, 413]).toContain(overLimit.status());
  const snapshot = await (await request.get('/api/list')).json();
  expect(snapshot.tasks[0].attachments).toHaveLength(10);
});

test('files upload from the task button, sync to another device, download, and remove live', async ({ page, browser }) => {
  await page.goto('/');
  await saved(page);
  await add(page, 'Shared attachments');
  const otherContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5175' });
  const other = await otherContext.newPage();
  try {
    await other.goto('/');
    await saved(other);
    await attachFiles(page, 'Shared attachments', [
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes from a laptop') },
      { name: 'details.csv', mimeType: 'text/csv', buffer: Buffer.from('item,done\nexample,false') },
    ]);
    for (const device of [page, other]) {
      await expect(device.getByRole('link', { name: 'notes.txt', exact: true })).toBeVisible();
      await expect(device.getByRole('link', { name: 'details.csv', exact: true })).toBeVisible();
    }
    const download = other.waitForEvent('download');
    await other.getByRole('link', { name: 'notes.txt', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('notes.txt');
    await expect(other.locator('.drag-overlay')).toHaveCount(0);

    await other.reload();
    await saved(other);
    await expect(other.getByRole('link', { name: 'notes.txt', exact: true })).toBeVisible();
    await other.getByRole('button', { name: 'Remove notes.txt from Shared attachments', exact: true }).click();
    for (const device of [page, other]) {
      await expect(device.getByRole('link', { name: 'notes.txt', exact: true })).toHaveCount(0);
      await expect(device.getByRole('link', { name: 'details.csv', exact: true })).toBeVisible();
    }
  } finally {
    await otherContext.close();
  }
});

test('deleting a task while its upload is paused does not recreate it or crash the page', async ({ page, request }) => {
  await page.goto('/');
  await saved(page);
  await add(page, 'Delete this during upload');
  const taskId = await taskRow(page, 'Delete this during upload').getAttribute('data-task-id');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let captureUpload;
  let releaseUpload;
  const intercepted = new Promise(resolve => { captureUpload = resolve; });
  const gate = new Promise(resolve => { releaseUpload = resolve; });
  const pattern = '**/api/tasks/*/attachments/*';
  await page.route(pattern, async route => {
    if (route.request().method() === 'PUT') {
      captureUpload(route.request().url());
      await gate;
    }
    await route.continue();
  });
  try {
    await attachFiles(page, 'Delete this during upload', [
      { name: 'orphan.txt', mimeType: 'text/plain', buffer: Buffer.from('Do not restore the deleted task') },
    ]);
    const uploadUrl = await intercepted;
    await mutate(request, { type: 'delete', id: taskId });
    await expect(taskRow(page, 'Delete this during upload')).toHaveCount(0);
    const uploadResponse = page.waitForResponse(response => response.url() === uploadUrl && response.request().method() === 'PUT');
    releaseUpload();
    const failed = await uploadResponse;
    expect(failed.status()).toBe(404);
    await failed.finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('link', { name: 'orphan.txt', exact: true })).toHaveCount(0);
    expect((await (await request.get('/api/list')).json()).tasks).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally {
    releaseUpload();
    await page.unroute(pattern);
  }
});

test('a task with attachments still reorders by dragging and retains its file', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  await add(page, 'Drag this file task');
  await add(page, 'Keep this task');
  await attachFiles(page, 'Drag this file task', [
    { name: 'attached.txt', mimeType: 'text/plain', buffer: Buffer.from('Still attached after moving') },
  ]);
  await expect(page.getByRole('link', { name: 'attached.txt', exact: true })).toBeVisible();
  // Uploading changes row heights; measure the destination after it finishes moving.
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished'));
  const title = await taskRow(page, 'Drag this file task').locator('.task-text').boundingBox();
  const target = await taskRow(page, 'Keep this task').boundingBox();
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 3, { steps: 15 });
  await expect(page.locator('.drag-overlay')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(page.locator('#main-list .task-text')).toHaveText(['Keep this task', 'Drag this file task']);
  await saved(page);
  await page.reload();
  await saved(page);
  await expect(taskRow(page, 'Drag this file task').getByRole('link', { name: 'attached.txt', exact: true })).toBeVisible();
});
