import { createTask, moveTask, sectionForTask } from './state.js';
import { SharedListClient } from './sync.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK } from './attachments.js';
import { MAX_NOTE_LENGTH, normalizeNote } from './notes.js';
import { addNoteSizeControls, beforeNoteRender } from './note-sizing.js';
import { MAX_TASK_TEXT_LENGTH } from './operations.js';
import { attachmentPreviewKind, openAttachmentPreview } from './attachment-preview.js';
import { createSubitemUI } from './subitem-ui.js';
import { MAX_SUBITEMS_PER_TASK } from './subitems.js';

const $ = (selector, parent = document) => parent.querySelector(selector);
const lists = { main: $('#main-list'), done: $('#done-list'), later: $('#later-list'), history: $('#history-list') };
const sectionLabels = { main: 'Today', done: 'Done', later: 'Later', history: 'History' };
const input = $('#new-task');
const menu = $('#priority-menu');
const attachmentInput = $('#attachment-input');
const attachmentStates = new Map();
const noteDrafts = new Map();
const taskTextDrafts = new Map();
const NOTE_COLLAPSE_KEY = 'to-do.notes-collapsed.v1';
const ATTACHMENT_EXPAND_KEY = 'to-do.attachments-expanded.v1';
let collapsedNotes;
try {
  const saved = JSON.parse(localStorage.getItem(NOTE_COLLAPSE_KEY) || '[]');
  collapsedNotes = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []);
} catch { collapsedNotes = new Set(); }
let expandedAttachments;
try {
  const saved = JSON.parse(localStorage.getItem(ATTACHMENT_EXPAND_KEY) || '[]');
  expandedAttachments = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []);
} catch { expandedAttachments = new Set(); }
let attachmentTaskId = null;
const motion = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
let tasks = [];
let syncStatus = { state: 'loading', pending: 0 };
let menuTask = null;
let menuAnchor = null;
let drag = null;
let settling = false;
let deferredTasks = null;
let lastTextTap = null;

const icon = (content, className = '') => `<svg class="${className}" viewBox="0 0 20 20" aria-hidden="true">${content}</svg>`;
const checkIcon = icon('<path d="m5 10 3.2 3.2L15 6.5"/>');
const dotsIcon = icon('<circle cx="4" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="16" cy="10" r="1.2"/>');
const paperclipIcon = icon('<path d="m7 11 6-6a2.2 2.2 0 0 1 3.1 3.1l-8 8a3.8 3.8 0 0 1-5.4-5.4l8-8"/><path d="m5 12 7-7"/>');
const removeIcon = icon('<path d="m6 6 8 8M14 6l-8 8"/>');
const chevronIcon = icon('<path d="m7 5 5 5-5 5"/>');
const trashIcon = icon('<path d="M3 5h14M8 2h4l1 3M5 5l1 12h8l1-12M8 8v6M12 8v6"/>');
const subitems = createSubitemUI({
  getTasks: () => tasks,
  render: () => render(positions()),
  change, focusTask, closeMenu,
  isBusy: () => Boolean(drag || settling),
});

function announce(text) { $('#announcement').textContent = text; }

function setSectionExpanded(section, expanded) {
  const toggle = $(`[data-toggle-section="${section}"]`);
  if (!toggle) return;
  lists[section].hidden = !expanded;
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.setAttribute('aria-label', `${expanded ? 'Hide' : 'Show'} ${sectionLabels[section]} tasks`);
  $(`#${section}-section`).classList.toggle('is-collapsed', !expanded);
}

function focusTask(id, control = '', subitemId = null) {
  const task = tasks.find(task => task.id === id);
  if (!task) return;
  const section = sectionForTask(task);
  if (lists[section].hidden) {
    $(`[data-toggle-section="${section}"]`)?.focus({ preventScroll: true });
    return;
  }
  const row = document.querySelector(`.task:not(.drag-overlay)[data-task-id="${CSS.escape(id)}"]`);
  const scope = subitemId ? row?.querySelector(`[data-subitem-id="${CSS.escape(subitemId)}"]`) : row;
  const target = control ? scope?.querySelector(`.${control}`) : scope;
  const fallback = row?.querySelector('.subitem-button:not(:disabled)') || row;
  (target && !target.disabled ? target : fallback)?.focus({ preventScroll: true });
}

for (const toggle of document.querySelectorAll('[data-toggle-section]')) {
  const section = toggle.dataset.toggleSection;
  setSectionExpanded(section, !lists[section].hidden);
  toggle.addEventListener('click', () => {
    if (drag || settling) return;
    closeMenu();
    setSectionExpanded(section, lists[section].hidden);
  });
}

