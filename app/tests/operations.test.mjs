import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOperation, validateOperation, MAX_TASKS, MAX_TASK_TEXT_LENGTH } from '../dist/operations.js';

const task = (id, priority = 'today', completed = false) => ({ id, text: id, priority, completed });
const ids = tasks => tasks.map(item => item.id);
const fixture = () => [task('now-1', 'now'), task('today-1'), task('today-2'), task('later-1', 'later')];
const add = id => ({ type: 'add', task: task(id) });

test('new task actions are sanitized and always start in Today', () => {
  assert.deepEqual(validateOperation({ type: 'add', task: { ...task('new', 'now', true), text: '  Read  ' }, ignored: true }), {
    type: 'add', task: { id: 'new', text: 'Read', priority: 'today', completed: false },
  });
  assert.deepEqual(ids(applyOperation(fixture(), add('new'))), ['now-1', 'today-1', 'today-2', 'new', 'later-1']);
});

test('independent devices compose actions against the latest list without losing tasks', () => {
  let tasks = [];
  tasks = applyOperation(tasks, add('phone'));
  tasks = applyOperation(tasks, add('laptop'));
  tasks = applyOperation(tasks, { type: 'priority', id: 'phone', priority: 'now' });
  const completedAt = '2026-01-02T12:00:00.000Z';
  tasks = applyOperation(tasks, { type: 'complete', id: 'laptop', completed: true, completedAt });
  assert.deepEqual(tasks, [task('phone', 'now'), { ...task('laptop', 'today', true), completedAt }]);
});

test('retrying an add or explicit completion is idempotent', () => {
  const once = applyOperation([], add('a'));
  assert.equal(applyOperation(once, add('a')), once);
  const completed = applyOperation(once, { type: 'complete', id: 'a', completed: true });
  assert.deepEqual(applyOperation(completed, { type: 'complete', id: 'a', completed: true }), completed);
  assert.equal(applyOperation(completed, { type: 'complete', id: 'a', completed: true, completedAt: '2020-01-01T00:00:00.000Z' }), completed);
});

test('completion actions retain one timestamp in the offline queue and reopening clears history', () => {
  const queued = validateOperation({ type: 'complete', id: 'later-1', completed: true });
  assert.ok(Number.isFinite(Date.parse(queued.completedAt)));
  assert.deepEqual(validateOperation(queued), queued);
  const completed = applyOperation(fixture(), queued);
  assert.equal(completed.at(-1).priority, 'later');
  const archived = completed.map(task => task.id === 'later-1' ? { ...task, archivedAt: '2026-12-01T11:00:00.000Z' } : task);
  assert.deepEqual(applyOperation(archived, { type: 'complete', id: 'later-1', completed: false }), fixture());
  assert.throws(() => validateOperation({ type: 'complete', id: 'a', completed: true, completedAt: 'invalid' }), /timestamp/);
  const future = applyOperation([task('a')], { type: 'complete', id: 'a', completed: true, completedAt: '2099-01-01T00:00:00.000Z' });
  assert.ok(Date.parse(future[0].completedAt) <= Date.now());
});

test('completed tasks do not affect active move anchors or move indexes', () => {
  const completed = { ...task('done', 'today', true), completedAt: '2026-01-01T00:00:00.000Z' };
  const tasks = [task('a'), completed, task('b'), task('later', 'later')];
  const moved = applyOperation(tasks, { type: 'move', id: 'later', section: 'main', beforeId: 'b', afterId: 'a' });
  assert.deepEqual(moved.filter(task => !task.completed).map(task => task.id), ['a', 'later', 'b']);
  assert.equal(moved.find(task => task.id === completed.id), completed);
  assert.equal(applyOperation(tasks, { type: 'move', id: completed.id, section: 'later' }), tasks);
});

test('text edits normalize input and preserve task details, identity, and order', () => {
  const attachments = Object.freeze([Object.freeze({ id: 'file-1', name: 'brief.txt', size: 12, type: 'text/plain', uploadedAt: '2026-11-11T12:00:00.000Z' })]);
  const original = Object.freeze({ ...task('today-1', 'now', true), note: 'Keep this note.', attachments });
  const tasks = Object.freeze([Object.freeze(task('first', 'now')), original, Object.freeze(task('last', 'later'))]);
  const action = { type: 'text', id: original.id, text: '  Revised task title  ', ignored: true };
  assert.deepEqual(validateOperation(action), { type: 'text', id: original.id, text: 'Revised task title' });
  const edited = applyOperation(tasks, action);
  assert.deepEqual(edited[1], { ...original, text: 'Revised task title' });
  assert.deepEqual(ids(edited), ids(tasks));
  assert.equal(edited[0], tasks[0]);
  assert.equal(edited[2], tasks[2]);
  assert.equal(edited[1].attachments, attachments);
  assert.equal(original.text, 'today-1');
  assert.equal(applyOperation(edited, action), edited);
});

