import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const taskRow = (page, text) => page.locator('.task:not(.drag-overlay)').filter({
  has: page.locator('.task-text', { hasText: text }),
});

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
  await expect(taskRow(page, text)).toBeVisible();
  await saved(page);
}

async function editor(page, text) {
  await taskRow(page, text).locator('.note-button').click();
  const input = page.getByRole('textbox', { name: `Note for ${text}`, exact: true });
  await expect(input).toBeVisible();
  return input;
}

async function writeNote(page, text, note) {
  await (await editor(page, text)).fill(note);
  await page.getByRole('button', { name: `Save note for ${text}`, exact: true }).click();
  await saved(page);
  await expect(page.getByRole('button', { name: `Save note for ${text}`, exact: true })).toBeHidden();
}

async function otherDevice(browser) {
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:5175', viewport: { width: 1000, height: 900 },
  });
  const page = await context.newPage();
  await page.goto('/');
  await saved(page);
  return { context, page };
}

test.beforeEach(async ({ request, page }) => {
  const response = await request.get('/api/list');
  expect(response.status()).toBe(200);
  for (const item of (await response.json()).tasks) await mutate(request, { type: 'delete', id: item.id });
  await page.goto('/');
  await saved(page);
});

test('note API preserves task fields, validates input, and never restores deleted tasks', async ({ request }) => {
  const item = { id: randomUUID(), text: 'Persist a note' };
  await mutate(request, { type: 'add', task: item });
  const note = 'Remember the reference number.\nFollow up on Friday.';
  const initial = await mutate(request, { type: 'note', id: item.id, note });
  expect(initial.tasks[0].note).toBe(note);
  const repeated = await mutate(request, { type: 'note', id: item.id, note });
  expect(repeated).toEqual(initial);

  await mutate(request, { type: 'priority', id: item.id, priority: 'later' });
  await mutate(request, { type: 'complete', id: item.id, completed: true });
  const current = await (await request.get('/api/list')).json();
  expect(current.tasks[0]).toMatchObject({ id: item.id, priority: 'later', completed: true, note });
  for (const invalid of [null, 5, 'x'.repeat(10001)]) {
    const rejected = await request.post('/api/list', {
      data: { operationId: randomUUID(), action: { type: 'note', id: item.id, note: invalid } },
    });
    expect(rejected.status()).toBe(400);
  }
  expect(await (await request.get('/api/list')).json()).toEqual(current);

  const cleared = await mutate(request, { type: 'note', id: item.id, note: '' });
  expect(cleared.tasks[0]).not.toHaveProperty('note');
  await mutate(request, { type: 'delete', id: item.id });
  const stale = await mutate(request, { type: 'note', id: item.id, note: 'An old offline edit' });
  expect(stale.tasks).toEqual([]);
});