function rowFor(task) {
  const row = document.createElement('li');
  const isNow = task.priority === 'now' && !task.completed;
  row.className = `task${isNow ? ' is-now' : ''}${task.completed ? ' is-complete' : ''}`;
  row.dataset.taskId = task.id;
  row.tabIndex = 0;
  row.setAttribute('aria-label', task.text);
  if (!task.completed) row.setAttribute('aria-describedby', 'drag-help');
  row.innerHTML = `<button type="button" class="check-button" role="checkbox">${checkIcon}</button><div class="task-content"><div class="task-header"><span class="task-text"></span>${isNow ? '<span class="priority-badge">NOW!</span>' : ''}<button type="button" class="note-button"><span aria-hidden="true">+</span></button><button type="button" class="attach-button">${paperclipIcon}</button><button type="button" class="menu-trigger" aria-haspopup="menu" aria-expanded="false">${dotsIcon}</button></div><div class="task-attachments" hidden><div class="attachments-header"><button type="button" class="attachments-toggle">${chevronIcon}<span>Attachments</span></button></div><ul class="attachment-list" aria-label="Attachments" hidden></ul></div><p class="attachment-status" role="status" hidden></p></div>`;
  const text = $('.task-text', row);
  text.textContent = task.text;
  text.title = 'Double-click or double-tap to edit';
  const textDraft = taskTextDrafts.get(task.id);
  if (textDraft) {
    const form = document.createElement('form');
    form.className = 'task-text-form';
    form.innerHTML = `<input class="task-text-input" aria-label="Task text" required maxlength="${MAX_TASK_TEXT_LENGTH}" enterkeyhint="done"><button type="submit" class="task-text-save" aria-label="Save task text" title="Save changes">${checkIcon}</button><button type="button" class="task-text-cancel" aria-label="Cancel task text" title="Cancel">${removeIcon}</button>`;
    $('.task-text-input', form).value = textDraft.text;
    text.replaceWith(form);
    row.classList.add('is-editing-text');
  }
  const checkbox = $('.check-button', row);
  checkbox.setAttribute('aria-label', task.completed ? `Mark ${task.text} incomplete` : `Complete ${task.text}`);
  checkbox.setAttribute('aria-checked', String(task.completed));
  $('.menu-trigger', row).setAttribute('aria-label', `Set priority for ${task.text}`);
  const noteButton = $('.note-button', row);
  noteButton.setAttribute('aria-label', task.note ? `Edit note for ${task.text}` : `Add note to ${task.text}`);
  noteButton.title = task.note ? 'Edit note' : 'Add note';
  const note = noteFor(task);
  if (note) {
    $('.task-attachments', row).before(note);
    row.classList.add('has-note');
  }
  const attachButton = $('.attach-button', row);
  attachButton.setAttribute('aria-label', `Attach files to ${task.text}`);
  attachButton.title = `Attach files (up to ${MAX_ATTACHMENTS_PER_TASK}, 25 MB each)`;
  const attachments = task.attachments || [];
  $('.task-attachments', row).hidden = !attachments.length;
  const attachmentList = $('.attachment-list', row);
  attachmentList.id = `attachments-${task.id}`;
  const expanded = expandedAttachments.has(task.id);
  attachmentList.hidden = !expanded;
  const attachmentToggle = $('.attachments-toggle', row);
  attachmentToggle.setAttribute('aria-label', `${expanded ? 'Hide' : 'Show'} attachments for ${task.text}`);
  attachmentToggle.setAttribute('aria-expanded', String(expanded));
  attachmentToggle.setAttribute('aria-controls', attachmentList.id);
  for (const attachment of attachments) {
    const item = document.createElement('li');
    item.className = 'attachment';
    const link = document.createElement('a');
    link.className = 'attachment-link';
    link.dataset.attachmentId = attachment.id;
    link.href = attachmentPath(task.id, attachment.id);
    link.download = attachment.name;
    link.setAttribute('aria-label', attachment.name);
    link.title = attachment.name;
    if (attachmentPreviewKind(attachment)) link.setAttribute('aria-haspopup', 'dialog');
    link.innerHTML = `${paperclipIcon}<span class="attachment-name"></span>`;
    $('.attachment-name', link).textContent = attachment.name;
    const size = document.createElement('span');
    size.className = 'attachment-size';
    size.textContent = fileSize(attachment.size);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'attachment-remove';
    remove.dataset.attachmentId = attachment.id;
    remove.setAttribute('aria-label', `Remove ${attachment.name} from ${task.text}`);
    remove.title = 'Remove file';
    remove.innerHTML = removeIcon;
    item.append(link, size, remove);
    attachmentList.append(item);
  }
  subitems.decorate(row, task);
  updateAttachmentRow(task.id, row);
  return row;
}

function setNoteExpanded(id, expanded) {
  if (expanded) collapsedNotes.delete(id);
  else collapsedNotes.add(id);
  try { localStorage.setItem(NOTE_COLLAPSE_KEY, JSON.stringify([...collapsedNotes])); }
  catch { /* Collapsing still works when browser storage is unavailable. */ }
}

function setAttachmentsExpanded(id, expanded) {
  if (expanded) expandedAttachments.add(id);
  else expandedAttachments.delete(id);
  try { localStorage.setItem(ATTACHMENT_EXPAND_KEY, JSON.stringify([...expandedAttachments])); }
  catch { /* Expanding still works when browser storage is unavailable. */ }
}

function collapseTaskDetails(id) {
  const row = document.querySelector(`.task:not(.drag-overlay)[data-task-id="${CSS.escape(id)}"]`);
  if (!row?.querySelector('.task-note > .note-body:not([hidden]), .task-attachments:not([hidden]) > .attachment-list:not([hidden])')) return;
  const before = positions();
  setNoteExpanded(id, false);
  setAttachmentsExpanded(id, false);
  closeMenu();
  render(before);
  focusTask(id);
}

