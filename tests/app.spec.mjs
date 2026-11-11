import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const main = (page) => page.locator('#main-list');
const later = (page) => page.locator('#later-list');
const done = (page) => page.locator('#done-list');
const history = (page) => page.locator('#history-list');
const task = (page, text) => page.locator('.task:not(.drag-overlay)').filter({
  has: page.locator('.task-text', { hasText: text }),
});

async function saved(page) {
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#save-status')).toBeHidden();
}

async function mutation(request, action) {
  const response = await request.post('/api/list', { data: { operationId: randomUUID(), action } });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function otherDevice(browser) {
  const context = await browser.newContext({
    baseURL: 'http://127.0.0.1:5175',
    viewport: { width: 1000, height: 900 },
  });
  const page = await context.newPage();
  await page.goto('/');
  await saved(page);
  return { context, page };
}

async function add(page, text) {
  await page.getByRole('textbox', { name: 'New task', exact: true }).fill(text);
  await page.getByRole('textbox', { name: 'New task', exact: true }).press('Enter');
  await expect(task(page, text)).toBeVisible();
  await saved(page);
}

async function showLater(page) {
  const toggle = page.getByRole('button', { name: 'Show Later tasks', exact: true });
  if (await toggle.count()) await toggle.click();
}

async function setPriority(page, text, priority) {
  if (!await task(page, text).isVisible()) await showLater(page);
  await task(page, text).click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menuitemradio', { name: priority, exact: true }).click();
  await saved(page);
}

async function beginDrag(page, text, { padding = false } = {}) {
  const box = await (padding ? task(page, text) : task(page, text).locator('.task-text')).boundingBox();
  expect(box).not.toBeNull();
  const point = { x: box.x + (padding ? 6 : box.width / 2), y: box.y + box.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 10, point.y + 12, { steps: 4 });
  await expect(page.locator('.drag-overlay')).toBeVisible();
  await expect(page.locator('.drag-overlay')).toContainText(text);
  return point;
}

test.beforeEach(async ({ page, request }) => {
  const response = await request.get('/api/list');
  expect(response.ok()).toBeTruthy();
  const snapshot = await response.json();
  for (const item of snapshot.tasks) await mutation(request, { type: 'delete', id: item.id });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'TO DO', exact: true })).toBeVisible();
  await saved(page);
});

test('adds tasks with Enter or the add button and rejects blank text', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'New task', exact: true });
  await expect(input).toHaveValue('');
  await input.fill('   ');
  await input.press('Enter');
  await expect(main(page).locator('li[data-task-id]')).toHaveCount(0);

  await input.fill('  Plan the weekend  ');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(main(page).locator('.task-text')).toHaveText(['Plan the weekend']);
  await saved(page);
  await expect(input).toHaveValue('');
  await add(page, 'Water the plants');
  await expect(main(page).locator('.task-text')).toHaveText(['Plan the weekend', 'Water the plants']);
});

