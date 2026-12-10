import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSubitems, MAX_SUBITEMS_PER_TASK } from '../dist/subitems.js';
import { normalizeTasks } from '../dist/state.js';
import { applyOperation, validateOperation, MAX_TASK_TEXT_LENGTH } from '../dist/operations.js';
import { rolloverCompletedTasks } from '../dist/completion.js';

const task = (id = 'parent') => ({ id, text: id, priority: 'today', completed: false });
const subitem = (id = 'child', completed = false) => ({ id, text: id, completed });
const add = (id = 'child', parentId = 'parent') => ({ type: 'subitem-add', id: parentId, subitem: { id, text: id } });
const move = (subitemId, beforeId, afterId) => ({ type: 'subitem-move', id: 'parent', subitemId, beforeId, afterId });

test('sub-item normalization rejects malformed content and strips unrelated fields', () => {
  assert.deepEqual(normalizeSubitems([
    null, {}, { id: 'bad id', text: 'bad' }, { id: 'x'.repeat(129), text: 'bad' },
    { id: 'blank', text: ' \n ' }, { id: 'long', text: 'x'.repeat(MAX_TASK_TEXT_LENGTH + 1) },
    { id: 'one', text: ' First step ', completed: true, priority: 'now', subitems: [subitem()] },
    { id: 'one', text: 'Duplicate' }, { id: 'two', text: 'Second step', completed: 'true' },
  ]), [
    { id: 'one', text: 'First step', completed: true },
    { id: 'two', text: 'Second step', completed: false },
  ]);
  assert.deepEqual(normalizeSubitems({}), []);
  assert.equal(normalizeSubitems(Array.from({ length: MAX_SUBITEMS_PER_TASK + 1 }, (_, index) => subitem(`s-${index}`))).length,
    MAX_SUBITEMS_PER_TASK);
});

test('task snapshots and legacy imports retain valid sub-items while omitting empty arrays', () => {
  const parent = { ...task(), subitems: [{ ...subitem('one', true), ignored: 'discard' }, subitem('two')] };
  const normalized = { ...task(), subitems: [subitem('one', true), subitem('two')] };
  assert.deepEqual(normalizeTasks([parent]), [normalized]);
  assert.deepEqual(normalizeTasks([{ ...task(), subitems: [{ id: 'bad id', text: 'invalid' }] }]), [task()]);
  assert.deepEqual(applyOperation([], { type: 'import', tasks: [parent] }), [normalized]);
});

test('new sub-item actions validate and sanitize the payload', () => {
  assert.deepEqual(validateOperation({ ...add(), ignored: true,
    subitem: { id: 'child', text: '  A new step  ', completed: true, subitems: [subitem()] } }), {
    type: 'subitem-add', id: 'parent', subitem: { id: 'child', text: 'A new step', completed: false },
  });
  for (const action of [
    { ...add(), id: 'bad id' }, { ...add(), subitem: null }, { ...add(), subitem: [] },
    { ...add(), subitem: { id: 'bad id', text: 'valid' } },
    { ...add(), subitem: { id: 'child', text: ' ' } },
    { ...add(), subitem: { id: 'child', text: 'x'.repeat(MAX_TASK_TEXT_LENGTH + 1) } },
    { type: 'subitem-text', id: 'parent', subitemId: 'child', text: '' },
    { type: 'subitem-text', id: 'parent', subitemId: 'bad id', text: 'valid' },
    { type: 'subitem-complete', id: 'parent', subitemId: 'child', completed: 'true' },
    { type: 'subitem-delete', id: 'parent', subitemId: null },
    move(null, 'sibling'), move('child', 'bad id'), move('child', null, 10),
  ]) assert.throws(() => validateOperation(action), TypeError);
  assert.equal(validateOperation({ type: 'subitem-text', id: 'parent', subitemId: 'child',
    text: ` ${'x'.repeat(MAX_TASK_TEXT_LENGTH)} ` }).text.length, MAX_TASK_TEXT_LENGTH);
});

test('independent device edits compose per sub-item and retries are idempotent', () => {
  let tasks = applyOperation([task()], add('phone'));
  tasks = applyOperation(tasks, add('laptop'));
  tasks = applyOperation(tasks, { type: 'subitem-complete', id: 'parent', subitemId: 'phone', completed: true });
  const textAction = { type: 'subitem-text', id: 'parent', subitemId: 'laptop', text: '  Revised on laptop  ' };
  tasks = applyOperation(tasks, textAction);
  assert.deepEqual(tasks[0].subitems, [subitem('phone', true), { ...subitem('laptop'), text: 'Revised on laptop' }]);
  assert.equal(applyOperation(tasks, add('phone')), tasks);
  assert.equal(applyOperation(tasks, textAction), tasks);
  assert.equal(applyOperation(tasks, { type: 'subitem-complete', id: 'parent', subitemId: 'phone', completed: true }), tasks);
  tasks = applyOperation(tasks, { type: 'subitem-delete', id: 'parent', subitemId: 'phone' });
  assert.deepEqual(tasks[0].subitems, [{ ...subitem('laptop'), text: 'Revised on laptop' }]);
  assert.equal(applyOperation(tasks, { type: 'subitem-delete', id: 'parent', subitemId: 'phone' }), tasks);
  tasks = applyOperation(tasks, { type: 'subitem-delete', id: 'parent', subitemId: 'laptop' });
  assert.deepEqual(tasks, [task()]);
});