test('text edits accept the task limit and reject invalid or blank titles', () => {
  const longest = 'x'.repeat(MAX_TASK_TEXT_LENGTH);
  assert.equal(validateOperation({ type: 'text', id: 'task-1', text: ` ${longest} ` }).text, longest);
  for (const text of [undefined, null, 4, {}, [], '', ' \n\t ', `${longest}x`]) {
    assert.throws(() => validateOperation({ type: 'text', id: 'task-1', text }), TypeError);
  }
  assert.throws(() => validateOperation({ type: 'text', id: 'bad id', text: 'Valid title' }), TypeError);
});

test('stale actions never restore a task deleted by another device', () => {
  const deleted = applyOperation(fixture(), { type: 'delete', id: 'today-1' });
  for (const action of [
    { type: 'complete', id: 'today-1', completed: true },
    { type: 'text', id: 'today-1', text: 'A late title edit' },
    { type: 'priority', id: 'today-1', priority: 'now' },
    { type: 'move', id: 'today-1', section: 'later' },
    { type: 'delete', id: 'today-1' },
  ]) assert.deepEqual(applyOperation(deleted, action), deleted);
});

test('move anchors retain their meaning when another device inserts a task', () => {
  const tasks = [task('a'), task('inserted'), task('b'), task('c')];
  const moved = applyOperation(tasks, { type: 'move', id: 'c', section: 'main', beforeId: 'b', afterId: 'a' });
  assert.deepEqual(ids(moved), ['a', 'inserted', 'c', 'b']);
  assert.deepEqual(applyOperation(moved, { type: 'move', id: 'c', section: 'main', beforeId: 'b', afterId: 'a' }), moved);
});

test('deleted move anchors fall back to the surviving neighbor, then the end', () => {
  const tasks = [task('a'), task('b'), task('c')];
  assert.deepEqual(ids(applyOperation(tasks, { type: 'move', id: 'c', section: 'main', beforeId: 'removed', afterId: 'a' })), ['a', 'c', 'b']);
  assert.deepEqual(ids(applyOperation(tasks, { type: 'move', id: 'a', section: 'main', beforeId: 'removed', afterId: 'also-removed' })), ['b', 'c', 'a']);
});

test('anchored moves keep Now pinned and update priority across sections', () => {
  assert.deepEqual(ids(applyOperation(fixture(), { type: 'move', id: 'today-2', section: 'main', beforeId: 'now-1' })), ['now-1', 'today-2', 'today-1', 'later-1']);
  assert.deepEqual(ids(applyOperation(fixture(), { type: 'move', id: 'now-1', section: 'main' })), ['now-1', 'today-1', 'today-2', 'later-1']);
  const moved = applyOperation(fixture(), { type: 'move', id: 'today-2', section: 'later', beforeId: 'later-1' });
  assert.deepEqual(ids(moved), ['now-1', 'today-1', 'today-2', 'later-1']);
  assert.equal(moved[2].priority, 'later');
});

test('legacy import repairs valid tasks and never replaces an existing list', () => {
  const action = {
    type: 'import', tasks: [task('later', 'later'), task('now', 'now', true), task('now'),
      task('bad id'), { id: 'empty', text: ' ' }, { id: 'long', text: 'x'.repeat(501) }, null],
  };
  assert.deepEqual(applyOperation([], action), [task('now', 'now', true), task('later', 'later')]);
  const existing = fixture();
  assert.equal(applyOperation(existing, action), existing);
});

test('malformed action fields are rejected before changing the list', () => {
  for (const action of [null, [], {}, { type: 'unknown' }, add('bad id'), add('x'.repeat(129)),
    { type: 'add', task: { id: 'valid', text: ' ' } },
    { type: 'priority', id: 'a', priority: 'invalid' },
    { type: 'complete', id: 'a', completed: 'true' },
    { type: 'move', id: 'a', section: 'invalid' },
    { type: 'move', id: 'a', section: 'main', beforeId: 'bad id' },
    { type: 'import', tasks: {} },
  ]) assert.throws(() => applyOperation(fixture(), action), TypeError);
});

test('list size limits reject additions while allowing deletes and updates', () => {
  const tasks = Array.from({ length: MAX_TASKS }, (_, index) => task(`task-${index}`));
  assert.throws(() => applyOperation(tasks, add('overflow')), /limit/);
  assert.throws(() => validateOperation({ type: 'import', tasks: [...tasks, task('overflow')] }), /Too many/);
  assert.equal(applyOperation(tasks, { type: 'delete', id: 'task-0' }).length, MAX_TASKS - 1);
  assert.equal(applyOperation(tasks, { type: 'complete', id: 'task-0', completed: true })[0].completed, true);
  const history = tasks.map(task => ({ ...task, completed: true, completedAt: '2026-01-01T00:00:00.000Z', archivedAt: '2026-01-02T11:00:00.000Z' }));
  assert.equal(applyOperation(history, add('new')).length, MAX_TASKS + 1);
});

test('operations leave existing arrays and objects unchanged', () => {
  const tasks = Object.freeze(fixture().map(Object.freeze));
  for (const action of [add('new'), { type: 'priority', id: 'today-1', priority: 'later' },
    { type: 'complete', id: 'today-1', completed: true }, { type: 'delete', id: 'now-1' },
    { type: 'move', id: 'later-1', section: 'main', beforeId: 'today-1' }]) {
    assert.doesNotThrow(() => applyOperation(tasks, action));
  }
  assert.deepEqual(tasks, fixture());
});