test('the plus opens an indented mobile note editor with multiline save, edit, cancel, and clear', async ({ page, request }) => {
  const text = 'Review project details';
  await page.setViewportSize({ width: 375, height: 812 });
  await add(page, text);
  const id = await taskRow(page, text).getAttribute('data-task-id');
  await mutate(request, { type: 'priority', id, priority: 'now' });
  await expect(taskRow(page, text)).toHaveClass(/is-now/);
  const plus = page.getByRole('button', { name: `Add note to ${text}`, exact: true });
  const clip = page.getByRole('button', { name: `Attach files to ${text}`, exact: true });
  const plusBox = await plus.boundingBox();
  const clipBox = await clip.boundingBox();
  expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(clipBox.x + 1);

  const input = await editor(page, text);
  const inputBox = await input.boundingBox();
  await page.mouse.move(inputBox.x + 12, inputBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(inputBox.x + 42, inputBox.y + 18, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await input.fill('First line');
  await input.press('End');
  await input.press('Enter');
  await page.keyboard.insertText('Second line <b>plain text</b>');
  const note = 'First line\nSecond line <b>plain text</b>';
  await input.press('Home');
  await input.press('ArrowUp');
  await input.press('ArrowRight');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(note);
  await expect(page.locator('#main-list .task-text')).toHaveText([text]);
  await expect(page.locator('#later-list .task-text')).toHaveCount(0);
  await page.getByRole('button', { name: `Save note for ${text}`, exact: true }).click();
  await saved(page);
  const displayed = taskRow(page, text).locator('.note-input');
  await expect(displayed).toHaveValue(note);
  const noteBox = await displayed.boundingBox();
  const titleBox = await taskRow(page, text).locator('.task-text').boundingBox();
  expect(noteBox.x).toBeGreaterThan(titleBox.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await page.reload();
  await saved(page);
  await expect(taskRow(page, text).locator('.note-input')).toHaveValue(note);
  await (await editor(page, text)).fill('Discard this draft');
  await page.getByRole('button', { name: `Cancel note for ${text}`, exact: true }).click();
  await expect(taskRow(page, text).locator('.note-input')).toHaveValue(note);
  await writeNote(page, text, 'Updated saved note');
  await expect(taskRow(page, text).locator('.note-input')).toHaveValue('Updated saved note');
  await writeNote(page, text, '');
  await expect(taskRow(page, text).locator('.note-input')).toBeHidden();
  expect((await (await request.get('/api/list')).json()).tasks[0]).not.toHaveProperty('note');
});

test('resizing an overflowing note grows its card and keeps the chosen height after saving', async ({ page }) => {
  const text = 'Read the full note';
  const note = Array.from({ length: 8 }, (_, index) => `Detail ${index + 1}`).join('\n');
  await add(page, text);
  const row = taskRow(page, text);
  const input = await editor(page, text);
  await input.fill(note);
  expect(await input.evaluate(field => field.scrollHeight > field.clientHeight)).toBe(true);

  const initialField = await input.boundingBox();
  const initialCard = await row.boundingBox();
  const gripX = initialField.x + initialField.width - 5;
  const gripY = initialField.y + initialField.height - 5;
  await page.mouse.move(gripX, gripY);
  await page.mouse.down();
  await page.mouse.move(gripX, gripY + 180, { steps: 10 });
  await page.mouse.up();

  const resizedField = await input.boundingBox();
  const resizedCard = await row.boundingBox();
  const growth = resizedField.height - initialField.height;
  expect(growth).toBeGreaterThan(150);
  expect(resizedCard.height - initialCard.height).toBeCloseTo(growth, 0);
  expect(resizedField.width).toBe(initialField.width);
  expect(await input.evaluate(field => field.scrollHeight <= field.clientHeight)).toBe(true);
  await page.getByRole('button', { name: `Save note for ${text}`, exact: true }).click();
  await saved(page);
  await expect(input).toHaveValue(note);
  expect((await input.boundingBox()).height).toBeCloseTo(resizedField.height, 0);
});

test('note height buttons work with the keyboard and remember the size until the note is deleted', async ({ page }) => {
  const text = 'Adjust the note height';
  await add(page, text);
  const input = await editor(page, text);
  const height = () => input.evaluate(field => field.offsetHeight);
  const increase = page.getByRole('button', { name: `Increase note height for ${text}`, exact: true });
  const decrease = page.getByRole('button', { name: `Decrease note height for ${text}`, exact: true });
  const save = page.getByRole('button', { name: `Save note for ${text}`, exact: true });
  const defaultHeight = await height();
  await input.fill('A short note');
  await expect(increase).toBeHidden();
  await expect(decrease).toBeHidden();

  await input.fill(Array(12).fill('Another line').join('\n'));
  await expect(increase).toBeVisible();
  await expect(decrease).toBeVisible();
  await save.click();
  await saved(page);
  await increase.press('Enter');
  const chosenHeight = await height();
  expect(chosenHeight).toBeGreaterThan(defaultHeight);
  await expect(save).toBeHidden();

  await page.reload();
  await saved(page);
  expect(await height()).toBe(chosenHeight);
  await increase.press('Enter');
  const largerHeight = await height();
  await decrease.press('Enter');
  const reducedHeight = await height();
  expect(reducedHeight).toBeLessThan(largerHeight);
  expect(reducedHeight).toBeGreaterThan(defaultHeight);
  await expect(save).toBeHidden();

  await page.getByRole('button', { name: `Delete note for ${text}`, exact: true }).click();
  await saved(page);
  await editor(page, text);
  expect(await height()).toBe(defaultHeight);
  await expect(increase).toBeHidden();
});

test('expanding a saved note allows direct editing and keeps a draft through collapse', async ({ page }) => {
  const text = 'Edit an expanded note';
  await add(page, text);
  await writeNote(page, text, 'The saved note');
  const input = page.getByRole('textbox', { name: `Note for ${text}`, exact: true });
  const save = page.getByRole('button', { name: `Save note for ${text}`, exact: true });
  const cancel = page.getByRole('button', { name: `Cancel note for ${text}`, exact: true });
  const remove = page.getByRole('button', { name: `Delete note for ${text}`, exact: true });
  await expect(input).toHaveValue('The saved note');
  await expect(input).toBeEditable();
  await expect(save).toBeHidden();
  await expect(cancel).toBeHidden();
  await expect(remove).toBeVisible();
  await expect(remove.locator('svg')).toHaveCount(1);

  await page.getByRole('button', { name: `Hide note for ${text}`, exact: true }).click();
  await expect(input).toBeHidden();
  await expect(remove).toBeHidden();
  await page.getByRole('button', { name: `Show note for ${text}`, exact: true }).click();
  await expect(input).toBeEditable();
  await expect(save).toBeHidden();
  const updated = 'Edited directly after expansion\nwith a second line';
  await input.fill(updated);
  await expect(save).toBeVisible();
  await expect(cancel).toBeVisible();
  await page.getByRole('button', { name: `Hide note for ${text}`, exact: true }).click();
  await page.getByRole('button', { name: `Show note for ${text}`, exact: true }).click();
  await expect(input).toHaveValue(updated);
  await save.click();
  await saved(page);
  await expect(input).toHaveValue(updated);
  await expect(save).toBeHidden();
  await expect(cancel).toBeHidden();
  await page.reload();
  await saved(page);
  await expect(input).toHaveValue(updated);
});

test('saved notes sync between devices while collapse preferences survive updates and reloads', async ({ page, browser, request }) => {
  const text = 'Keep a collapsible note';
  await add(page, text);
  await writeNote(page, text, 'Original shared note');
  const other = await otherDevice(browser);
  try {
    await expect(taskRow(other.page, text).locator('.note-input')).toHaveValue('Original shared note');
    await page.getByRole('button', { name: `Hide note for ${text}`, exact: true }).click();
    await expect(page.getByRole('button', { name: `Show note for ${text}`, exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(taskRow(page, text).locator('.note-input')).toBeHidden();
    await writeNote(other.page, text, 'Updated from another device');
    await expect(taskRow(other.page, text).locator('.note-input')).toBeVisible();
    await expect(taskRow(page, text).locator('.note-input')).toBeHidden();

    const id = await taskRow(page, text).getAttribute('data-task-id');
    await mutate(request, { type: 'priority', id, priority: 'now' });
    await expect(taskRow(page, text)).toHaveClass(/is-now/);
    await expect(taskRow(page, text).locator('.note-input')).toBeHidden();
    await page.reload();
    await saved(page);
    await expect(page.getByRole('button', { name: `Show note for ${text}`, exact: true })).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: `Show note for ${text}`, exact: true }).click();
    await expect(taskRow(page, text).locator('.note-input')).toHaveValue('Updated from another device');
  } finally {
    await other.context.close();
  }
});

test('incoming changes refresh pristine editors and preserve directly edited drafts, focus, and selection', async ({ page, browser }) => {
  const text = 'Protect this draft';
  await add(page, text);
  await writeNote(page, text, 'The original saved note');
  const other = await otherDevice(browser);
  try {
    await page.bringToFront();
    const input = page.getByRole('textbox', { name: `Note for ${text}`, exact: true });
    const save = page.getByRole('button', { name: `Save note for ${text}`, exact: true });
    await expect(input).toHaveValue('The original saved note');
    await expect(save).toBeHidden();
    await input.focus();
    const id = await taskRow(page, text).getAttribute('data-task-id');
    await mutate(other.context.request, { type: 'note', id, note: 'A fresh note for the pristine editor' });
    await expect(input).toHaveValue('A fresh note for the pristine editor');
    await expect(input).toBeFocused();
    await expect(save).toBeHidden();
    const draft = 'An unfinished multiline draft\nthat should stay here';
    await input.fill(draft);
    await expect(save).toBeVisible();
    await input.evaluate(element => element.setSelectionRange(4, 13));
    await mutate(other.context.request, { type: 'priority', id, priority: 'now' });
    await expect(taskRow(page, text)).toHaveClass(/is-now/);
    await expect(input).toHaveValue(draft);
    await expect(input).toBeFocused();
    expect(await input.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([4, 13]);

    await mutate(other.context.request, { type: 'note', id, note: 'Newer note from another device' });
    await mutate(other.context.request, { type: 'complete', id, completed: true });
    await expect(page.getByRole('checkbox', { name: `Mark ${text} incomplete`, exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(input).toHaveValue(draft);
    await expect(input).toBeFocused();
    expect(await input.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([4, 13]);
    await page.getByRole('button', { name: `Cancel note for ${text}`, exact: true }).click();
    await expect(taskRow(page, text).locator('.note-input')).toHaveValue('Newer note from another device');
  } finally {
    await other.context.close();
  }
});

test('the trash icon deletes a note and its draft while preserving the task and files across devices', async ({ page, browser, request }) => {
  const text = 'Keep the task and attachment';
  await add(page, text);
  await writeNote(page, text, 'Delete only this note');
  const id = await taskRow(page, text).getAttribute('data-task-id');
  await mutate(request, { type: 'priority', id, priority: 'now' });
  await mutate(request, { type: 'complete', id, completed: true });
  const attachmentId = randomUUID();
  const path = `/api/tasks/${id}/attachments/${attachmentId}`;
  const bytes = Buffer.from('Keep these attachment bytes');
  const upload = await request.put(path, {
    headers: { 'X-File-Name': 'reference.txt', 'Content-Type': 'text/plain' }, data: bytes,
  });
  expect(upload.status()).toBe(200);
  const before = (await upload.json()).tasks.find(item => item.id === id);
  const { note, ...retainedTask } = before;
  expect(note).toBe('Delete only this note');
  await expect(page.locator('#done-list .task')).toHaveClass(/is-complete/);
  await expect(page.getByRole('checkbox', { name: `Mark ${text} incomplete`, exact: true })).toBeChecked();
  await taskRow(page, text).getByRole('button', { name: `Show attachments for ${text}`, exact: true }).click();
  await expect(taskRow(page, text).getByRole('link', { name: 'reference.txt', exact: true })).toBeVisible();
  const other = await otherDevice(browser);
  try {
    await expect(taskRow(other.page, text).locator('.note-input')).toHaveValue(note);
    await taskRow(page, text).locator('.note-input').fill('An unsaved draft that must disappear too');
    await page.getByRole('button', { name: `Delete note for ${text}`, exact: true }).click();
    await saved(page);
    await expect(page.getByRole('button', { name: `Add note to ${text}`, exact: true })).toBeFocused();
    await expect(taskRow(page, text)).toBeVisible();
    await expect(taskRow(page, text).locator('.task-note')).toHaveCount(0);
    await expect(taskRow(other.page, text).locator('.task-note')).toHaveCount(0);
    const current = (await (await request.get('/api/list')).json()).tasks.find(item => item.id === id);
    expect(current).toEqual(retainedTask);
    await expect(taskRow(page, text).getByRole('link', { name: 'reference.txt', exact: true })).toBeVisible();
    const download = await request.get(path);
    expect(download.status()).toBe(200);
    expect(await download.body()).toEqual(bytes);

    // A later shared-state render must not bring the discarded draft back.
    await mutate(request, { type: 'priority', id, priority: 'later' });
    await expect(page.locator('#done-list .task-text')).toHaveText([text]);
    await expect(taskRow(page, text).locator('.task-note')).toHaveCount(0);
    await page.reload();
    await saved(page);
    await expect(taskRow(page, text).locator('.task-note')).toHaveCount(0);
    await expect(taskRow(page, text).getByRole('link', { name: 'reference.txt', exact: true })).toBeVisible();
    await other.page.reload();
    await saved(other.page);
    await expect(taskRow(other.page, text).locator('.task-note')).toHaveCount(0);
  } finally {
    await other.context.close();
  }
});

test('dragging a task retains its saved note and reordering persists after reload', async ({ page }) => {
  const text = 'Drag the noted task';
  await add(page, text);
  await add(page, 'Keep this task');
  await writeNote(page, text, 'This note moves with its task.');
  // Hiding the saved note's actions animates the following row into its shorter layout.
  // Measure the drop target once that movement has finished.
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished'));
  const title = await taskRow(page, text).locator('.task-text').boundingBox();
  const destination = await taskRow(page, 'Keep this task').boundingBox();
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height - 3, { steps: 15 });
  await expect(page.locator('.drag-overlay')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(page.locator('#main-list .task-text')).toHaveText(['Keep this task', text]);
  await expect(taskRow(page, text).locator('.note-input')).toHaveValue('This note moves with its task.');
  await saved(page);
  await page.reload();
  await saved(page);
  await expect(page.locator('#main-list .task-text')).toHaveText(['Keep this task', text]);
  await expect(taskRow(page, text).locator('.note-input')).toHaveValue('This note moves with its task.');
});