function noteFor(task) {
  const draft = noteDrafts.get(task.id);
  if (!task.note && !draft) return null;
  const expanded = !collapsedNotes.has(task.id);
  const note = document.createElement('div');
  note.className = 'task-note';
  const header = document.createElement('div');
  header.className = 'note-header';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'note-toggle';
  toggle.innerHTML = `${chevronIcon}<span>Note</span>`;
  toggle.setAttribute('aria-label', `${expanded ? 'Hide' : 'Show'} note for ${task.text}`);
  toggle.setAttribute('aria-expanded', String(expanded));
  header.append(toggle);
  if (task.note) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'note-delete';
    remove.setAttribute('aria-label', `Delete note for ${task.text}`);
    remove.title = 'Delete note';
    remove.innerHTML = trashIcon;
    remove.hidden = !expanded;
    header.append(remove);
  }
  const body = document.createElement('div');
  body.className = 'note-body';
  body.id = `note-body-${task.id}`;
  body.hidden = !expanded;
  toggle.setAttribute('aria-controls', body.id);
  const form = document.createElement('form');
  form.className = 'note-form';
  form.dataset.draft = String(Boolean(draft));
  const textarea = document.createElement('textarea');
  textarea.className = 'note-input';
  textarea.rows = 4;
  textarea.maxLength = MAX_NOTE_LENGTH;
  textarea.setAttribute('aria-label', `Note for ${task.text}`);
  textarea.value = draft?.text ?? task.note ?? '';
  addNoteSizeControls(task, textarea, header);
  const actions = document.createElement('div');
  actions.className = 'note-actions';
  actions.hidden = !draft;
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'note-save';
  save.textContent = 'Save note';
  save.setAttribute('aria-label', `Save note for ${task.text}`);
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'note-cancel';
  cancel.textContent = 'Cancel';
  cancel.setAttribute('aria-label', `Cancel note for ${task.text}`);
  actions.append(save, cancel);
  form.append(textarea, actions);
  body.append(form);
  note.append(header, body);
  return note;
}

function openNote(id) {
  const task = tasks.find(task => task.id === id);
  if (!task) return;
  closeMenu();
  if (!noteDrafts.has(id)) noteDrafts.set(id, { text: task.note || '' });
  setNoteExpanded(id, true);
  render(positions());
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-input`)?.focus({ preventScroll: true });
}

function cancelNote(id) {
  noteDrafts.delete(id);
  render(positions());
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-button`)?.focus({ preventScroll: true });
}

function saveNote(id) {
  const task = tasks.find(task => task.id === id);
  const draft = noteDrafts.get(id);
  if (!task || !draft) return;
  const note = normalizeNote(draft.text);
  const before = positions();
  noteDrafts.delete(id);
  setNoteExpanded(id, true);
  change({ type: 'note', id, note }, note ? `Saved note for ${task.text}.` : `Removed note for ${task.text}.`);
  // An unchanged note does not trigger a shared-state render.
  if (document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-form[data-draft="true"]`)) render(before);
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-button`)?.focus({ preventScroll: true });
}