test('right-click priority menu pins Now and moves Later tasks into their section', async ({ page }) => {
  await add(page, 'Book the dentist');
  await add(page, 'Pay the invoice');
  await add(page, 'Organize the garage');

  await setPriority(page, 'Pay the invoice', 'Now!');
  await expect(main(page).locator('.task-text')).toHaveText([
    'Pay the invoice', 'Book the dentist', 'Organize the garage',
  ]);
  await setPriority(page, 'Organize the garage', 'Later');
  await expect(main(page).locator('.task-text')).toHaveText(['Pay the invoice', 'Book the dentist']);
  await expect(later(page).locator('.task-text')).toHaveText(['Organize the garage']);

  await setPriority(page, 'Organize the garage', 'Today');
  await expect(later(page).locator('li[data-task-id]')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText([
    'Pay the invoice', 'Book the dentist', 'Organize the garage',
  ]);
});

test('completion, priorities, and task order survive reloading', async ({ page }) => {
  await add(page, 'Buy fresh coffee');
  await add(page, 'Send the proposal');
  await add(page, 'Read a new book');
  await setPriority(page, 'Send the proposal', 'Now!');
  await setPriority(page, 'Read a new book', 'Later');
  await page.getByRole('checkbox', { name: 'Complete Buy fresh coffee', exact: true }).click();
  await saved(page);

  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(['Send the proposal']);
  await expect(done(page).locator('.task-text')).toHaveText(['Buy fresh coffee']);
  await expect(later(page).locator('.task-text')).toHaveText(['Read a new book']);
  const completed = page.getByRole('checkbox', { name: 'Mark Buy fresh coffee incomplete', exact: true });
  await expect(completed).toHaveAttribute('aria-checked', 'true');
  await completed.click();
  await expect(page.getByRole('checkbox', { name: 'Complete Buy fresh coffee', exact: true }))
    .toHaveAttribute('aria-checked', 'false');
  await saved(page);
});

test('completed tasks move to Done, can be hidden, and restore their original priority', async ({ page, request }) => {
  await add(page, 'Finish today');
  await add(page, 'Finish later');
  await setPriority(page, 'Finish later', 'Later');
  await page.getByRole('checkbox', { name: 'Complete Finish today', exact: true }).click();
  await saved(page);
  await expect(main(page).locator('.task-text')).toHaveCount(0);
  await expect(done(page).locator('.task-text')).toHaveText(['Finish today']);
  await expect(page.locator('#main-count')).toHaveText('0');
  await expect(page.locator('#done-count')).toHaveText('1');
  await expect(page.locator('#completion-summary')).toHaveCount(0);
  expect(await page.locator('.task-section').evaluateAll(sections => sections.map(section => section.id)))
    .toEqual(['main-section', 'done-section', 'later-section', 'history-section']);

  await page.getByRole('button', { name: 'Hide Done tasks', exact: true }).click();
  const showDone = page.getByRole('button', { name: 'Show Done tasks', exact: true });
  await expect(showDone).toHaveAttribute('aria-expanded', 'false');
  await expect(task(page, 'Finish today')).toBeHidden();
  await page.getByRole('checkbox', { name: 'Complete Finish later', exact: true }).click();
  await saved(page);
  await expect(page.locator('#done-count')).toHaveText('2');
  await expect(task(page, 'Finish later')).toBeHidden();
  await expect(showDone).toHaveAttribute('aria-expanded', 'false');

  await showDone.focus();
  await showDone.press('Enter');
  await expect(page.getByRole('button', { name: 'Hide Done tasks', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(done(page).locator('.task-text')).toHaveText(['Finish later', 'Finish today']);
  await page.getByRole('button', { name: 'Hide Later tasks', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Mark Finish later incomplete', exact: true }).click();
  await saved(page);
  await expect(later(page).locator('.task-text')).toHaveText(['Finish later']);
  await expect(task(page, 'Finish later')).toBeVisible();
  await expect(done(page).locator('.task-text')).toHaveText(['Finish today']);
  const restored = (await (await request.get('/api/list')).json()).tasks.find(item => item.text === 'Finish later');
  expect(restored).toMatchObject({ priority: 'later', completed: false });
  expect(restored).not.toHaveProperty('completedAt');
  expect(restored).not.toHaveProperty('archivedAt');
});

test('Later and History load collapsed while Done loads expanded after every reload', async ({ page, request }) => {
  const laterToggle = page.getByRole('button', { name: 'Show Later tasks', exact: true });
  const historyToggle = page.getByRole('button', { name: 'Show History tasks', exact: true });
  await expect(laterToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Hide Done tasks', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await add(page, 'Keep for later');
  await setPriority(page, 'Keep for later', 'Later');
  await add(page, 'Completed today');
  await page.getByRole('checkbox', { name: 'Complete Completed today', exact: true }).click();
  await saved(page);
  const archivedId = randomUUID();
  await mutation(request, { type: 'add', task: { id: archivedId, text: 'Completed previously' } });
  await mutation(request, { type: 'complete', id: archivedId, completed: true, completedAt: '2026-01-01T12:00:00.000Z' });
  await expect(history(page).locator('.task-text')).toHaveText(['Completed previously']);
  await historyToggle.click();
  await expect(task(page, 'Completed previously')).toBeVisible();
  await page.getByRole('button', { name: 'Hide Done tasks', exact: true }).click();
  await expect(task(page, 'Completed today')).toBeHidden();
  await page.reload();
  await saved(page);

  await expect(laterToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(task(page, 'Keep for later')).toBeHidden();
  await expect(task(page, 'Completed previously')).toBeHidden();
  await expect(task(page, 'Completed today')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hide Done tasks', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await laterToggle.focus();
  await laterToggle.press('Space');
  await expect(task(page, 'Keep for later')).toBeVisible();
  await historyToggle.click();
  await expect(task(page, 'Completed previously')).toBeVisible();
  await expect(page.locator('#history-count')).toHaveText('1');
});

test('previous-day completions appear in History live and can be reopened', async ({ page, browser, request }) => {
  await add(page, 'An earlier completed task');
  const id = await task(page, 'An earlier completed task').getAttribute('data-task-id');
  const other = await otherDevice(browser);
  try {
    const completedAt = '2026-01-01T12:00:00.000Z';
    const snapshot = await mutation(request, { type: 'complete', id, completed: true, completedAt });
    const archived = snapshot.tasks.find(item => item.id === id);
    expect(archived.completedAt).toBe(completedAt);
    expect(Date.parse(archived.archivedAt)).toBeGreaterThan(Date.parse(completedAt));
    for (const device of [page, other.page]) {
      await expect(main(device).locator('.task-text')).toHaveCount(0);
      await expect(done(device).locator('.task-text')).toHaveCount(0);
      await expect(history(device).locator('.task-text')).toHaveText(['An earlier completed task']);
      await expect(task(device, 'An earlier completed task')).toBeHidden();
      await device.getByRole('button', { name: 'Show History tasks', exact: true }).click();
      await expect(task(device, 'An earlier completed task')).toBeVisible();
    }
    await other.page.getByRole('checkbox', { name: 'Mark An earlier completed task incomplete', exact: true }).click();
    await saved(other.page);
    await expect(main(page).locator('.task-text')).toHaveText(['An earlier completed task']);
    await expect(history(page).locator('.task-text')).toHaveCount(0);
  } finally {
    await other.context.close();
  }
});

test('completed tasks stay in Done when keyboard or pointer movement is attempted', async ({ page, request }) => {
  await add(page, 'Keep completed');
  await add(page, 'Keep active');
  await page.getByRole('checkbox', { name: 'Complete Keep completed', exact: true }).click();
  await saved(page);
  const before = await (await request.get('/api/list')).json();
  const completed = task(page, 'Keep completed');
  await completed.focus();
  await completed.press('ArrowRight');
  await completed.press('Home');
  await completed.press('ArrowDown');
  const box = await completed.locator('.task-text').boundingBox();
  await page.mouse.move(box.x + 12, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 24, box.y + box.height + 30, { steps: 5 });
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await page.mouse.up();
  await expect(done(page).locator('.task-text')).toHaveText(['Keep completed']);
  await expect(main(page).locator('.task-text')).toHaveText(['Keep active']);
  expect(await (await request.get('/api/list')).json()).toEqual(before);
});

test('priority menu is keyboard accessible and Escape returns focus', async ({ page }) => {
  await add(page, 'Check the calendar');
  const trigger = page.getByRole('button', { name: 'Set priority for Check the calendar', exact: true });
  await trigger.focus();
  await trigger.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Today', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('deletes a task through its menu and persists the deletion', async ({ page }) => {
  await add(page, 'Remove this reminder');
  await task(page, 'Remove this reminder').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete Remove this reminder', exact: true }).click();
  await expect(main(page).locator('li[data-task-id]')).toHaveCount(0);
  await saved(page);
  await page.reload();
  await expect(main(page).locator('li[data-task-id]')).toHaveCount(0);
});

test('dragging keeps the task visible and reorders the main list on release', async ({ page }) => {
  await add(page, 'First task');
  await add(page, 'Second task');
  await add(page, 'Third task');
  await expect(page.locator('.drag-handle')).toHaveCount(0);
  const first = task(page, 'First task');
  await expect(first).toHaveAttribute('tabindex', '0');
  await expect(first).toHaveAttribute('aria-label', 'First task');
  await expect(first).toHaveAttribute('aria-describedby', 'drag-help');
  const text = await first.locator('.task-text').boundingBox();
  await page.mouse.move(text.x + 12, text.y + text.height / 2);
  await page.mouse.down();
  await page.mouse.move(text.x + 14, text.y + text.height / 2 + 2);
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await page.mouse.up();
  await expect(main(page).locator('.task-text')).toHaveText(['First task', 'Second task', 'Third task']);
  await expect(first.locator('.check-button')).toHaveAttribute('aria-checked', 'false');
  await saved(page);

  const target = await task(page, 'Third task').boundingBox();
  await beginDrag(page, 'First task');
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 4, { steps: 14 });
  await expect(page.locator('.drop-placeholder')).toBeVisible();
  const rotation = await page.locator('.drag-overlay').evaluate(element => {
    const transform = new DOMMatrix(getComputedStyle(element).transform);
    return { b: transform.b, c: transform.c };
  });
  expect(rotation).toEqual({ b: 0, c: 0 });
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('');
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText(['Second task', 'Third task', 'First task']);
  await saved(page);
  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(['Second task', 'Third task', 'First task']);
});

test('dragging between sections updates the task priority', async ({ page }) => {
  await add(page, 'Move me between lists');
  await showLater(page);
  await beginDrag(page, 'Move me between lists', { padding: true });
  const destination = await later(page).boundingBox();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 16 });
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(later(page).locator('.task-text')).toHaveText(['Move me between lists']);
  await expect(main(page).locator('li[data-task-id]')).toHaveCount(0);

  await task(page, 'Move me between lists').click({ button: 'right' });
  await expect(page.getByRole('menuitemradio', { name: 'Later', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await beginDrag(page, 'Move me between lists');
  const returnDestination = await main(page).boundingBox();
  await page.mouse.move(returnDestination.x + returnDestination.width / 2, returnDestination.y + returnDestination.height / 2, { steps: 16 });
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText(['Move me between lists']);
});

test('Escape cancels an active drag and restores the original order', async ({ page }) => {
  const originalOrder = ['Keep this first', 'Keep this second', 'Keep this third'];
  for (const text of originalOrder) await add(page, text);
  const destination = await task(page, 'Keep this third').boundingBox();
  await beginDrag(page, 'Keep this first');
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height - 4, { steps: 14 });
  await expect(page.locator('.drop-placeholder')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(page.locator('.drop-placeholder')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText(originalOrder);
  await page.mouse.up();
  await saved(page);
  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(originalOrder);
});

test('separate devices see additions, priorities, completion, movement, and deletion live', async ({ page, browser }) => {
  const other = await otherDevice(browser);
  try {
    await add(page, 'Buy coffee beans');
    await add(page, 'Send the invoice');
    await expect(main(other.page).locator('.task-text')).toHaveText(['Buy coffee beans', 'Send the invoice']);

    await setPriority(other.page, 'Send the invoice', 'Now!');
    await expect(main(page).locator('.task-text')).toHaveText(['Send the invoice', 'Buy coffee beans']);
    await other.page.getByRole('checkbox', { name: 'Complete Buy coffee beans', exact: true }).click();
    await saved(other.page);
    await expect(page.getByRole('checkbox', { name: 'Mark Buy coffee beans incomplete', exact: true }))
      .toHaveAttribute('aria-checked', 'true');

    await expect(done(other.page).locator('.task-text')).toHaveText(['Buy coffee beans']);
    await page.getByRole('checkbox', { name: 'Mark Buy coffee beans incomplete', exact: true }).click();
    await saved(page);
    await expect(main(other.page).locator('.task-text')).toHaveText(['Send the invoice', 'Buy coffee beans']);
    await task(page, 'Buy coffee beans').press('ArrowRight');
    await saved(page);
    await expect(later(other.page).locator('.task-text')).toHaveText(['Buy coffee beans']);

    await task(other.page, 'Send the invoice').click({ button: 'right' });
    await other.page.getByRole('menuitem', { name: 'Delete Send the invoice', exact: true }).click();
    await saved(other.page);
    await expect(main(page).locator('.task-text')).toHaveCount(0);
    await page.reload();
    await saved(page);
    await expect(later(page).locator('.task-text')).toHaveText(['Buy coffee beans']);
  } finally {
    await other.context.close();
  }
});

test('simultaneous additions from separate devices retain both items', async ({ page, browser, request }) => {
  const other = await otherDevice(browser);
  try {
    await page.getByRole('textbox', { name: 'New task' }).fill('Added on the laptop');
    await other.page.getByRole('textbox', { name: 'New task' }).fill('Added on the phone');
    await Promise.all([
      page.getByRole('textbox', { name: 'New task' }).press('Enter'),
      other.page.getByRole('textbox', { name: 'New task' }).press('Enter'),
    ]);
    await Promise.all([saved(page), saved(other.page)]);
    const expected = ['Added on the laptop', 'Added on the phone'];
    for (const device of [page, other.page]) {
      await expect.poll(async () => (await main(device).locator('.task-text').allTextContents()).sort()).toEqual(expected);
    }
    const snapshot = await (await request.get('/api/list')).json();
    expect(snapshot.tasks.map(item => item.text).sort()).toEqual(expected);
  } finally {
    await other.context.close();
  }
});

test('a remote deletion during dragging does not crash or recreate the deleted item', async ({ page, browser }) => {
  await add(page, 'Delete while dragging');
  await add(page, 'Keep this task');
  const other = await otherDevice(browser);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const id = await task(page, 'Delete while dragging').getAttribute('data-task-id');
    await page.bringToFront();
    await beginDrag(page, 'Delete while dragging');
    await mutation(other.context.request, { type: 'delete', id });
    await expect(main(other.page).locator('.task-text')).toHaveText(['Keep this task']);
    await page.mouse.up();
    await expect(page.locator('.drag-overlay')).toHaveCount(0);
    await expect(page.locator('.drop-placeholder')).toHaveCount(0);
    await expect(main(page).locator('.task-text')).toHaveText(['Keep this task']);
    await saved(page);
    const snapshot = await (await other.context.request.get('/api/list')).json();
    expect(snapshot.tasks.map(item => item.text)).toEqual(['Keep this task']);
    expect(errors).toEqual([]);
  } finally {
    await other.context.close();
  }
});

test('unsent changes survive a reload and sync after the connection recovers', async ({ page, context, browser }) => {
  const rejectWrites = async route => {
    if (route.request().method() === 'POST') await route.abort('failed');
    else await route.continue();
  };
  await context.route('**/api/list', rejectWrites);
  await page.getByRole('textbox', { name: 'New task' }).fill('Save after reconnecting');
  await page.getByRole('textbox', { name: 'New task' }).press('Enter');
  await expect(task(page, 'Save after reconnecting')).toBeVisible();
  await expect(page.locator('#save-status')).toContainText(/Offline|pending|retry/i);
  await page.reload();
  await expect(task(page, 'Save after reconnecting')).toBeVisible();
  await context.unroute('**/api/list', rejectWrites);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page);

  const other = await otherDevice(browser);
  try {
    await expect(main(other.page).locator('.task-text')).toHaveText(['Save after reconnecting']);
  } finally {
    await other.context.close();
  }
});

test('queued completions keep their timestamp through reload and reconnect', async ({ page, context, request }) => {
  await add(page, 'Complete while disconnected');
  const rejectWrites = async route => {
    if (route.request().method() === 'POST') await route.abort('failed');
    else await route.continue();
  };
  await context.route('**/api/list', rejectWrites);
  await page.getByRole('checkbox', { name: 'Complete Complete while disconnected', exact: true }).click();
  await expect(done(page).locator('.task-text')).toHaveText(['Complete while disconnected']);
  const queued = () => page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('to-do.pending.v1.'))
    .flatMap(key => JSON.parse(localStorage.getItem(key)))
    .find(entry => entry.action.type === 'complete')?.action.completedAt);
  const completedAt = await queued();
  expect(Number.isNaN(Date.parse(completedAt))).toBe(false);
  await page.reload();
  await expect(done(page).locator('.task-text')).toHaveText(['Complete while disconnected']);
  expect(await queued()).toBe(completedAt);
  await context.unroute('**/api/list', rejectWrites);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page);
  const task = (await (await request.get('/api/list')).json()).tasks.find(item => item.text === 'Complete while disconnected');
  expect(task).toMatchObject({ completed: true, completedAt });
});

test('keyboard drag controls reorder Today tasks while keeping Now above them', async ({ page, request }) => {
  await add(page, 'First ordinary task');
  await add(page, 'Urgent task');
  await add(page, 'Second ordinary task');
  await setPriority(page, 'Urgent task', 'Now!');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'First ordinary task', 'Second ordinary task']);

  const ordinaryRow = task(page, 'First ordinary task');
  await ordinaryRow.focus();
  await ordinaryRow.press('ArrowDown');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'Second ordinary task', 'First ordinary task']);
  await saved(page);
  await expect(ordinaryRow).toBeFocused();

  const nowRow = task(page, 'Urgent task');
  await nowRow.focus();
  await nowRow.press('ArrowDown');
  await nowRow.press('End');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'Second ordinary task', 'First ordinary task']);

  await ordinaryRow.focus();
  await ordinaryRow.press('Home');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'First ordinary task', 'Second ordinary task']);
  await saved(page);
  await expect(ordinaryRow).toBeFocused();

  const urgentId = await nowRow.getAttribute('data-task-id');
  await mutation(request, { type: 'complete', id: urgentId, completed: true });
  await expect(nowRow.locator('.check-button')).toHaveAttribute('aria-checked', 'true');
  await expect(ordinaryRow).toBeFocused();

  const checkbox = ordinaryRow.locator('.check-button');
  await checkbox.focus();
  await checkbox.press('ArrowDown');
  await checkbox.press('End');
  await checkbox.press('ArrowRight');
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toHaveAttribute('aria-checked', 'false');
  await expect(main(page).locator('.task-text')).toHaveText(['First ordinary task', 'Second ordinary task']);
  await expect(done(page).locator('.task-text')).toHaveText(['Urgent task']);
  await expect(later(page).locator('.task-text')).toHaveCount(0);
});

test('long tasks and the priority menu fit a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const text = 'A long reminder that should wrap neatly without pushing the page beyond the screen';
  await add(page, text);
  await page.getByRole('button', { name: `Set priority for ${text}`, exact: true }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const menuBounds = await menu.boundingBox();
  expect(menuBounds.x).toBeGreaterThanOrEqual(0);
  expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(375);
  const widths = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.content).toBeLessThanOrEqual(widths.viewport);
});
