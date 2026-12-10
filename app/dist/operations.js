import { normalizeTasks, updatePriority, deleteTask, moveTask, sectionForTask } from './state.js';
import { MAX_NOTE_LENGTH, normalizeNote } from './notes.js';
import { normalizeTimestamp } from './completion.js';
import { MAX_SUBITEMS_PER_TASK, MAX_SUBITEM_TEXT_LENGTH } from './subitems.js';

export const MAX_TASKS = 1000;
export const MAX_TASK_TEXT_LENGTH = MAX_SUBITEM_TEXT_LENGTH;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const priorities = ['now', 'today', 'later'];

function requireId(value) {
  if (!validId(value)) throw new TypeError('Invalid task ID.');
  return value;
}

function taskText(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_TASK_TEXT_LENGTH) {
    throw new TypeError(`Task text must contain 1 to ${MAX_TASK_TEXT_LENGTH} characters.`);
  }
  return value.trim();
}

function newTask(value) {
  if (!value || typeof value !== 'object') throw new TypeError('Invalid task.');
  return { id: requireId(value.id), text: taskText(value.text), priority: 'today', completed: false };
}

function moveAnchors(action) {
  return {
    beforeId: action.beforeId == null ? null : requireId(action.beforeId),
    afterId: action.afterId == null ? null : requireId(action.afterId),
  };
}

function insertionIndex(items, { beforeId, afterId }) {
  const before = items.findIndex(item => item.id === beforeId);
  if (before >= 0) return before;
  const after = items.findIndex(item => item.id === afterId);
  return after >= 0 ? after + 1 : items.length;
}

export function validateOperation(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw new TypeError('Invalid list action.');
  switch (action.type) {
    case 'add':
      return { type: 'add', task: newTask(action.task) };
    case 'text':
      return { type: 'text', id: requireId(action.id), text: taskText(action.text) };
    case 'subitem-add': {
      if (!action.subitem || typeof action.subitem !== 'object' || Array.isArray(action.subitem)) {
        throw new TypeError('Invalid sub-item.');
      }
      return { type: 'subitem-add', id: requireId(action.id),
        subitem: { id: requireId(action.subitem.id), text: taskText(action.subitem.text), completed: false } };
    }
    case 'subitem-text':
      return { type: 'subitem-text', id: requireId(action.id), subitemId: requireId(action.subitemId), text: taskText(action.text) };
    case 'subitem-complete':
      if (typeof action.completed !== 'boolean') throw new TypeError('Invalid completion value.');
      return { type: 'subitem-complete', id: requireId(action.id), subitemId: requireId(action.subitemId), completed: action.completed };
    case 'subitem-delete':
      return { type: 'subitem-delete', id: requireId(action.id), subitemId: requireId(action.subitemId) };
    case 'subitem-move':
      return { type: 'subitem-move', id: requireId(action.id), subitemId: requireId(action.subitemId), ...moveAnchors(action) };
    case 'priority':
      if (!priorities.includes(action.priority)) throw new TypeError('Invalid priority.');
      return { type: 'priority', id: requireId(action.id), priority: action.priority };
    case 'complete': {
      if (typeof action.completed !== 'boolean') throw new TypeError('Invalid completion value.');
      const completedAt = action.completedAt == null ? new Date().toISOString() : normalizeTimestamp(action.completedAt);
      if (action.completed && !completedAt) throw new TypeError('Invalid completion timestamp.');
      return { type: 'complete', id: requireId(action.id), completed: action.completed,
        ...(action.completed ? { completedAt } : {}) };
    }
    case 'note': {
      if (typeof action.note !== 'string') throw new TypeError('Note must be text.');
      const note = action.note.replace(/\r\n?/g, '\n');
      if (note.length > MAX_NOTE_LENGTH) throw new TypeError(`Notes must be ${MAX_NOTE_LENGTH} characters or shorter.`);
      return { type: 'note', id: requireId(action.id), note: normalizeNote(note) };
    }
    case 'delete':
      return { type: 'delete', id: requireId(action.id) };
    case 'move':
      if (!['main', 'later'].includes(action.section)) throw new TypeError('Invalid list section.');
      return { type: 'move', id: requireId(action.id), section: action.section, ...moveAnchors(action) };
    case 'import': {
      if (!Array.isArray(action.tasks)) throw new TypeError('Invalid tasks to import.');
      if (action.tasks.length > MAX_TASKS) throw new TypeError('Too many tasks to import.');
      const tasks = normalizeTasks(action.tasks).filter(task => validId(task.id) && task.text.length <= MAX_TASK_TEXT_LENGTH)
        .map(({ attachments, ...task }) => task);
      return { type: 'import', tasks };
    }
    default:
      throw new TypeError('Unknown list action.');
  }
}

