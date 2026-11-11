import test from 'node:test';
import assert from 'node:assert/strict';
import { previousRollover, nextRollover, rolloverCompletedTasks } from '../dist/completion.js';
import { normalizeTasks, sectionForTask, toggleTask } from '../dist/state.js';

const task = (id, extra = {}) => ({ id, text: id, priority: 'today', completed: false, ...extra });
const iso = value => new Date(value).toISOString();

test('the day changes at exactly 5 a.m. in Chicago', () => {
  assert.equal(iso(previousRollover(Date.parse('2026-11-11T10:59:59.999Z'))), '2026-11-10T11:00:00.000Z');
  assert.equal(iso(previousRollover(Date.parse('2026-11-11T11:00:00.000Z'))), '2026-11-11T11:00:00.000Z');
  assert.equal(iso(nextRollover(Date.parse('2026-11-11T10:59:59.999Z'))), '2026-11-11T11:00:00.000Z');
  assert.equal(iso(nextRollover(Date.parse('2026-11-11T11:00:00.000Z'))), '2026-11-12T11:00:00.000Z');
});

test('rollovers follow Chicago wall time through spring and fall DST and year boundaries', () => {
  for (const [now, previous, next] of [
    ['2026-03-07T12:00:00.000Z', '2026-03-07T11:00:00.000Z', '2026-03-08T10:00:00.000Z'],
    ['2026-03-08T09:59:59.999Z', '2026-03-07T11:00:00.000Z', '2026-03-08T10:00:00.000Z'],
    ['2026-10-31T12:00:00.000Z', '2026-10-31T10:00:00.000Z', '2026-11-01T11:00:00.000Z'],
    ['2026-11-01T10:59:59.999Z', '2026-10-31T10:00:00.000Z', '2026-11-01T11:00:00.000Z'],
    ['2027-01-01T04:00:00.000Z', '2026-12-31T11:00:00.000Z', '2027-01-01T11:00:00.000Z'],
  ]) {
    assert.equal(iso(previousRollover(Date.parse(now))), previous);
    assert.equal(iso(nextRollover(Date.parse(now))), next);
  }
});

test('rollover archives only completions before the current cutoff and preserves all task details', () => {
  const cutoff = Date.parse('2026-11-11T11:00:00.000Z');
  const old = task('old', { completed: true, completedAt: '2026-11-11T10:59:59.999Z', note: 'Keep this', attachments: [{ id: 'file' }] });
  const current = task('current', { completed: true, completedAt: '2026-11-11T11:00:00.000Z' });
  const active = task('active');
  const history = task('history', { completed: true, completedAt: '2026-10-01T12:00:00.000Z', archivedAt: '2026-10-02T10:00:00.000Z' });
  const before = [old, current, active, history];
  assert.equal(rolloverCompletedTasks(before, cutoff - 1), before);
  const after = rolloverCompletedTasks(before, cutoff);
  assert.deepEqual(after[0], { ...old, archivedAt: iso(cutoff) });
  assert.equal(after[0].attachments, old.attachments);
  assert.equal(after[1], current);
  assert.equal(after[2], active);
  assert.equal(after[3], history);
  assert.equal(rolloverCompletedTasks(after, cutoff + 1), after);
  assert.deepEqual(after.map(sectionForTask), ['history', 'done', 'main', 'history']);
});

test('legacy completions get a full Done day without changing active tasks', () => {
  const now = Date.parse('2026-11-11T12:00:00.000Z');
  const active = task('active', { priority: 'later' });
  const legacy = task('legacy', { completed: true });
  const adopted = rolloverCompletedTasks([active, legacy], now);
  assert.equal(adopted[0], active);
  assert.deepEqual(adopted[1], { ...legacy, completedAt: iso(now) });
  assert.equal(sectionForTask(adopted[0]), 'later');
  assert.equal(sectionForTask(adopted[1]), 'done');
  const archived = rolloverCompletedTasks(adopted, Date.parse('2026-11-12T11:00:00.000Z'));
  assert.equal(sectionForTask(archived[1]), 'history');
});

test('normalization retains canonical completion metadata and reopening removes it', () => {
  const completed = task('complete', { completed: true, completedAt: '2026-11-11T04:00:00-06:00', archivedAt: '2026-11-11T11:00:00Z' });
  const normalized = normalizeTasks([completed])[0];
  assert.equal(normalized.completedAt, '2026-11-11T10:00:00.000Z');
  assert.equal(normalized.archivedAt, '2026-11-11T11:00:00.000Z');
  assert.deepEqual(normalizeTasks([task('active', { completedAt: completed.completedAt, archivedAt: completed.archivedAt })]), [task('active')]);
  assert.deepEqual(normalizeTasks([task('invalid', { completed: true, completedAt: 'invalid', archivedAt: 'invalid' })]), [task('invalid', { completed: true })]);
  assert.deepEqual(toggleTask([normalized], normalized.id), [task(normalized.id)]);
});
