import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const row = (page, id) => page.locator(`.task:not(.drag-overlay)[data-task-id="${id}"]`);
const newInput = (page, parent) => page.getByRole('textbox', { name: `New sub-item for ${parent}`, exact: true });
const editInput = (page, parent) => page.getByRole('textbox', { name: `Sub-item text for ${parent}`, exact: true });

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
  const input = page.getByRole('textbox', { name: 'New task', exact: true });
  await input.fill(text);
  await input.press('Enter');
  const task = page.locator('.task').filter({ has: page.getByText(text, { exact: true }) });
  await expect(task).toBeVisible();
  await saved(page);
  return task.getAttribute('data-task-id');
}

async function addSubitem(page, id, parent, text) {
  if (!await newInput(page, parent).count()) {
    await row(page, id).getByRole('button', { name: `Add sub-item to ${parent}`, exact: true }).click();
  }
  await newInput(page, parent).fill(text);
  await newInput(page, parent).press('Enter');
  await expect(row(page, id).getByRole('button', { name: `Edit sub-item ${text.trim()}`, exact: true })).toBeVisible();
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

test.beforeEach(async ({ page, request }) => {
  const response = await request.get('/api/list');
  expect(response.status()).toBe(200);
  for (const task of (await response.json()).tasks) await mutate(request, { type: 'delete', id: task.id });
  await page.goto('/');
  await saved(page);
});

test('sub-items support repeated additions, validation, editing, completion, and deletion', async ({ page, request }) => {
  const parent = 'Prepare the trip';
  const id = await add(page, parent);
  await row(page, id).getByRole('button', { name: `Set priority for ${parent}`, exact: true }).click();
  await page.getByRole('menuitem', { name: `Add sub-item to ${parent}`, exact: true }).click();
  await expect(newInput(page, parent)).toBeFocused();
  await expect(newInput(page, parent)).toHaveAttribute('maxlength', '500');
  await newInput(page, parent).fill('   ');
  await newInput(page, parent).press('Enter');
  await expect(row(page, id).locator('.subitem')).toHaveCount(0);
  await expect(newInput(page, parent)).toBeVisible();
  // Dismiss Firefox's native validation popup before continuing with the checklist.
  await newInput(page, parent).press('Tab');

  await addSubitem(page, id, parent, '  Book <b>plain text</b> tickets  ');
  await expect(newInput(page, parent)).toHaveValue('');
  await expect(newInput(page, parent)).toBeFocused();
  await addSubitem(page, id, parent, 'Pack a bag');
  await newInput(page, parent).fill('Discard this addition');
  await newInput(page, parent).press('Escape');
  await expect(newInput(page, parent)).toHaveCount(0);
  await expect(row(page, id).locator('.subitem')).toHaveCount(2);
  await expect(row(page, id).locator('.subitem b')).toHaveCount(0);
  await expect(row(page, id).getByText('0 of 2 complete', { exact: true })).toBeVisible();
  await row(page, id).getByRole('button', { name: `Add another sub-item to ${parent}`, exact: true }).click();
  await expect(newInput(page, parent)).toBeFocused();
  await page.getByRole('button', { name: 'Cancel sub-item', exact: true }).click();
  await expect(newInput(page, parent)).toHaveCount(0);

  await row(page, id).getByRole('button', { name: 'Edit sub-item Pack a bag', exact: true }).click();
  await editInput(page, parent).fill('');
  await page.getByRole('button', { name: 'Save sub-item', exact: true }).click();
  await expect(editInput(page, parent)).toBeVisible();
  await editInput(page, parent).fill('Discard this edit');
  await page.getByRole('button', { name: 'Cancel sub-item', exact: true }).click();
  await expect(row(page, id).getByRole('button', { name: 'Edit sub-item Pack a bag', exact: true })).toBeVisible();
  await row(page, id).getByRole('button', { name: 'Edit sub-item Pack a bag', exact: true }).click();
  await editInput(page, parent).fill('Pack the suitcase');
  await editInput(page, parent).press('Enter');
  await row(page, id).getByRole('checkbox', { name: 'Complete sub-item Pack the suitcase', exact: true }).click();
  await expect(row(page, id).getByText('1 of 2 complete', { exact: true })).toBeVisible();
  await expect(row(page, id).getByRole('checkbox', { name: `Complete ${parent}`, exact: true })).toHaveAttribute('aria-checked', 'false');
  await row(page, id).getByRole('button', { name: 'Delete sub-item Book <b>plain text</b> tickets', exact: true }).click();
  await saved(page);
  const task = (await (await request.get('/api/list')).json()).tasks.find(task => task.id === id);
  expect(task.subitems).toEqual([{ id: expect.any(String), text: 'Pack the suitcase', completed: true }]);
  expect(task.completed).toBe(false);
  await row(page, id).getByRole('button', { name: 'Delete sub-item Pack the suitcase', exact: true }).click();
  await saved(page);
  await expect(row(page, id).locator('.subitem')).toHaveCount(0);
  expect((await (await request.get('/api/list')).json()).tasks[0]).not.toHaveProperty('subitems');
});

test('sub-item changes sync to a separate device and survive reloads', async ({ page, browser }) => {
  const parent = 'Coordinate the launch';
  const id = await add(page, parent);
  const other = await otherDevice(browser);
  try {
    await addSubitem(page, id, parent, 'Review the checklist');
    await newInput(page, parent).press('Escape');
    await saved(page);
    await expect(row(other.page, id).getByRole('button', { name: 'Edit sub-item Review the checklist', exact: true })).toBeVisible();
    await row(other.page, id).getByRole('button', { name: 'Edit sub-item Review the checklist', exact: true }).click();
    await editInput(other.page, parent).fill('Review the final checklist');
    await editInput(other.page, parent).press('Enter');
    await saved(other.page);
    await expect(row(page, id).getByRole('button', { name: 'Edit sub-item Review the final checklist', exact: true })).toBeVisible();
    await row(page, id).getByRole('checkbox', { name: 'Complete sub-item Review the final checklist', exact: true }).click();
    await saved(page);
    await expect(row(other.page, id).getByRole('checkbox', { name: 'Mark sub-item Review the final checklist incomplete', exact: true })).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await saved(page);
    await expect(row(page, id).getByText('1 of 1 complete', { exact: true })).toBeVisible();
    await row(other.page, id).getByRole('button', { name: 'Delete sub-item Review the final checklist', exact: true }).click();
    await saved(other.page);
    await expect(row(page, id).locator('.subitem')).toHaveCount(0);
  } finally {
    await other.context.close();
  }
});

test('dragging sub-items saves their order and cancels drops on another task', async ({ page, request }) => {
  const prepare = row(page, 'prepare');
  const travel = row(page, 'travel');
  await mutate(request, { type: 'add', task: { id: 'prepare', text: 'Prepare' } });
  for (const text of ['Pack', 'Plan', 'Book']) {
    await mutate(request, { type: 'subitem-add', id: 'prepare', subitem: { id: text.toLowerCase(), text } });
  }
  await mutate(request, { type: 'subitem-complete', id: 'prepare', subitemId: 'pack', completed: true });
  await mutate(request, { type: 'add', task: { id: 'travel', text: 'Travel' } });
  await mutate(request, { type: 'subitem-add', id: 'travel', subitem: { id: 'pack', text: 'Fly' } });
  const pack = prepare.locator('.subitem[data-subitem-id="pack"]');
  const book = prepare.locator('.subitem[data-subitem-id="book"]');
  const plan = prepare.locator('.subitem[data-subitem-id="plan"]');
  await expect(book).toBeVisible();
  await expect(pack.getByRole('button', { name: 'Reorder sub-item Pack', exact: true }).locator('svg')).toHaveCount(0);
  await pack.hover();
  await expect(page.locator(':hover').last()).toHaveCSS('cursor', 'grab');
  const packText = pack.getByRole('button', { name: 'Edit sub-item Pack', exact: true });
  await packText.hover();
  await expect(page.locator(':hover').last()).toHaveCSS('cursor', 'pointer');
  for (const control of [packText, pack.getByRole('checkbox'), pack.getByRole('button', { name: 'Delete sub-item Pack' })]) {
    await control.hover();
    await page.mouse.down();
    await book.hover();
    await expect(page.locator('.drag-overlay')).toHaveCount(0);
    await page.mouse.up();
  }
  await expect(prepare.locator('.subitem-text')).toHaveText(['Pack', 'Plan', 'Book']);
  const bounds = await book.boundingBox();
  await pack.dragTo(book, { targetPosition: { x: 10, y: bounds.height - 2 } });
  await expect(prepare.locator('.subitem-text')).toHaveText(['Plan', 'Book', 'Pack']);
  await saved(page);

  const foreignItem = travel.locator('.subitem');
  await foreignItem.scrollIntoViewIfNeeded();
  await plan.hover();
  const last = await pack.boundingBox();
  const foreign = await foreignItem.boundingBox();
  await page.mouse.down();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height - 2, { steps: 8 });
  await expect(page.locator('.subitem.drag-overlay')).toHaveCSS('cursor', 'grabbing');
  await page.mouse.move(foreign.x + foreign.width / 2, foreign.y + foreign.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(prepare.locator('.subitem-text')).toHaveText(['Plan', 'Book', 'Pack']);
  await expect(travel.locator('.subitem-text')).toHaveText(['Fly']);
  await book.dragTo(plan, { targetPosition: { x: 10, y: 2 } });
  await expect(prepare.locator('.subitem-text')).toHaveText(['Book', 'Plan', 'Pack']);
  await saved(page);

  const { tasks } = await (await request.get('/api/list')).json();
  expect(tasks.map(task => task.id)).toEqual(['prepare', 'travel']);
  expect(tasks[0].subitems.map(item => item.id)).toEqual(['book', 'plan', 'pack']);
  await page.reload();
  await expect(prepare.locator('.subitem-text')).toHaveText(['Book', 'Plan', 'Pack']);
  await expect(prepare.getByRole('checkbox', { name: 'Mark sub-item Pack incomplete', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
});

test('the space after a wrapped sub-item label can start a drag', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const parent = 'Departure';
  const id = await add(page, parent);
  const text = 'Collect the tickets and check the departure time for the trip';
  await addSubitem(page, id, parent, text);
  await addSubitem(page, id, parent, 'Board');
  await newInput(page, parent).press('Escape');
  const items = row(page, id).locator('.subitem');
  await items.first().scrollIntoViewIfNeeded();
  const lines = await items.first().getByText(text, { exact: true }).evaluate(label => {
    const range = document.createRange();
    range.selectNodeContents(label);
    return [...range.getClientRects()].map(rect => rect.toJSON());
  });
  expect(lines.length).toBeGreaterThan(1);
  const last = lines.at(-1);
  const end = await items.last().boundingBox();
  await page.mouse.move(last.right + 4, last.y + last.height / 2);
  await expect(page.locator(':hover').last()).toHaveCSS('cursor', 'grab');
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height - 2, { steps: 8 });
  await page.mouse.up();
  await expect(items.locator('.subitem-text')).toHaveText(['Board', text]);
});

test('keyboard reordering keeps the moved sub-item focused and in view', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 420 });
  const id = await add(page, 'Review');
  const steps = Array.from({ length: 15 }, (_, index) => `Step ${index + 1}`);
  for (const text of steps) {
    await mutate(request, { type: 'subitem-add', id, subitem: { id: randomUUID(), text } });
  }
  const items = row(page, id).locator('.subitem-text');
  await expect(items).toHaveText(steps);
  const reorder = row(page, id).getByRole('button', { name: 'Reorder sub-item Step 1', exact: true });
  await expect(reorder).toHaveAttribute('aria-describedby', 'subitem-drag-help');
  await reorder.scrollIntoViewIfNeeded();
  await reorder.press('End');
  await expect(items).toHaveText([...steps.slice(1), steps[0]]);
  await saved(page);
  await expect(reorder).toBeFocused();
  await expect(reorder).toBeInViewport({ ratio: 1 });
  await reorder.press('Home');
  await expect(items).toHaveText(steps);
  await expect(reorder).toBeInViewport({ ratio: 1 });
  await reorder.press('ArrowDown');
  await expect(items).toHaveText([steps[1], steps[0], ...steps.slice(2)]);
});

