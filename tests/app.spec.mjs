import { expect, test } from '@playwright/test';

const main = (page) => page.locator('#main-list');
const later = (page) => page.locator('#later-list');
const task = (page, text) => page.locator('li[data-task-id]').filter({
  has: page.locator('.task-text', { hasText: text }),
});

async function add(page, text) {
  await page.getByRole('textbox', { name: 'New task', exact: true }).fill(text);
  await page.getByRole('textbox', { name: 'New task', exact: true }).press('Enter');
  await expect(task(page, text)).toBeVisible();
}

async function setPriority(page, text, priority) {
  await task(page, text).click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menuitemradio', { name: priority, exact: true }).click();
}

async function beginDrag(page, text) {
  const box = await page.getByRole('button', { name: `Drag ${text}`, exact: true }).boundingBox();
  expect(box).not.toBeNull();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 10, point.y + 12, { steps: 4 });
  await expect(page.locator('.drag-overlay')).toBeVisible();
  await expect(page.locator('.drag-overlay')).toContainText(text);
  return point;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'TO DO', exact: true })).toBeVisible();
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

  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(['Send the proposal', 'Buy fresh coffee']);
  await expect(later(page).locator('.task-text')).toHaveText(['Read a new book']);
  const completed = page.getByRole('checkbox', { name: 'Mark Buy fresh coffee incomplete', exact: true });
  await expect(completed).toHaveAttribute('aria-checked', 'true');
  await completed.click();
  await expect(page.getByRole('checkbox', { name: 'Complete Buy fresh coffee', exact: true }))
    .toHaveAttribute('aria-checked', 'false');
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
  await page.reload();
  await expect(main(page).locator('li[data-task-id]')).toHaveCount(0);
});

test('dragging keeps the task visible and reorders the main list on release', async ({ page }) => {
  await add(page, 'First task');
  await add(page, 'Second task');
  await add(page, 'Third task');
  const target = await task(page, 'Third task').boundingBox();
  await beginDrag(page, 'First task');
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 4, { steps: 14 });
  await expect(page.locator('.drop-placeholder')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText(['Second task', 'Third task', 'First task']);
  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(['Second task', 'Third task', 'First task']);
});

test('dragging between sections updates the task priority', async ({ page }) => {
  await add(page, 'Move me between lists');
  await beginDrag(page, 'Move me between lists');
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
  await page.reload();
  await expect(main(page).locator('.task-text')).toHaveText(originalOrder);
});

test('an external tab update cancels dragging without overwriting the new tasks', async ({ page, context }) => {
  await add(page, 'Existing first task');
  await add(page, 'Existing second task');
  const otherPage = await context.newPage();
  await otherPage.goto('/');
  await expect(main(otherPage).locator('.task-text')).toHaveText(['Existing first task', 'Existing second task']);
  await page.bringToFront();
  await beginDrag(page, 'Existing first task');

  const expectedOrder = ['Existing first task', 'Existing second task', 'Added from another tab'];
  await otherPage.evaluate(() => {
    const key = 'to-do.tasks.v1';
    const tasks = JSON.parse(localStorage.getItem(key) || '[]');
    tasks.push({ id: 'external-task', text: 'Added from another tab', priority: 'today', completed: false });
    localStorage.setItem(key, JSON.stringify(tasks));
  });

  // Keep the pointer down until the storage event has cancelled the drag.
  await expect(page.locator('.drag-overlay')).toHaveCount(0);
  await expect(page.locator('.drop-placeholder')).toHaveCount(0);
  await expect(main(page).locator('.task-text')).toHaveText(expectedOrder);
  await page.mouse.up();
  for (const tab of [page, otherPage]) {
    const storedOrder = await tab.evaluate(() => JSON.parse(localStorage.getItem('to-do.tasks.v1')).map(item => item.text));
    expect(storedOrder).toEqual(expectedOrder);
  }

  // Direct localStorage writes do not fire storage events in the writing tab.
  await otherPage.reload();
  await expect(main(otherPage).locator('.task-text')).toHaveText(expectedOrder);
  await expect(main(page).locator('.task-text')).toHaveText(expectedOrder);
});

test('keyboard drag controls reorder Today tasks while keeping Now above them', async ({ page }) => {
  await add(page, 'First ordinary task');
  await add(page, 'Urgent task');
  await add(page, 'Second ordinary task');
  await setPriority(page, 'Urgent task', 'Now!');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'First ordinary task', 'Second ordinary task']);

  const ordinaryHandle = page.getByRole('button', { name: 'Drag First ordinary task', exact: true });
  await ordinaryHandle.focus();
  await ordinaryHandle.press('ArrowDown');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'Second ordinary task', 'First ordinary task']);

  const nowHandle = page.getByRole('button', { name: 'Drag Urgent task', exact: true });
  await nowHandle.focus();
  await nowHandle.press('ArrowDown');
  await nowHandle.press('End');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'Second ordinary task', 'First ordinary task']);

  await ordinaryHandle.focus();
  await ordinaryHandle.press('Home');
  await expect(main(page).locator('.task-text')).toHaveText(['Urgent task', 'First ordinary task', 'Second ordinary task']);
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