function deleteNote(id) {
  const task = tasks.find(task => task.id === id);
  if (!task) return;
  const before = positions();
  noteDrafts.delete(id);
  setNoteExpanded(id, true);
  change({ type: 'note', id, note: '' }, `Deleted note for ${task.text}.`);
  if (document.querySelector(`[data-task-id="${CSS.escape(id)}"] .task-note`)) render(before);
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-button`)?.focus({ preventScroll: true });
}

function openTaskText(id) {
  const task = tasks.find(task => task.id === id);
  if (!task || drag || settling) return;
  closeMenu();
  if (!taskTextDrafts.has(id)) taskTextDrafts.set(id, { text: task.text });
  render(positions());
  const editor = document.querySelector(`[data-task-id="${CSS.escape(id)}"] .task-text-input`);
  editor?.focus({ preventScroll: true });
  editor?.select();
}

function cancelTaskText(id) {
  taskTextDrafts.delete(id);
  render(positions());
  document.querySelector(`[data-task-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function saveTaskText(id) {
  const task = tasks.find(task => task.id === id);
  const draft = taskTextDrafts.get(id);
  if (!task || !draft) return;
  const editor = document.querySelector(`[data-task-id="${CSS.escape(id)}"] .task-text-input`);
  if (!draft.text.trim()) {
    editor?.setCustomValidity('Enter task text.');
    editor?.reportValidity();
    return;
  }
  const before = positions();
  taskTextDrafts.delete(id);
  change({ type: 'text', id, text: draft.text.trim() }, `Updated ${task.text}.`);
  if (document.querySelector(`[data-task-id="${CSS.escape(id)}"] .task-text-input`)) render(before);
  document.querySelector(`[data-task-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

document.addEventListener('input', event => {
  if (event.target.matches('.task-text-input')) {
    const id = event.target.closest('.task').dataset.taskId;
    taskTextDrafts.set(id, { text: event.target.value });
    event.target.setCustomValidity('');
    return;
  }
  if (!event.target.matches('.note-input')) return;
  const id = event.target.closest('.task').dataset.taskId;
  noteDrafts.set(id, { text: event.target.value });
  event.target.closest('.note-form').dataset.draft = 'true';
  $('.note-actions', event.target.closest('.note-form')).hidden = false;
});

document.addEventListener('submit', event => {
  if (event.target.matches('.task-text-form')) {
    event.preventDefault();
    if (!drag && !settling) saveTaskText(event.target.closest('.task').dataset.taskId);
    return;
  }
  if (!event.target.matches('.note-form')) return;
  event.preventDefault();
  if (drag || settling) return;
  saveNote(event.target.closest('.task').dataset.taskId);
});

function attachmentPath(taskId, fileId) {
  return `/api/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(fileId)}`;
}

function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function updateAttachmentRow(id, row = document.querySelector(`.task:not(.drag-overlay)[data-task-id="${CSS.escape(id)}"]`)) {
  if (!row) return;
  const state = attachmentStates.get(id);
  const status = $('.attachment-status', row);
  status.hidden = !state?.message;
  status.textContent = state?.message || '';
  status.classList.toggle('has-error', Boolean(state?.error));
  row.classList.toggle('has-attachments', Boolean($('.attachment-list', row).children.length || state?.message));
  $('.attach-button', row).disabled = Boolean(state?.busy);
  for (const button of row.querySelectorAll('.attachment-remove')) button.disabled = Boolean(state?.busy);
}

function attachmentStatus(id, state) {
  if (state && (state.busy || tasks.some(task => task.id === id))) attachmentStates.set(id, state);
  else attachmentStates.delete(id);
  updateAttachmentRow(id);
  updateSaveStatus();
  if (state?.error) announce(state.message);
}

async function attachmentRequest(path, options, timeout = 120000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, cache: 'no-store' });
    let result;
    try { result = await response.json(); } catch { /* The status still describes a failed request. */ }
    if (!response.ok) throw new Error(result?.error || `File request failed (${response.status}). Please try again.`);
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The file request timed out. Reconnect to check whether it finished.');
    if (error instanceof TypeError) throw new Error('Connection lost. Reconnect and try the file again.');
    throw error;
  } finally { clearTimeout(timer); }
}

async function waitForSavedTask(id) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (!tasks.some(task => task.id === id)) throw new Error('This item was deleted.');
    const snapshot = await attachmentRequest('/api/list', { method: 'GET' }, Math.min(5000, deadline - Date.now()));
    sync.receiveSnapshot(snapshot);
    if (snapshot.tasks.some(task => task.id === id)) return;
    if (!syncStatus.pending) throw new Error('This item is no longer available.');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('The item is still saving. Please try attaching the file again.');
}

async function uploadAttachments(id, files) {
  const task = tasks.find(task => task.id === id);
  if (!task || !files.length || attachmentStates.get(id)?.busy) return;
  if (navigator.onLine === false) { attachmentStatus(id, { error: true, message: 'You are offline. Connect and choose the files again.' }); return; }
  const tooLarge = files.find(file => file.size > MAX_ATTACHMENT_BYTES);
  if (tooLarge) { attachmentStatus(id, { error: true, message: `${tooLarge.name} exceeds 25 MB.` }); return; }
  if ((task.attachments?.length || 0) + files.length > MAX_ATTACHMENTS_PER_TASK) {
    attachmentStatus(id, { error: true, message: `Up to ${MAX_ATTACHMENTS_PER_TASK} files per item.` });
    return;
  }
  let uploaded = 0;
  attachmentStatus(id, { busy: true, message: 'Preparing upload…' });
  try {
    await waitForSavedTask(id);
    for (const file of files) {
      attachmentStatus(id, { busy: true, message: `Uploading ${file.name}${files.length > 1 ? ` (${uploaded + 1} of ${files.length})` : ''}…` });
      const snapshot = await attachmentRequest(attachmentPath(id, crypto.randomUUID()), {
        method: 'PUT',
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        body: file,
      });
      uploaded++;
      sync.receiveSnapshot(snapshot);
    }
    attachmentStatus(id, null);
    announce(`Attached ${uploaded} ${uploaded === 1 ? 'file' : 'files'} to ${task.text}.`);
  } catch (error) {
    attachmentStatus(id, { error: true, message: `${uploaded ? `${uploaded} of ${files.length} files uploaded. ` : ''}${error.message}` });
  }
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .attach-button`)?.focus({ preventScroll: true });
}

async function removeAttachment(id, fileId) {
  const task = tasks.find(task => task.id === id);
  const file = task?.attachments?.find(file => file.id === fileId);
  if (!file || attachmentStates.get(id)?.busy) return;
  if (navigator.onLine === false) { attachmentStatus(id, { error: true, message: 'You are offline. Connect to remove the file.' }); return; }
  attachmentStatus(id, { busy: true, message: `Removing ${file.name}…` });
  try {
    const snapshot = await attachmentRequest(attachmentPath(id, fileId), { method: 'DELETE' });
    sync.receiveSnapshot(snapshot);
    attachmentStatus(id, null);
    announce(`Removed ${file.name}.`);
  } catch (error) {
    attachmentStatus(id, { error: true, message: error.message });
  }
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .attach-button`)?.focus({ preventScroll: true });
}

attachmentInput.addEventListener('change', () => {
  const id = attachmentTaskId;
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  if (id) void uploadAttachments(id, files);
});

function positions() {
  return new Map([...document.querySelectorAll('.task-list:not([hidden]) > .task:not([hidden])')].map(row => [row.dataset.taskId, row.getBoundingClientRect()]));
}

function animateRows(before) {
  if (!motion()) return;
  for (const row of document.querySelectorAll('.task-list:not([hidden]) > .task:not([hidden])')) {
    const previous = before.get(row.dataset.taskId);
    if (!previous) continue;
    const next = row.getBoundingClientRect();
    const x = previous.left - next.left;
    const y = previous.top - next.top;
    if (Math.abs(x) + Math.abs(y) > 1) row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], { duration: motion(), easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

function render(before = new Map()) {
  beforeNoteRender(tasks, noteDrafts);
  const focusedEditor = document.activeElement?.matches('.note-input, .task-text-input, .subitem-input') ? {
    id: document.activeElement.closest('.task').dataset.taskId,
    className: document.activeElement.classList[0],
    start: document.activeElement.selectionStart,
    end: document.activeElement.selectionEnd,
    direction: document.activeElement.selectionDirection,
    scroll: document.activeElement.scrollTop,
  } : null;
  const emptyLabels = { main: 'No tasks', done: 'No completed tasks today', later: 'No later tasks', history: 'No completed tasks from previous days' };
  for (const section of Object.keys(lists)) {
    const entries = tasks.filter(task => sectionForTask(task) === section);
    if (section === 'done' || section === 'history') entries.sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
    lists[section].replaceChildren(...entries.map(rowFor));
    if (!entries.length) {
      const empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = emptyLabels[section];
      lists[section].append(empty);
    }
    $(`#${section}-count`).textContent = entries.length;
  }
  updateSaveStatus();
  animateRows(before);
  if (focusedEditor) {
    const editor = document.querySelector(`[data-task-id="${CSS.escape(focusedEditor.id)}"] .${focusedEditor.className}`);
    if (editor && !editor.closest('[hidden]')) {
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(focusedEditor.start, focusedEditor.end, focusedEditor.direction);
      editor.scrollTop = focusedEditor.scroll;
    } else focusTask(focusedEditor.id, focusedEditor.className === 'subitem-input' ? 'subitem-button' : focusedEditor.className);
  }
}

