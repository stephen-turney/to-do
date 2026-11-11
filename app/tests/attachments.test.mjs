import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, normalizeAttachments } from '../dist/attachments.js';
import { normalizeTasks } from '../dist/state.js';
import { applyOperation, validateOperation } from '../dist/operations.js';

const file = (id = 'file-1', overrides = {}) => ({ id, name: 'Project notes.pdf', size: 123, type: 'application/pdf', uploadedAt: '2026-11-11T12:00:00.000Z', ...overrides });
const task = () => ({ id: 'task-1', text: 'Review notes', priority: 'today', completed: false, attachments: [file()] });

test('attachment normalization preserves safe metadata without private fields', () => {
  assert.deepEqual(normalizeAttachments([{ ...file(), key: 'private-r2-key' }]), [file()]);
  assert.deepEqual(normalizeAttachments([file(), file(), null, file('empty', { name: '' }),
    file('path', { name: '../notes.pdf' }), file('control', { name: 'bad\r\nname' }),
    file('oversized', { size: MAX_ATTACHMENT_BYTES + 1 }), file('negative', { size: -1 }),
    file('type', { type: 'text/html\r\nX-Header: yes' }), file('date', { uploadedAt: 'invalid' })]), [file()]);
  assert.deepEqual(normalizeAttachments(null), []);
  assert.equal(normalizeAttachments([file('zero', { size: 0 })])[0].size, 0);
});

test('attachment limits retain existing valid metadata and cap the per-task count', () => {
  const files = Array.from({ length: MAX_ATTACHMENTS_PER_TASK + 2 }, (_, index) => file(`f-${index}`));
  assert.equal(normalizeAttachments(files).length, MAX_ATTACHMENTS_PER_TASK);
  assert.equal(normalizeAttachments([file('max', { size: MAX_ATTACHMENT_BYTES })])[0].size, MAX_ATTACHMENT_BYTES);
});

test('normalization and ordinary task edits preserve attachment metadata', () => {
  const input = [task()];
  assert.deepEqual(normalizeTasks(input), input);
  for (const action of [
    { type: 'priority', id: 'task-1', priority: 'now' },
    { type: 'complete', id: 'task-1', completed: true },
    { type: 'move', id: 'task-1', section: 'later' },
  ]) assert.deepEqual(applyOperation(input, action)[0].attachments, [file()]);
  assert.deepEqual(input, [task()]);
  assert.equal(Object.hasOwn(normalizeTasks([{ ...task(), attachments: [] }])[0], 'attachments'), false);
});

test('client add and legacy import cannot forge attachment records', () => {
  for (const action of [{ type: 'add', task: task() }, { type: 'import', tasks: [task()] }]) {
    const validated = validateOperation(action);
    const output = applyOperation([], validated);
    assert.equal(Object.hasOwn(output[0], 'attachments'), false);
  }
});
