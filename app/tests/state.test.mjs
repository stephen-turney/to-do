import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY, createTask, normalizeTasks, addTask, updatePriority, toggleTask, deleteTask, moveTask,
} from '../dist/state.js';

const task = (id, priority = 'today', completed = false) => ({ id, text: id, priority, completed });
const ids = tasks => tasks.map(item => item.id);
const fixture = () => [task('n1', 'now'), task('n2', 'now'), task('t1'), task('t2'), task('l1', 'later'), task('l2', 'later')];

test('new tasks are trimmed, unique, and default to today', () => {
  const first = createTask('  Make something  ');
  const second = createTask('Make something');
  assert.equal(first.text, 'Make something');
  assert.equal(first.priority, 'today');
  assert.equal(first.completed, false);
  assert.notEqual(first.id, second.id);
  assert.equal(createTask('   '), null);
  assert.equal(createTask(null), null);
  assert.equal(STORAGE_KEY, 'to-do.tasks.v1');
});

test('normalization safely repairs stored data with stable priority ordering', () => {
  const input = [task('l', 'later'), null, { id: 'x', text: '  repaired  ', priority: 'bad', completed: 1 },
    task('n', 'now', true), task('t'), task('t', 'later'), { id: '', text: 'invalid' }, { id: 'blank', text: ' ' }];
  const output = normalizeTasks(input);
  assert.deepEqual(ids(output), ['n', 'x', 't', 'l']);
  assert.deepEqual(output[1], { id: 'x', text: 'repaired', priority: 'today', completed: false });
  assert.equal(output[0].completed, true);
  assert.deepEqual(normalizeTasks({}), []);
  assert.equal(input[2].text, '  repaired  ');
});

test('new tasks join the main list before Later', () => {
  const input = fixture();
  const output = addTask(input, 'New task');
  assert.equal(output[4].text, 'New task');
  assert.deepEqual(ids(output).filter(id => id !== output[4].id), ids(input));
  assert.equal(addTask(input, '  '), input);
});

test('priority changes relocate tasks and preserve other data', () => {
  const input = fixture();
  assert.deepEqual(ids(updatePriority(input, 't2', 'now')), ['t2', 'n1', 'n2', 't1', 'l1', 'l2']);
  assert.deepEqual(ids(updatePriority(input, 'l1', 'today')), ['n1', 'n2', 't1', 't2', 'l1', 'l2']);
  assert.deepEqual(ids(updatePriority(input, 'n1', 'today')), ['n2', 't1', 't2', 'n1', 'l1', 'l2']);
  assert.deepEqual(ids(updatePriority(input, 'n1', 'later')), ['n2', 't1', 't2', 'l1', 'l2', 'n1']);
  assert.equal(updatePriority(input, 'missing', 'now'), input);
  assert.equal(updatePriority(input, 't1', 'invalid'), input);
  assert.equal(input[3].priority, 'today');
});

test('reordering respects the Now boundary in the main list', () => {
  const input = fixture();
  assert.deepEqual(ids(moveTask(input, 't2', 'main', 0)), ['n1', 'n2', 't2', 't1', 'l1', 'l2']);
  assert.deepEqual(ids(moveTask(input, 'n1', 'main', 99)), ['n2', 'n1', 't1', 't2', 'l1', 'l2']);
  assert.deepEqual(ids(moveTask(input, 't1', 'main', 3)), ['n1', 'n2', 't2', 't1', 'l1', 'l2']);
  assert.deepEqual(ids(moveTask(input, 'l2', 'later', 0)), ['n1', 'n2', 't1', 't2', 'l2', 'l1']);
});

test('dragging between sections changes priority and inserts at the requested position', () => {
  const input = fixture();
  const toLater = moveTask(input, 'n1', 'later', 1);
  assert.deepEqual(ids(toLater), ['n2', 't1', 't2', 'l1', 'n1', 'l2']);
  assert.equal(toLater[4].priority, 'later');
  const toMain = moveTask(input, 'l1', 'main', 0);
  assert.deepEqual(ids(toMain), ['n1', 'n2', 'l1', 't1', 't2', 'l2']);
  assert.equal(toMain[2].priority, 'today');
  assert.equal(moveTask(input, 'missing', 'main', 0), input);
  assert.equal(moveTask(input, 'n1', 'unknown', 0), input);
});

test('completion, deletion, and movement do not mutate stored task objects', () => {
  const input = Object.freeze(fixture().map(Object.freeze));
  const completed = toggleTask(input, 'n1');
  assert.equal(completed[0].completed, true);
  assert.equal(input[0].completed, false);
  assert.deepEqual(ids(deleteTask(input, 't1')), ['n1', 'n2', 't2', 'l1', 'l2']);
  assert.doesNotThrow(() => moveTask(input, 'n1', 'later', 0));
  assert.doesNotThrow(() => updatePriority(input, 'l1', 'now'));
  assert.doesNotThrow(() => addTask(input, 'Next'));
});

test('all moves retain every task exactly once and preserve priority ordering', () => {
  for (const item of fixture()) {
    for (const section of ['main', 'later']) {
      for (const index of [-20, 0, 1, 2, 4, 99, NaN]) {
        const output = moveTask(fixture(), item.id, section, index);
        assert.deepEqual(ids(output).sort(), ids(fixture()).sort());
        const ranks = output.map(entry => ['now', 'today', 'later'].indexOf(entry.priority));
        assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
      }
    }
  }
});