test('incoming updates preserve sub-item drafts and selection while remote deletions remove editors', async ({ page, request }) => {
  const parent = 'Keep drafts while collaborating';
  const id = await add(page, parent);
  await addSubitem(page, id, parent, 'Saved child');
  await newInput(page, parent).press('Escape');
  await saved(page);
  await row(page, id).getByRole('button', { name: 'Edit sub-item Saved child', exact: true }).click();
  await editInput(page, parent).fill('An unfinished child edit');
  await editInput(page, parent).evaluate(input => input.setSelectionRange(3, 12));
  const child = (await (await request.get('/api/list')).json()).tasks[0].subitems[0];
  await mutate(request, { type: 'subitem-add', id, subitem: { id: randomUUID(), text: 'Another device added this' } });
  await expect(row(page, id).locator('.subitem')).toHaveCount(2);
  await expect(editInput(page, parent)).toHaveValue('An unfinished child edit');
  await expect(editInput(page, parent)).toBeFocused();
  expect(await editInput(page, parent).evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([3, 12]);
  await editInput(page, parent).press('Tab');
  const saveButton = page.getByRole('button', { name: 'Save sub-item', exact: true });
  await expect(saveButton).toBeFocused();
  await mutate(request, { type: 'priority', id, priority: 'now' });
  await expect(row(page, id)).toHaveClass(/is-now/);
  await expect(saveButton).toBeFocused();
  await mutate(request, { type: 'subitem-delete', id, subitemId: child.id });
  await expect(editInput(page, parent)).toHaveCount(0);
  await expect(row(page, id).locator('.subitem')).toHaveCount(1);
  await addSubitem(page, id, parent, 'Keep a fresh addition');
  await newInput(page, parent).fill('An unfinished addition');
  await mutate(request, { type: 'delete', id });
  await expect(row(page, id)).toHaveCount(0);
  await expect(newInput(page, parent)).toHaveCount(0);
  expect((await (await request.get('/api/list')).json()).tasks).toEqual([]);
});

test('sub-items stay with their parent across priority, completion, and reopening', async ({ page, request }) => {
  const parent = 'One task with separate steps';
  const id = await add(page, parent);
  await addSubitem(page, id, parent, 'Finished step');
  await addSubitem(page, id, parent, 'Pending step');
  await newInput(page, parent).press('Escape');
  await row(page, id).getByRole('checkbox', { name: 'Complete sub-item Finished step', exact: true }).click();
  await saved(page);
  const before = (await (await request.get('/api/list')).json()).tasks[0].subitems;
  await mutate(request, { type: 'priority', id, priority: 'later' });
  await page.getByRole('button', { name: 'Show Later tasks', exact: true }).click();
  await expect(page.locator('#later-list').locator(`[data-task-id="${id}"]`)).toBeVisible();
  await row(page, id).getByRole('checkbox', { name: `Complete ${parent}`, exact: true }).click();
  await saved(page);
  await expect(page.locator('#done-list').locator(`[data-task-id="${id}"]`)).toBeVisible();
  await expect(row(page, id).getByText('1 of 2 complete', { exact: true })).toBeVisible();
  await row(page, id).getByRole('checkbox', { name: `Mark ${parent} incomplete`, exact: true }).click();
  await saved(page);
  await expect(page.locator('#later-list').locator(`[data-task-id="${id}"]`)).toBeVisible();
  const reopened = (await (await request.get('/api/list')).json()).tasks[0];
  expect(reopened).toMatchObject({ completed: false, priority: 'later', subitems: before });
  await mutate(request, { type: 'delete', id });
  await expect(row(page, id)).toHaveCount(0);
});

test('queued sub-item additions, edits, checks, and deletions survive reload and reconnect', async ({ page, context, request }) => {
  const parent = 'Work through the connection outage';
  const id = await add(page, parent);
  const rejectWrites = async route => {
    if (route.request().method() === 'POST') await route.abort('failed');
    else await route.continue();
  };
  await context.route('**/api/list', rejectWrites);
  await addSubitem(page, id, parent, 'Offline first step');
  await addSubitem(page, id, parent, 'Delete this offline step');
  await newInput(page, parent).press('Escape');
  await row(page, id).getByRole('button', { name: 'Edit sub-item Offline first step', exact: true }).click();
  await editInput(page, parent).fill('Renamed offline step');
  await editInput(page, parent).press('Enter');
  await row(page, id).getByRole('checkbox', { name: 'Complete sub-item Renamed offline step', exact: true }).click();
  await row(page, id).getByRole('button', { name: 'Delete sub-item Delete this offline step', exact: true }).click();
  await expect(page.locator('#save-status')).toContainText(/Offline|pending|retry/i);
  await page.reload();
  await expect(row(page, id).locator('.subitem')).toHaveCount(1);
  await expect(row(page, id).getByRole('checkbox', { name: 'Mark sub-item Renamed offline step incomplete', exact: true })).toHaveAttribute('aria-checked', 'true');
  await context.unroute('**/api/list', rejectWrites);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page);
  expect((await (await request.get('/api/list')).json()).tasks[0].subitems).toEqual([
    { id: expect.any(String), text: 'Renamed offline step', completed: true },
  ]);
});