export function applyOperation(tasks, input) {
  const action = validateOperation(input);
  switch (action.type) {
    case 'add': {
      if (tasks.some(task => task.id === action.task.id)) return tasks;
      if (tasks.filter(task => !task.completed).length >= MAX_TASKS) throw new TypeError('The list has reached its active task limit.');
      const firstLater = tasks.findIndex(task => task.priority === 'later');
      const index = firstLater < 0 ? tasks.length : firstLater;
      return [...tasks.slice(0, index), action.task, ...tasks.slice(index)];
    }
    case 'priority':
      return updatePriority(tasks, action.id, action.priority);
    case 'text': {
      const task = tasks.find(item => item.id === action.id);
      if (!task || task.text === action.text) return tasks;
      return tasks.map(item => item.id === action.id ? { ...item, text: action.text } : item);
    }
    case 'subitem-add': {
      const task = tasks.find(item => item.id === action.id);
      if (!task || task.subitems?.some(item => item.id === action.subitem.id)) return tasks;
      if ((task.subitems?.length || 0) >= MAX_SUBITEMS_PER_TASK) {
        throw new TypeError(`Each task can have up to ${MAX_SUBITEMS_PER_TASK} sub-items.`);
      }
      return tasks.map(item => item.id === action.id
        ? { ...item, subitems: [...(item.subitems || []), action.subitem] } : item);
    }
    case 'subitem-move': {
      const task = tasks.find(item => item.id === action.id);
      const items = task?.subitems || [];
      const from = items.findIndex(item => item.id === action.subitemId);
      if (from < 0) return tasks;
      const reordered = items.filter(item => item.id !== action.subitemId);
      const to = insertionIndex(reordered, action);
      if (from === to) return tasks;
      reordered.splice(to, 0, items[from]);
      return tasks.map(item => item === task ? { ...item, subitems: reordered } : item);
    }
    case 'subitem-text':
    case 'subitem-complete':
    case 'subitem-delete': {
      const task = tasks.find(item => item.id === action.id);
      const subitem = task?.subitems?.find(item => item.id === action.subitemId);
      if (!subitem) return tasks;
      if (action.type === 'subitem-text' && subitem.text === action.text
        || action.type === 'subitem-complete' && subitem.completed === action.completed) return tasks;
      const subitems = action.type === 'subitem-delete'
        ? task.subitems.filter(item => item.id !== action.subitemId)
        : task.subitems.map(item => item.id === action.subitemId
          ? { ...item, ...(action.type === 'subitem-text' ? { text: action.text } : { completed: action.completed }) } : item);
      return tasks.map(item => {
        if (item.id !== action.id) return item;
        const { subitems: previous, ...rest } = item;
        return { ...rest, ...(subitems.length ? { subitems } : {}) };
      });
    }
    case 'complete': {
      const task = tasks.find(item => item.id === action.id);
      if (!task || task.completed === action.completed) return tasks;
      return tasks.map(item => {
        if (item.id !== action.id) return item;
        const { completedAt, archivedAt, ...rest } = item;
        return { ...rest, completed: action.completed,
          ...(action.completed ? { completedAt: new Date(Math.min(Date.now(), Date.parse(action.completedAt))).toISOString() } : {}) };
      });
    }
    case 'note': {
      const task = tasks.find(item => item.id === action.id);
      if (!task || (action.note ? task.note === action.note : !Object.hasOwn(task, 'note'))) return tasks;
      return tasks.map(item => {
        if (item.id !== action.id) return item;
        const { note, ...rest } = item;
        return { ...rest, ...(action.note ? { note: action.note } : {}) };
      });
    }
    case 'delete':
      return deleteTask(tasks, action.id);
    case 'move': {
      const destination = tasks.filter(task => task.id !== action.id && sectionForTask(task) === action.section);
      return moveTask(tasks, action.id, action.section, insertionIndex(destination, action));
    }
    case 'import':
      return tasks.length === 0 ? action.tasks : tasks;
  }
}
