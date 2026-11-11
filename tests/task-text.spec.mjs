import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const rowFor = (page, text) => page.locator('.task:not(.drag-overlay)').filter({
  has: page.locator('.task-text', { hasText: text }),
});
const rowById = (page, id) => page.locator(`.task:not(.drag-overlay)[data-task-id="${id}"]`);
const editor = page => page.getByRole('textbox', { name: 'Task text', exact: true });

async function saved(page) {
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#save-status')).toBeHidden();
}

async function mutate(request, action) {
  const response = await request.post('/api/list', { data: { operationId: randomUUID(), action } });
  expect(response.status()).toBe(200);
  return response.json();
}

async function add(page, text) {
  await page.getByRole('textbox', { name: 'New task', exact: true }).fill(text);
  await page.getByRole('textbox', { name: 'New task', exact: true }).press('Enter');
  await expect(rowFor(page, text)).toBeVisible();
  await saved(page);
  return rowFor(page, text).getAttribute('data-task-id');
}

test.beforeEach(async ({ request, page }) => {
  const response = await request.get('/api/list');
  expect(response.status()).toBe(200);
  for (const task of (await response.json()).tasks) await mutate(request, { type: 'delete', id: task.id });
  await page.goto('/');
  await saved(page);
});

test('double-click editing saves plain task text across devices and reloads while preserving its fields', async ({ page, browser, request }) => {
  const id = await add(page, 'Original task text');
  await add(page, 'Another task');
  await mutate(request, { type: 'note', id, note: 'Keep the note with its task' });
  await mutate(request, { type: 'priority', id, priority: 'later' });
  await mutate(request, { type: 'complete', id, completed: true });
  const attachmentId = randomUUID();
  const upload = await request.put(`/api/tasks/${id}/attachments/${attachmentId}`, {
    headers: { 'X-File-Name': 'reference.txt', 'Content-Type': 'text/plain' },
    data: Buffer.from('Keep the attachment'),
  });
  expect(upload.status()).toBe(200);
  const before = await upload.json();
  await expect(rowById(page, id)).toHaveClass(/is-complete/);
  await expect(page.locator('#done-list .task-text')).toHaveText(['Original task text']);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5175' });
  const other = await context.newPage();
  try {
    await other.goto('/');
    await saved(other);
    await rowById(page, id).locator('.task-text').dblclick();
    await expect(editor(page)).toBeFocused();
    await expect(editor(page)).toHaveValue('Original task text');
    await expect(editor(page)).toHaveAttribute('maxlength', '500');
    await editor(page).fill('  Renamed <b>plain text</b> task  ');
    await editor(page).press('Enter');
    const renamed = 'Renamed <b>plain text</b> task';
    await expect(rowById(page, id).locator('.task-text')).toHaveText(renamed);
    await expect(editor(page)).toHaveCount(0);
    await saved(page);
    await expect(rowById(other, id).locator('.task-text')).toHaveText(renamed);
    const current = await (await request.get('/api/list')).json();
    expect(current.tasks).toEqual(before.tasks.map(task => task.id === id ? { ...task, text: renamed } : task));
    await page.reload();
    await saved(page);
    await expect(rowById(page, id).locator('.task-text')).toHaveText(renamed);
    await rowById(page, id).getByRole('button', { name: `Show note for ${renamed}`, exact: true }).click();
    await expect(rowById(page, id).locator('.note-input')).toHaveValue('Keep the note with its task');
    await rowById(page, id).getByRole('button', { name: `Show attachments for ${renamed}`, exact: true }).click();
    await expect(rowById(page, id).getByRole('link', { name: 'reference.txt', exact: true })).toBeVisible();
    await expect(rowById(page, id).locator('.task-text b')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('task text editing rejects blank values and supports Escape, Cancel, F2, and the save button', async ({ page, request }) => {
  const id = await add(page, 'Keep this task text');
  const row = rowById(page, id);
  await row.locator('.task-text').dblclick();
  await editor(page).fill('   ');
  await editor(page).press('Enter');
  await expect(editor(page)).toBeVisible();
  expect((await (await request.get('/api/list')).json()).tasks[0].text).toBe('Keep this task text');
  await editor(page).fill('Discard with Escape');
  await editor(page).press('Escape');
  await expect(row.locator('.task-text')).toHaveText('Keep this task text');
  await expect(row).toBeFocused();

  await row.press('F2');
  await expect(editor(page)).toBeFocused();
  await editor(page).fill('');
  await page.getByRole('button', { name: 'Save task text', exact: true }).click();
  await expect(editor(page)).toHaveValue('');
  await editor(page).fill('Discard with Cancel');
  await page.getByRole('button', { name: 'Cancel task text', exact: true }).click();
  await expect(row.locator('.task-text')).toHaveText('Keep this task text');
  await row.press('F2');
  await editor(page).fill('Saved with the button');
  await page.getByRole('button', { name: 'Save task text', exact: true }).click();
  await saved(page);
  await expect(row.locator('.task-text')).toHaveText('Saved with the button');
});

test('incoming changes preserve a task text draft and selection, and deleted tasks discard their editor', async ({ page, request }) => {
  const id = await add(page, 'Edit while another device changes the task');
  const row = rowById(page, id);
  await row.locator('.task-text').dblclick();
  const draft = 'An unfinished task text edit';
  await editor(page).fill(draft);
  await editor(page).evaluate(input => input.setSelectionRange(3, 12));
  await mutate(request, { type: 'priority', id, priority: 'now' });
  await expect(row).toHaveClass(/is-now/);
  await expect(editor(page)).toHaveValue(draft);
  await expect(editor(page)).toBeFocused();
  expect(await editor(page).evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([3, 12]);
  await mutate(request, { type: 'text', id, text: 'Newer saved text from another device' });
  await expect(row).toHaveAttribute('aria-label', 'Newer saved text from another device');
  await expect(editor(page)).toHaveValue(draft);
  await expect(editor(page)).toBeFocused();
  expect(await editor(page).evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([3, 12]);
  await editor(page).press('Escape');
  await expect(row.locator('.task-text')).toHaveText('Newer saved text from another device');

  await row.press('F2');
  await editor(page).fill('Do not restore this deleted task');
  await mutate(request, { type: 'delete', id });
  await expect(row).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
  await add(page, 'A different task');
  await expect(page.locator('.task-text')).toHaveText(['A different task']);
});

test('double-tapping a task title on a touch device opens an editor without dragging', async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:5175', hasTouch: true, viewport: { width: 375, height: 812 },
  });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await saved(page);
    const id = await add(page, 'Tap twice to edit this item');
    await page.evaluate(() => {
      window.pointerTypes = [];
      document.addEventListener('pointerdown', event => window.pointerTypes.push(event.pointerType));
    });
    const title = await rowById(page, id).locator('.task-text').boundingBox();
    const x = title.x + title.width / 2;
    const y = title.y + title.height / 2;
    await page.touchscreen.tap(x, y);
    await expect(editor(page)).toHaveCount(0);
    await page.touchscreen.tap(x, y);
    await expect(editor(page)).toBeVisible();
    await expect(editor(page)).toBeFocused();
    expect(await page.evaluate(() => window.pointerTypes)).toEqual(['touch', 'touch']);
    await expect(page.locator('.drag-overlay')).toHaveCount(0);
    await editor(page).fill('Edited with a double tap');
    await page.getByRole('button', { name: 'Save task text', exact: true }).tap();
    await saved(page);
    await expect(rowById(page, id).locator('.task-text')).toHaveText('Edited with a double tap');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  } finally {
    await context.close();
  }
});

test('incoming changes keep the task text save button focused for keyboard users', async ({ page, request }) => {
  const id = await add(page, 'Save this edit with the keyboard');
  await rowById(page, id).locator('.task-text').dblclick();
  await editor(page).fill('The saved task title');
  await editor(page).press('Tab');
  const save = page.getByRole('button', { name: 'Save task text', exact: true });
  await expect(save).toBeFocused();
  await mutate(request, { type: 'priority', id, priority: 'now' });
  await expect(rowById(page, id)).toHaveClass(/is-now/);
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await saved(page);
  await expect(rowById(page, id).locator('.task-text')).toHaveText('The saved task title');
});

test('a single title click and a title drag keep their existing behavior', async ({ page }) => {
  const firstId = await add(page, 'Drag this title');
  await add(page, 'The other title');
  await rowById(page, firstId).locator('.task-text').click();
  await expect(editor(page)).toHaveCount(0);
  const title = await rowById(page, firstId).locator('.task-text').boundingBox();
  const destination = await rowFor(page, 'The other title').boundingBox();
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height - 3, { steps: 15 });
  await expect(page.locator('.drag-overlay')).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(page.locator('#main-list .task-text')).toHaveText(['The other title', 'Drag this title']);
  await saved(page);
  await expect(editor(page)).toHaveCount(0);
  await rowById(page, firstId).locator('.task-text').dblclick();
  await expect(editor(page)).toBeFocused();
});
