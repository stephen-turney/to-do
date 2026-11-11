export const ROLLOVER_TIME_ZONE = 'America/Chicago';

const localTime = new Intl.DateTimeFormat('en-US', {
  timeZone: ROLLOVER_TIME_ZONE,
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
});

function parts(timestamp) {
  return Object.fromEntries(localTime.formatToParts(timestamp)
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
}

function atFive(date, dayOffset) {
  const day = new Date(Date.UTC(date.year, date.month - 1, date.day + dayOffset));
  const wallTime = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 5);
  let timestamp = wallTime;
  // Resolve the zone's offset on the target day, including either side of DST.
  // 5 a.m. is outside the repeated or skipped daylight-saving hours.
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = parts(timestamp);
    const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const correction = wallTime - represented;
    timestamp += correction;
    if (!correction) break;
  }
  return timestamp;
}

export function previousRollover(now = Date.now()) {
  const local = parts(now);
  return atFive(local, local.hour < 5 ? -1 : 0);
}

export function nextRollover(now = Date.now()) {
  const local = parts(now);
  return atFive(local, local.hour < 5 ? 0 : 1);
}

export function normalizeTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function rolloverCompletedTasks(tasks, now = Date.now()) {
  const cutoff = previousRollover(now);
  let changed = false;
  const next = tasks.map(task => {
    if (!task.completed || task.archivedAt) return task;
    const completedAt = normalizeTimestamp(task.completedAt) || new Date(now).toISOString();
    const archivedAt = Date.parse(completedAt) < cutoff ? new Date(cutoff).toISOString() : null;
    if (task.completedAt === completedAt && !archivedAt) return task;
    changed = true;
    return { ...task, completedAt, ...(archivedAt ? { archivedAt } : {}) };
  });
  return changed ? next : tasks;
}
