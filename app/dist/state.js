import { normalizeAttachments } from './attachments.js';
import { normalizeNote } from './notes.js';
import { normalizeTimestamp } from './completion.js';
import { normalizeSubitems } from './subitems.js';

export const STORAGE_KEY = 'to-do.tasks.v1';

const priorities = ['now', 'today', 'later'];

export function sectionForTask(task) {
  return task.completed ? (task.archivedAt ? 'history' : 'done')
    : task.priority === 'later' ? 'later' : 'main';
}

export function createTask(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `task-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    text: text.trim(),
    priority: 'today',
    completed: false,
  };
}

export function normalizeTasks(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const tasks = [];
  for (const task of input) {
    if (!task || typeof task.id !== 'string' || !task.id.trim()
      || seen.has(task.id) || typeof task.text !== 'string' || !task.text.trim()) continue;
    seen.add(task.id);
    const attachments = normalizeAttachments(task.attachments);
    const note = normalizeNote(task.note);
    const subitems = normalizeSubitems(task.subitems);
    const completedAt = task.completed === true ? normalizeTimestamp(task.completedAt) : null;
    const archivedAt = task.completed === true ? normalizeTimestamp(task.archivedAt) : null;
    tasks.push({
      id: task.id,
      text: task.text.trim(),
      priority: priorities.includes(task.priority) ? task.priority : 'today',
      completed: task.completed === true,
      ...(completedAt ? { completedAt } : {}),
      ...(archivedAt ? { archivedAt } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(note ? { note } : {}),
      ...(subitems.length ? { subitems } : {}),
    });
  }
  return priorities.flatMap(priority => tasks.filter(task => task.priority === priority));
}

export function addTask(tasks, text) {
  const task = createTask(text);
  if (!task) return tasks;
  const firstLater = tasks.findIndex(item => item.priority === 'later');
  const index = firstLater === -1 ? tasks.length : firstLater;
  return [...tasks.slice(0, index), task, ...tasks.slice(index)];
}

export function updatePriority(tasks, id, priority) {
  if (!priorities.includes(priority)) return tasks;
  const task = tasks.find(item => item.id === id);
  if (!task || task.priority === priority) return tasks;
  const remaining = tasks.filter(item => item.id !== id);
  const updated = { ...task, priority };
  const index = priority === 'now' ? 0
    : priority === 'today' ? remaining.filter(item => item.priority !== 'later').length
      : remaining.length;
  return [...remaining.slice(0, index), updated, ...remaining.slice(index)];
}

export function toggleTask(tasks, id) {
  return tasks.map(task => {
    if (task.id !== id) return task;
    const { completedAt, archivedAt, ...rest } = task;
    return { ...rest, completed: !task.completed,
      ...(!task.completed ? { completedAt: new Date().toISOString() } : {}) };
  });
}

export function deleteTask(tasks, id) {
  return tasks.filter(task => task.id !== id);
}

export function moveTask(tasks, id, section, index) {
  if (section !== 'main' && section !== 'later') return tasks;
  const task = tasks.find(item => item.id === id);
  if (!task || task.completed) return tasks;
  const remaining = tasks.filter(item => item.id !== id);
  const destination = remaining.filter(item => sectionForTask(item) === section);
  const priority = section === 'later' ? 'later' : task.priority === 'now' ? 'now' : 'today';
  const updated = { ...task, priority };
  let position = Number.isFinite(index) ? Math.trunc(index) : destination.length;
  const nowCount = destination.filter(item => item.priority === 'now').length;
  const minimum = priority === 'today' ? nowCount : 0;
  const maximum = priority === 'now' ? nowCount : destination.length;
  position = Math.max(minimum, Math.min(maximum, position));
  destination.splice(position, 0, updated);
  const active = section === 'main'
    ? [...destination, ...remaining.filter(item => sectionForTask(item) === 'later')]
    : [...remaining.filter(item => sectionForTask(item) === 'main'), ...destination];
  const completed = remaining.filter(item => item.completed);
  return priorities.flatMap(priority => [...active, ...completed].filter(item => item.priority === priority));
}