function updateSaveStatus() {
  const status = $('#save-status');
  const filesBusy = [...attachmentStates.values()].some(state => state.busy);
  const labels = {
    loading: 'Connecting…',
    saving: 'Saving…',
    saved: '',
    offline: syncStatus.pending ? 'Offline — changes pending' : 'Reconnecting…',
    error: 'Could not save change',
  };
  status.dataset.state = filesBusy ? 'saving' : syncStatus.state;
  status.classList.toggle('has-error', ['offline', 'error'].includes(syncStatus.state));
  status.textContent = filesBusy ? 'Updating files…' : labels[syncStatus.state] ?? labels.loading;
  status.hidden = !status.textContent;
}

function receiveTasks(next) {
  if (drag || settling) { deferredTasks = next; return; }
  if (JSON.stringify(next) === JSON.stringify(tasks)) return;
  const before = positions();
  const focusedControl = document.activeElement?.matches('.task, .task button') ? document.activeElement : null;
  const focusedId = focusedControl?.closest('.task').dataset.taskId;
  const focusedClass = focusedControl?.matches('button') ? focusedControl.classList[0] : null;
  const focusedSubitemId = focusedControl?.closest('.subitem')?.dataset.subitemId;
  closeMenu();
  tasks = next;
  subitems.prune();
  for (const [id, state] of attachmentStates) if (!state.busy && !tasks.some(task => task.id === id)) attachmentStates.delete(id);
  for (const id of noteDrafts.keys()) if (!tasks.some(task => task.id === id)) noteDrafts.delete(id);
  for (const id of taskTextDrafts.keys()) if (!tasks.some(task => task.id === id)) taskTextDrafts.delete(id);
  let collapseChanged = false;
  for (const id of collapsedNotes) if (!tasks.some(task => task.id === id)) { collapsedNotes.delete(id); collapseChanged = true; }
  if (collapseChanged) {
    try { localStorage.setItem(NOTE_COLLAPSE_KEY, JSON.stringify([...collapsedNotes])); }
    catch { /* The current view still reflects the deletion. */ }
  }
  let attachmentExpansionChanged = false;
  for (const id of expandedAttachments) if (!tasks.some(task => task.id === id && task.attachments?.length)) {
    expandedAttachments.delete(id);
    attachmentExpansionChanged = true;
  }
  if (attachmentExpansionChanged) {
    try { localStorage.setItem(ATTACHMENT_EXPAND_KEY, JSON.stringify([...expandedAttachments])); }
    catch { /* The current view still reflects the deletion. */ }
  }
  render(before);
  if (focusedId) focusTask(focusedId, focusedClass, focusedSubitemId);
}

function applyDeferredTasks() {
  if (deferredTasks && !drag && !settling) {
    const next = deferredTasks;
    deferredTasks = null;
    receiveTasks(next);
  }
}

function change(action, message) {
  sync.dispatch(action);
  if (message) announce(message);
}

function moveAction(next, id, section) {
  const group = next.filter(task => sectionForTask(task) === section);
  const index = group.findIndex(task => task.id === id);
  return { type: 'move', id, section, beforeId: group[index + 1]?.id ?? null, afterId: group[index - 1]?.id ?? null };
}