test('sub-item moves use sibling anchors across concurrent edits and retries', () => {
  const a = subitem('a');
  const b = subitem('b');
  const c = { ...subitem('c', true), text: 'Edited on another device' };
  const inserted = subitem('inserted');
  const other = { ...task('other'), subitems: [subitem('c')] };
  const tasks = [{ ...task(), subitems: [a, inserted, b, c] }, other];
  const action = move('c', 'b', 'a');
  const moved = applyOperation(tasks, action);
  assert.deepEqual(moved[0].subitems, [a, inserted, c, b]);
  assert.equal(moved[1], other);
  assert.equal(applyOperation(moved, action), moved);
  const deletedAnchor = applyOperation(tasks, { type: 'subitem-delete', id: 'parent', subitemId: 'b' });
  assert.deepEqual(applyOperation(deletedAnchor, action)[0].subitems, [a, c, inserted]);
  assert.deepEqual(applyOperation(tasks, move('a', 'removed', 'also-removed'))[0].subitems, [inserted, b, c, a]);
});

test('stale sub-item edits and missing parents never restore deleted data', () => {
  const tasks = [task()];
  for (const action of [
    { type: 'subitem-text', id: 'parent', subitemId: 'child', text: 'Late edit' },
    { type: 'subitem-complete', id: 'parent', subitemId: 'child', completed: true },
    { type: 'subitem-delete', id: 'parent', subitemId: 'child' },
    move('child', 'sibling'),
    add('child', 'deleted-parent'),
  ]) assert.equal(applyOperation(tasks, action), tasks);
  const withChild = applyOperation(tasks, add());
  const deleted = applyOperation(withChild, { type: 'delete', id: 'parent' });
  assert.deepEqual(applyOperation(deleted, add()), []);
  assert.equal(applyOperation(deleted, move('child', 'sibling')), deleted);
});

test('sub-item checkboxes and parent completion remain independent through priority, movement, and history', () => {
  const subitems = [subitem('done', true), subitem('open')];
  let tasks = [{ ...task(), subitems }, task('other')];
  tasks = applyOperation(tasks, { type: 'subitem-complete', id: 'parent', subitemId: 'open', completed: true });
  assert.equal(tasks[0].completed, false);
  tasks = applyOperation(tasks, { type: 'subitem-complete', id: 'parent', subitemId: 'open', completed: false });
  tasks = applyOperation(tasks, { type: 'priority', id: 'parent', priority: 'now' });
  tasks = applyOperation(tasks, { type: 'move', id: 'parent', section: 'later' });
  tasks = applyOperation(tasks, { type: 'complete', id: 'parent', completed: true, completedAt: '2026-01-01T12:00:00.000Z' });
  const completedParent = tasks.find(item => item.id === 'parent');
  assert.deepEqual(completedParent.subitems, subitems);
  const rolled = rolloverCompletedTasks(tasks, new Date('2026-01-02T12:00:00.000Z'));
  const historyParent = rolled.find(item => item.id === 'parent');
  assert.ok(historyParent.archivedAt);
  assert.deepEqual(historyParent.subitems, subitems);
  const reopened = applyOperation(rolled, { type: 'complete', id: 'parent', completed: false }).find(item => item.id === 'parent');
  assert.equal(reopened.completed, false);
  assert.equal(reopened.priority, 'later');
  assert.deepEqual(reopened.subitems, subitems);
});

test('sub-item limits allow retries, edits, and removal at capacity', () => {
  const tasks = [{ ...task(), subitems: Array.from({ length: MAX_SUBITEMS_PER_TASK }, (_, index) => subitem(`s-${index}`)) }];
  assert.throws(() => applyOperation(tasks, add('overflow')), /up to 100 sub-items/);
  assert.equal(applyOperation(tasks, add('s-0')), tasks);
  assert.equal(applyOperation(tasks, { type: 'subitem-text', id: 'parent', subitemId: 's-0', text: 'Revised' })[0].subitems[0].text, 'Revised');
  const removed = applyOperation(tasks, { type: 'subitem-delete', id: 'parent', subitemId: 's-0' });
  assert.equal(applyOperation(removed, add('new'))[0].subitems.length, MAX_SUBITEMS_PER_TASK);
});

test('sub-item actions preserve unrelated tasks and fields without mutating frozen inputs', () => {
  const sibling = Object.freeze(subitem('sibling'));
  const parent = Object.freeze({ ...task(), note: 'Keep note',
    attachments: Object.freeze([]), subitems: Object.freeze([Object.freeze(subitem()), sibling]) });
  const other = Object.freeze(task('other'));
  const tasks = Object.freeze([parent, other]);
  for (const action of [add('new'),
    move('child', null, 'sibling'),
    { type: 'subitem-text', id: 'parent', subitemId: 'child', text: 'Changed' },
    { type: 'subitem-complete', id: 'parent', subitemId: 'child', completed: true },
    { type: 'subitem-delete', id: 'parent', subitemId: 'child' },
  ]) {
    const result = applyOperation(tasks, action);
    assert.notEqual(result[0], parent);
    assert.equal(result[1], other);
    assert.equal(result[0].note, parent.note);
    assert.equal(result[0].attachments, parent.attachments);
    assert.equal(result[0].subitems.find(item => item.id === 'sibling'), sibling);
  }
  assert.deepEqual(parent.subitems, [subitem(), subitem('sibling')]);
});