test('sub-item controls and long text fit mobile without dragging or moving their parent', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const parent = 'An urgent task with a long title and nested steps';
  const id = await add(page, parent);
  await row(page, id).getByRole('button', { name: `Set priority for ${parent}`, exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Now!', exact: true }).click();
  await addSubitem(page, id, parent, 'A very long nested step with an unbroken reference ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  const input = newInput(page, parent);
  await input.fill('Keep this typed text');
  await input.press('Home');
  await input.press('ArrowRight');
  await input.press('ArrowDown');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Keep this typed text');
  const bounds = await input.boundingBox();
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 45, bounds.y + bounds.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await input.press('Escape');
  const childText = (await row(page, id).locator('.subitem-text').allTextContents())[0];
  await row(page, id).getByRole('checkbox', { name: `Complete sub-item ${childText}`, exact: true }).click();
  await expect(row(page, id).getByText('1 of 1 complete', { exact: true })).toBeVisible();
  await expect(page.locator('#main-list').locator(`[data-task-id="${id}"]`)).toBeVisible();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await saved(page);
});

test('a new sub-item draft survives another device filling the task to capacity', async ({ page, request }) => {
  test.setTimeout(60_000);
  const parent = 'Keep a draft at the shared sub-item limit';
  const id = await add(page, parent);
  const seeds = Array.from({ length: 99 }, (_, index) => ({ id: randomUUID(), text: `Existing step ${index + 1}` }));
  for (const subitem of seeds) await mutate(request, { type: 'subitem-add', id, subitem });
  await expect(row(page, id).locator('.subitem')).toHaveCount(99);
  await row(page, id).getByRole('button', { name: `Add sub-item to ${parent}`, exact: true }).click();
  const draft = 'Keep this draft at capacity';
  const input = newInput(page, parent);
  await input.fill(draft);
  await input.evaluate(input => input.setSelectionRange(5, 15));
  const remote = { id: randomUUID(), text: 'The last available step from another device' };
  await mutate(request, { type: 'subitem-add', id, subitem: remote });
  await expect(row(page, id).locator('.subitem')).toHaveCount(100);
  await expect(input).toHaveValue(draft);
  await expect(input).toBeFocused();
  expect(await input.evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([5, 15]);
  const save = row(page, id).getByRole('button', { name: 'Save sub-item', exact: true });
  await expect(save).toBeDisabled();
  await expect(row(page, id).getByText('Delete a sub-item to add another.', { exact: true })).toBeVisible();

  await mutate(request, { type: 'subitem-delete', id, subitemId: seeds[0].id });
  await expect(row(page, id).locator('.subitem')).toHaveCount(99);
  await expect(input).toHaveValue(draft);
  await expect(input).toBeFocused();
  await expect(save).toBeEnabled();
  await input.press('Enter');
  await saved(page);
  await expect(row(page, id).locator('.subitem')).toHaveCount(100);
  await expect(row(page, id).getByRole('button', { name: `Edit sub-item ${draft}`, exact: true })).toBeVisible();
  const task = (await (await request.get('/api/list')).json()).tasks.find(task => task.id === id);
  expect(task.subitems).toHaveLength(100);
  expect(task.subitems).toContainEqual({ ...remote, completed: false });
  expect(task.subitems).toContainEqual({ id: expect.any(String), text: draft, completed: false });
  expect(task.subitems.some(subitem => subitem.id === seeds[0].id)).toBe(false);
});