$('#add-form').addEventListener('submit', event => {
  event.preventDefault();
  if (drag || settling) return;
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  change({ type: 'add', task: createTask(text) }, `Added ${text} to Today.`);
  input.value = '';
  input.focus();
});

function closeMenu(restoreFocus = false) {
  menu.hidden = true;
  if (menuAnchor?.isConnected) {
    menuAnchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) menuAnchor.focus({ preventScroll: true });
  }
  menuTask = null;
}

function openMenu(id, anchor, x, y) {
  if (drag || settling) return;
  closeMenu();
  const task = tasks.find(task => task.id === id);
  if (!task) return;
  menuTask = id;
  menuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  menu.hidden = false;
  for (const button of menu.querySelectorAll('[data-priority]')) button.setAttribute('aria-checked', String(button.dataset.priority === task.priority));
  $('#delete-task').setAttribute('aria-label', `Delete ${task.text}`);
  $('#add-subitem').setAttribute('aria-label', `Add sub-item to ${task.text}`);
  $('#add-subitem').disabled = (task.subitems?.length || 0) >= MAX_SUBITEMS_PER_TASK;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  menu.querySelector(`[data-priority="${task.priority}"]`).focus({ preventScroll: true });
}

document.addEventListener('click', event => {
  const row = event.target.closest('.task:not(.drag-overlay)');
  if (!row || drag || settling) return;
  if (event.target.closest('.task-subitems')) return;
  if (event.target.closest('.task-text-cancel')) { cancelTaskText(row.dataset.taskId); return; }
  if (event.target.closest('.note-button')) { openNote(row.dataset.taskId); return; }
  if (event.target.closest('.note-toggle')) {
    const id = row.dataset.taskId;
    const expanded = collapsedNotes.has(id);
    setNoteExpanded(id, expanded);
    render(positions());
    document.querySelector(`[data-task-id="${CSS.escape(id)}"] .note-toggle`)?.focus({ preventScroll: true });
    return;
  }
  if (event.target.closest('.attachments-toggle')) {
    const id = row.dataset.taskId;
    setAttachmentsExpanded(id, !expandedAttachments.has(id));
    render(positions());
    focusTask(id, 'attachments-toggle');
    return;
  }
  if (event.target.closest('.note-cancel')) { cancelNote(row.dataset.taskId); return; }
  if (event.target.closest('.note-delete')) { deleteNote(row.dataset.taskId); return; }
  if (event.target.closest('.attach-button')) {
    if (attachmentStates.get(row.dataset.taskId)?.busy) return;
    closeMenu();
    attachmentTaskId = row.dataset.taskId;
    attachmentInput.value = '';
    attachmentInput.click();
    return;
  }
  const remove = event.target.closest('.attachment-remove');
  if (remove) { void removeAttachment(row.dataset.taskId, remove.dataset.attachmentId); return; }
  const link = event.target.closest('.attachment-link');
  if (link) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const file = tasks.find(task => task.id === row.dataset.taskId)?.attachments?.find(file => file.id === link.dataset.attachmentId);
    if (file && attachmentPreviewKind(file)) {
      event.preventDefault();
      openAttachmentPreview(file, link.href, link);
    }
    return;
  }
  if (event.target.closest('.check-button')) {
    const task = tasks.find(task => task.id === row.dataset.taskId);
    if (!task) return;
    closeMenu();
    if (task.completed) setSectionExpanded(task.priority === 'later' ? 'later' : 'main', true);
    change({ type: 'complete', id: task.id, completed: !task.completed }, `${task.text} ${task.completed ? 'marked incomplete' : 'completed'}.`);
    focusTask(task.id, 'check-button');
    return;
  }
  if (event.target.closest('.menu-trigger')) {
    const trigger = $('.menu-trigger', row);
    if (menuTask === row.dataset.taskId && !menu.hidden) { closeMenu(true); return; }
    const rect = trigger.getBoundingClientRect();
    openMenu(row.dataset.taskId, trigger, rect.right - 268, rect.bottom + 6);
    return;
  }
  if (!event.target.closest('button, a, input, textarea, select, label, form')) collapseTaskDetails(row.dataset.taskId);
});

document.addEventListener('contextmenu', event => {
  if (event.target.closest('.task-attachments, .attachment-status, .task-note, .task-subitems')) return;
  const row = event.target.closest('.task:not(.drag-overlay)');
  if (!row) return;
  event.preventDefault();
  openMenu(row.dataset.taskId, $('.menu-trigger', row), event.clientX, event.clientY);
});

menu.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !menuTask) return;
  const id = menuTask;
  const task = tasks.find(task => task.id === id);
  closeMenu();
  if (!task) return;
  if (button.dataset.priority) {
    const priority = button.dataset.priority;
    if (!task.completed && priority === 'later') setSectionExpanded('later', true);
    const label = priority === 'now' ? 'Now' : priority === 'later' ? 'Later' : 'Today';
    change({ type: 'priority', id, priority }, task.completed ? `${task.text} priority set to ${label}.` : `${task.text} moved to ${label}.`);
    focusTask(id, 'menu-trigger');
  } else if (button.id === 'add-subitem') {
    subitems.open(id);
  } else if (button.id === 'delete-task') {
    change({ type: 'delete', id }, `Deleted ${task.text}.`);
    input.focus({ preventScroll: true });
  }
});

