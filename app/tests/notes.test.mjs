import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_NOTE_LENGTH, normalizeNote } from '../dist/notes.js';
import { normalizeTasks } from '../dist/state.js';
import { applyOperation, validateOperation } from '../dist/operations.js';

const file = { id: 'file-1', name: 'brief.txt', size: 10, type: 'text/plain', uploadedAt: '2026-11-11T12:00:00.000Z' };
const task = (id = 'task-1') => ({ id, text: id, priority: 'today', completed: false });
const update = note => ({ type: 'note', id: 'task-1', note });

test('note normalization preserves multiline plain text and indentation', () => {
  const original = '  First line\r\n\tIndented line\r<script>plain text</script>  ';
  assert.equal(normalizeNote(original), '  First line\n\tIndented line\n<script>plain text</script>  ');
  for (const empty of [null, undefined, 42, {}, '', ' \t\r\n ']) assert.equal(normalizeNote(empty), '');
  assert.equal(normalizeNote('x'.repeat(MAX_NOTE_LENGTH + 1)).length, MAX_NOTE_LENGTH);
});

test('task snapshots keep valid notes without changing tasks that have no note', () => {
  const original = task();
  assert.deepEqual(normalizeTasks([original]), [original]);
  const noted = { ...original, note: 'Remember\r\n  the details', attachments: [file] };
  assert.deepEqual(normalizeTasks([noted])[0], { ...noted, note: 'Remember\n  the details' });
  assert.deepEqual(normalizeTasks([{ ...original, note: '   ' }]), [original]);
});

test('saving, replacing, and clearing a note preserve the rest of its task', () => {
  const initial = Object.freeze([Object.freeze({ ...task(), attachments: Object.freeze([Object.freeze(file)]) }), Object.freeze(task('other'))]);
  const saved = applyOperation(initial, update('Check the figures\nThen send the file.'));
  assert.equal(saved[0].note, 'Check the figures\nThen send the file.');
  assert.deepEqual(saved[0].attachments, [file]);
  assert.equal(saved[1], initial[1]);
  assert.equal(Object.hasOwn(initial[0], 'note'), false);
  const replaced = applyOperation(saved, update('Updated note'));
  assert.equal(replaced[0].note, 'Updated note');
  assert.deepEqual(applyOperation(replaced, update(' \n\t')), initial);
});

test('note updates are idempotent and cannot restore deleted tasks', () => {
  const saved = applyOperation([task()], update('Already saved'));
  assert.equal(applyOperation(saved, update('Already saved')), saved);
  const deleted = applyOperation(saved, { type: 'delete', id: 'task-1' });
  assert.equal(applyOperation(deleted, update('Late update')), deleted);
  assert.equal(applyOperation(deleted, update('')), deleted);
});

test('completion, priority, and ordering changes retain notes and attachments', () => {
  let tasks = [{ ...task(), note: 'Keep this note', attachments: [file] }, task('other')];
  tasks = applyOperation(tasks, { type: 'priority', id: 'task-1', priority: 'now' });
  tasks = applyOperation(tasks, { type: 'complete', id: 'task-1', completed: true });
  tasks = applyOperation(tasks, { type: 'move', id: 'task-1', section: 'later' });
  const current = tasks.find(item => item.id === 'task-1');
  assert.equal(current.note, 'Keep this note');
  assert.deepEqual(current.attachments, [file]);
  assert.equal(current.priority, 'now');
  assert.equal(current.completed, true);
  tasks = applyOperation(tasks, { type: 'complete', id: 'task-1', completed: false });
  tasks = applyOperation(tasks, { type: 'move', id: 'task-1', section: 'later' });
  assert.deepEqual(tasks.find(item => item.id === 'task-1'), {
    ...task(), priority: 'later', note: 'Keep this note', attachments: [file],
  });
});

test('note validation rejects invalid data and accepts exactly the length limit', () => {
  for (const note of [undefined, null, 5, {}, [], 'x'.repeat(MAX_NOTE_LENGTH + 1)]) {
    assert.throws(() => validateOperation(update(note)), TypeError);
  }
  assert.throws(() => validateOperation({ ...update('Text'), id: 'invalid id' }), TypeError);
  assert.equal(validateOperation(update('x'.repeat(MAX_NOTE_LENGTH))).note.length, MAX_NOTE_LENGTH);
  assert.equal(validateOperation(update('a\r\nb')).note, 'a\nb');
});

test('legacy imports preserve plain notes and new-task actions retain their core schema', () => {
  const imported = applyOperation([], { type: 'import', tasks: [{ ...task(), note: '  Legacy\r\ntext', attachments: [file] }] });
  assert.deepEqual(imported, [{ ...task(), note: '  Legacy\ntext' }]);
  const added = applyOperation([], { type: 'add', task: { ...task(), note: 'Ignored note', attachments: [file] } });
  assert.deepEqual(added, [task()]);
});