menu.addEventListener('keydown', event => {
  const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }
  if (event.key === 'Tab') closeMenu();
});

document.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target) && !event.target.closest('.menu-trigger')) closeMenu(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (event.target.matches('.task-text-input')) {
      event.preventDefault();
      cancelTaskText(event.target.closest('.task').dataset.taskId);
    }
    closeMenu(true);
    if (drag) finishDrag(true);
  }
  if (event.key === 'F2' && event.target.matches('.task')) {
    event.preventDefault();
    openTaskText(event.target.dataset.taskId);
  }
});
window.addEventListener('resize', () => { closeMenu(); if (drag) finishDrag(true); });
window.addEventListener('scroll', () => closeMenu(), { passive: true });

function keyboardMove(event) {
  if (!event.target.matches('.task') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || drag || settling) return;
  const id = event.target.dataset.taskId;
  const task = tasks.find(task => task.id === id);
  if (!task || task.completed) return;
  event.preventDefault();
  const section = sectionForTask(task);
  const group = tasks.filter(item => sectionForTask(item) === section);
  let destination = section;
  let index = group.findIndex(item => item.id === id);
  if (event.key === 'ArrowRight') { destination = 'later'; index = tasks.filter(item => sectionForTask(item) === 'later' && item.id !== id).length; }
  if (event.key === 'ArrowLeft') { destination = 'main'; index = tasks.filter(item => sectionForTask(item) === 'main' && item.id !== id).length; }
  if (event.key === 'ArrowUp') index--;
  if (event.key === 'ArrowDown') index++;
  if (event.key === 'Home') index = 0;
  if (event.key === 'End') index = group.length;
  setSectionExpanded(destination, true);
  change(moveAction(moveTask(tasks, id, destination, index), id, destination), `Moved ${task.text} in ${destination === 'later' ? 'Later' : 'Today'}.`);
  document.querySelector(`.task[data-task-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}
document.addEventListener('keydown', keyboardMove);

document.addEventListener('pointerdown', event => {
  const taskRow = event.target.closest('.task:not(.drag-overlay)');
  if (!taskRow || event.button !== 0 || drag || settling) return;
  const reorder = event.target.closest('.subitem-reorder');
  if (!reorder && event.target.closest('button, a, input, textarea, select, label, form, .task-attachments, .attachment-status, .task-note, .task-subitems')) return;
  const task = tasks.find(task => task.id === taskRow.dataset.taskId);
  if (!task) return;
  if (reorder || !task.completed) event.preventDefault();
  (reorder || taskRow).focus({ preventScroll: true });
  closeMenu();
  const row = reorder ? reorder.closest('.subitem') : taskRow;
  drag = {
    id: task.id, row, subitemId: row.dataset.subitemId, section: taskRow.closest('[data-section]').dataset.section,
    index: [...row.parentElement.children].indexOf(row), movable: Boolean(reorder) || !task.completed,
    startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
    pointerId: event.pointerId, active: false, startedAt: performance.now(),
    textTap: Boolean(event.target.closest('.task-text')),
  };
  document.body.setPointerCapture(event.pointerId);
});

function beginDrag() {
  lastTextTap = null;
  const rect = drag.row.getBoundingClientRect();
  if (!drag.subitemId) {
    for (const list of [lists.main, lists.later]) if (!list.hidden) list.style.minHeight = `${list.getBoundingClientRect().height}px`;
    lists[drag.section].classList.add('is-drop-target');
  }
  drag.origin = rect;
  drag.overlay = drag.row.cloneNode(true);
  drag.overlay.classList.add('drag-overlay');
  drag.overlay.setAttribute('aria-hidden', 'true');
  drag.overlay.inert = true;
  Object.assign(drag.overlay.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, minHeight: `${rect.height}px` });
  drag.placeholder = document.createElement('li');
  drag.placeholder.className = 'drop-placeholder';
  drag.placeholder.style.height = `${rect.height}px`;
  drag.placeholder.setAttribute('aria-hidden', 'true');
  drag.row.before(drag.placeholder);
  drag.row.hidden = true;
  document.body.append(drag.overlay);
  document.body.classList.add('is-dragging');
  drag.active = true;
  announce(drag.subitemId ? 'Dragging sub-item within its checklist.' : `Dragging ${tasks.find(task => task.id === drag.id).text}.`);
  drag.scrollFrame = requestAnimationFrame(autoScroll);
}

function dropIndex(candidates, y) {
  const index = candidates.findIndex(row => {
    const rect = row.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  return index < 0 ? candidates.length : index;
}

function withinSubitemList(x, y) {
  return drag.row.parentElement.contains(document.elementFromPoint(x, y));
}

function placePlaceholder() {
  if (!drag?.active) return;
  if (drag.subitemId) {
    const list = drag.row.parentElement;
    if (!withinSubitemList(drag.x, drag.y)) {
      drag.row.before(drag.placeholder);
      drag.placeholder.style.visibility = 'hidden';
      return;
    }
    drag.placeholder.style.visibility = '';
    const siblings = [...list.querySelectorAll('.subitem:not([hidden])')];
    drag.index = dropIndex(siblings, drag.y);
    const next = siblings[drag.index] || null;
    if (drag.placeholder.nextElementSibling !== next) list.insertBefore(drag.placeholder, next);
    return;
  }
  const section = drag.y >= $('#later-section').getBoundingClientRect().top - 10 ? 'later' : 'main';
  if (section === 'later') setSectionExpanded('later', true);
  const candidates = [...lists[section].querySelectorAll('.task:not([hidden])')];
  let index = dropIndex(candidates, drag.y);
  if (section === 'main') {
    const nowCount = candidates.filter(row => row.classList.contains('is-now')).length;
    const isNow = tasks.find(task => task.id === drag.id).priority === 'now';
    index = isNow ? Math.min(index, nowCount) : Math.max(index, nowCount);
  }
  if (section === drag.section && index === drag.index) return;
  const before = positions();
  for (const list of Object.values(lists)) list.classList.remove('is-drop-target');
  lists[section].classList.add('is-drop-target');
  lists[section].insertBefore(drag.placeholder, candidates[index] || null);
  drag.section = section;
  drag.index = index;
  animateRows(before);
}

function moveOverlay() {
  drag.overlay.style.transform = `translate3d(${drag.x - drag.startX}px, ${drag.y - drag.startY}px, 0) scale(1.025)`;
}

function autoScroll() {
  if (!drag?.active) return;
  let speed = 0;
  if (drag.y < 65) speed = -Math.min(15, (65 - drag.y) / 4);
  if (drag.y > window.innerHeight - 65) speed = Math.min(15, (drag.y - window.innerHeight + 65) / 4);
  if (speed) { window.scrollBy(0, speed); placePlaceholder(); }
  drag.scrollFrame = requestAnimationFrame(autoScroll);
}

document.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.movable) return;
  if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
  event.preventDefault();
  if (!drag.active) beginDrag();
  moveOverlay();
  placePlaceholder();
}, { passive: false });

function finishDrag(cancel = false) {
  if (!drag) return;
  const finished = drag;
  if (finished.active && finished.subitemId && !cancel) {
    subitems.move(finished.id, finished.subitemId, finished.index);
  }
  drag = null;
  if (document.body.hasPointerCapture(finished.pointerId)) document.body.releasePointerCapture(finished.pointerId);
  if (!finished.active) {
    applyDeferredTasks();
    return;
  }
  cancelAnimationFrame(finished.scrollFrame);
  document.body.classList.remove('is-dragging');
  if (finished.subitemId) {
    finished.overlay.remove();
    finished.placeholder.remove();
    finished.row.hidden = false;
    if (cancel) announce('Move cancelled.');
    applyDeferredTasks();
    focusTask(finished.id, 'subitem-reorder', finished.subitemId);
    return;
  }
  const before = positions();
  if (!cancel) tasks = moveTask(tasks, finished.id, finished.section, finished.index);
  finished.placeholder.remove();
  for (const list of Object.values(lists)) {
    list.classList.remove('is-drop-target');
    list.style.minHeight = '';
  }
  settling = true;
  if (!cancel) sync.dispatch(moveAction(tasks, finished.id, finished.section));
  render(before);
  const target = document.querySelector(`.task[data-task-id="${CSS.escape(finished.id)}"]`);
  const targetRect = target.getBoundingClientRect();
  target.classList.add('is-settling');
  const animation = finished.overlay.animate([
    { transform: finished.overlay.style.transform },
    { transform: `translate3d(${targetRect.left - finished.origin.left}px, ${targetRect.top - finished.origin.top}px, 0) scale(1)` }
  ], { duration: motion(), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
  animation.finished.catch(() => {}).then(() => {
    finished.overlay.remove();
    target.classList.remove('is-settling');
    target.focus({ preventScroll: true });
    settling = false;
    applyDeferredTasks();
  });
  announce(cancel ? 'Move cancelled.' : `Item moved to ${finished.section === 'later' ? 'Later' : 'Today'}.`);
}

document.addEventListener('pointerup', event => {
  if (event.pointerId !== drag?.pointerId) return;
  if (drag.subitemId) {
    drag.x = event.clientX;
    drag.y = event.clientY;
    placePlaceholder();
    finishDrag(!withinSubitemList(drag.x, drag.y));
    return;
  }
  const collapseId = !drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5 ? drag.id : null;
  const tap = !drag.active && drag.textTap && performance.now() - drag.startedAt < 500
    && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5
    ? { id: drag.id, time: performance.now(), x: event.clientX, y: event.clientY, pointerType: event.pointerType }
    : null;
  finishDrag();
  if (tap && lastTextTap && tap.id === lastTextTap.id && tap.pointerType === lastTextTap.pointerType
    && tap.time - lastTextTap.time < 400 && Math.hypot(tap.x - lastTextTap.x, tap.y - lastTextTap.y) < 24) {
    lastTextTap = null;
    openTaskText(tap.id);
  } else {
    lastTextTap = tap;
    if (collapseId) collapseTaskDetails(collapseId);
  }
});
document.addEventListener('pointercancel', event => { if (event.pointerId === drag?.pointerId) finishDrag(true); });
document.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.pointerId) finishDrag(true); });
window.addEventListener('blur', () => { if (drag) finishDrag(true); });
const sync = new SharedListClient({
  onChange: receiveTasks,
  onStatus(status) { syncStatus = status; updateSaveStatus(); },
});

render();
sync.start();
