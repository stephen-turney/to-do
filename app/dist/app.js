import { createTask, moveTask } from './state.js';
import { SharedListClient } from './sync.js';

const $ = (selector, parent = document) => parent.querySelector(selector);
const lists = { main: $('#main-list'), later: $('#later-list') };
const input = $('#new-task');
const menu = $('#priority-menu');
const motion = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
let tasks = [];
let syncStatus = { state: 'loading', pending: 0 };
let menuTask = null;
let menuAnchor = null;
let drag = null;
let settling = false;
let deferredTasks = null;

const icon = (content, className = '') => `<svg class="${className}" viewBox="0 0 20 20" aria-hidden="true">${content}</svg>`;
const checkIcon = icon('<path d="m5 10 3.2 3.2L15 6.5"/>');
const gripIcon = '<svg viewBox="0 0 10 18" aria-hidden="true"><circle cx="3" cy="4" r="1.1"/><circle cx="7" cy="4" r="1.1"/><circle cx="3" cy="9" r="1.1"/><circle cx="7" cy="9" r="1.1"/><circle cx="3" cy="14" r="1.1"/><circle cx="7" cy="14" r="1.1"/></svg>';
const dotsIcon = icon('<circle cx="4" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="16" cy="10" r="1.2"/>');

function announce(text) { $('#announcement').textContent = text; }

function rowFor(task) {
  const row = document.createElement('li');
  row.className = `task${task.priority === 'now' ? ' is-now' : ''}${task.completed ? ' is-complete' : ''}`;
  row.dataset.taskId = task.id;
  row.innerHTML = `<button type="button" class="drag-handle" aria-describedby="drag-help">${gripIcon}</button><button type="button" class="check-button" role="checkbox">${checkIcon}</button><span class="task-text"></span>${task.priority === 'now' ? '<span class="priority-badge">NOW!</span>' : ''}<button type="button" class="menu-trigger" aria-haspopup="menu" aria-expanded="false">${dotsIcon}</button>`;
  $('.task-text', row).textContent = task.text;
  $('.drag-handle', row).setAttribute('aria-label', `Drag ${task.text}`);
  const checkbox = $('.check-button', row);
  checkbox.setAttribute('aria-label', task.completed ? `Mark ${task.text} incomplete` : `Complete ${task.text}`);
  checkbox.setAttribute('aria-checked', String(task.completed));
  $('.menu-trigger', row).setAttribute('aria-label', `Set priority for ${task.text}`);
  return row;
}

function positions() {
  return new Map([...document.querySelectorAll('.task:not(.drag-overlay):not([hidden])')].map(row => [row.dataset.taskId, row.getBoundingClientRect()]));
}

function animateRows(before) {
  if (!motion()) return;
  for (const row of document.querySelectorAll('.task:not(.drag-overlay):not([hidden])')) {
    const previous = before.get(row.dataset.taskId);
    if (!previous) continue;
    const next = row.getBoundingClientRect();
    const x = previous.left - next.left;
    const y = previous.top - next.top;
    if (Math.abs(x) + Math.abs(y) > 1) row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], { duration: motion(), easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

function render(before = new Map()) {
  const mainTasks = tasks.filter(task => task.priority !== 'later');
  const laterTasks = tasks.filter(task => task.priority === 'later');
  for (const [section, entries] of [['main', mainTasks], ['later', laterTasks]]) {
    lists[section].replaceChildren(...entries.map(rowFor));
    if (!entries.length) {
      const empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = section === 'main' ? 'No tasks' : 'No later tasks';
      lists[section].append(empty);
    }
    $(`#${section}-count`).textContent = entries.length;
  }
  const completed = tasks.filter(task => task.completed).length;
  $('#completion-summary').hidden = !completed;
  $('#completion-summary').textContent = `${completed} of ${tasks.length} complete`;
  updateSaveStatus();
  animateRows(before);
}

function updateSaveStatus() {
  const status = $('#save-status');
  const labels = {
    loading: 'Connecting…',
    saving: 'Saving…',
    saved: 'Saved to site',
    offline: syncStatus.pending ? 'Offline — changes pending' : 'Reconnecting…',
    error: 'Could not save change',
  };
  status.classList.toggle('has-error', ['offline', 'error'].includes(syncStatus.state));
  status.innerHTML = `<span class="save-dot"></span>${labels[syncStatus.state] || labels.loading}`;
}

function receiveTasks(next) {
  if (drag || settling) { deferredTasks = next; return; }
  if (JSON.stringify(next) === JSON.stringify(tasks)) return;
  const before = positions();
  const focusedButton = document.activeElement?.closest('.task button');
  const focusedId = focusedButton?.closest('.task').dataset.taskId;
  const focusedClass = focusedButton?.classList[0];
  closeMenu();
  tasks = next;
  render(before);
  if (focusedId && focusedClass) document.querySelector(`[data-task-id="${CSS.escape(focusedId)}"] .${focusedClass}`)?.focus({ preventScroll: true });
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
  const group = next.filter(task => (task.priority === 'later') === (section === 'later'));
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
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  menu.querySelector(`[data-priority="${task.priority}"]`).focus({ preventScroll: true });
}

document.addEventListener('click', event => {
  const row = event.target.closest('.task:not(.drag-overlay)');
  if (!row || drag || settling) return;
  if (event.target.closest('.check-button')) {
    const task = tasks.find(task => task.id === row.dataset.taskId);
    if (!task) return;
    closeMenu();
    change({ type: 'complete', id: task.id, completed: !task.completed }, `${task.text} ${task.completed ? 'marked incomplete' : 'completed'}.`);
    const replacement = document.querySelector(`[data-task-id="${CSS.escape(task.id)}"] .check-button`);
    replacement?.focus({ preventScroll: true });
  }
  if (event.target.closest('.menu-trigger')) {
    const trigger = $('.menu-trigger', row);
    if (menuTask === row.dataset.taskId && !menu.hidden) { closeMenu(true); return; }
    const rect = trigger.getBoundingClientRect();
    openMenu(row.dataset.taskId, trigger, rect.right - 268, rect.bottom + 6);
  }
});

document.addEventListener('contextmenu', event => {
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
    change({ type: 'priority', id, priority }, `${task.text} moved to ${priority === 'now' ? 'Now' : priority === 'later' ? 'Later' : 'Today'}.`);
    document.querySelector(`[data-task-id="${CSS.escape(id)}"] .menu-trigger`)?.focus({ preventScroll: true });
  } else if (button.id === 'delete-task') {
    change({ type: 'delete', id }, `Deleted ${task.text}.`);
    input.focus({ preventScroll: true });
  }
});

menu.addEventListener('keydown', event => {
  const buttons = [...menu.querySelectorAll('button')];
  const index = buttons.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }
  if (event.key === 'Tab') closeMenu();
});

document.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target) && !event.target.closest('.menu-trigger')) closeMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(true); if (drag) finishDrag(true); } });
window.addEventListener('resize', () => { closeMenu(); if (drag) finishDrag(true); });
window.addEventListener('scroll', () => closeMenu(), { passive: true });

function keyboardMove(event) {
  const handle = event.target.closest('.drag-handle');
  if (!handle || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || drag || settling) return;
  event.preventDefault();
  const id = handle.closest('.task').dataset.taskId;
  const task = tasks.find(task => task.id === id);
  const section = task.priority === 'later' ? 'later' : 'main';
  const group = tasks.filter(item => (item.priority === 'later') === (section === 'later'));
  let destination = section;
  let index = group.findIndex(item => item.id === id);
  if (event.key === 'ArrowRight') { destination = 'later'; index = tasks.filter(item => item.priority === 'later' && item.id !== id).length; }
  if (event.key === 'ArrowLeft') { destination = 'main'; index = tasks.filter(item => item.priority !== 'later' && item.id !== id).length; }
  if (event.key === 'ArrowUp') index--;
  if (event.key === 'ArrowDown') index++;
  if (event.key === 'Home') index = 0;
  if (event.key === 'End') index = group.length;
  change(moveAction(moveTask(tasks, id, destination, index), id, destination), `Moved ${task.text} in ${destination === 'later' ? 'Later' : 'Today'}.`);
  document.querySelector(`[data-task-id="${CSS.escape(id)}"] .drag-handle`)?.focus({ preventScroll: true });
}
document.addEventListener('keydown', keyboardMove);

document.addEventListener('pointerdown', event => {
  const row = event.target.closest('.task:not(.drag-overlay)');
  if (!row || event.button !== 0 || drag || settling) return;
  const handle = event.target.closest('.drag-handle');
  if (!handle && (event.target.closest('button') || event.pointerType === 'touch')) return;
  if (handle) event.preventDefault();
  closeMenu();
  const section = row.closest('[data-section]').dataset.section;
  drag = { id: row.dataset.taskId, row, section, index: [...lists[section].querySelectorAll('.task')].indexOf(row), startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, pointerId: event.pointerId, active: false };
  document.body.setPointerCapture(event.pointerId);
});

function beginDrag() {
  const rect = drag.row.getBoundingClientRect();
  for (const list of Object.values(lists)) list.style.minHeight = `${list.getBoundingClientRect().height}px`;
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
  lists[drag.section].classList.add('is-drop-target');
  drag.active = true;
  announce(`Dragging ${tasks.find(task => task.id === drag.id).text}.`);
  drag.scrollFrame = requestAnimationFrame(autoScroll);
}

function placePlaceholder() {
  if (!drag?.active) return;
  const section = drag.y >= $('#later-section').getBoundingClientRect().top - 10 ? 'later' : 'main';
  const candidates = [...lists[section].querySelectorAll('.task:not([hidden])')];
  let index = candidates.findIndex(row => drag.y < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2);
  if (index < 0) index = candidates.length;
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
  if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
  event.preventDefault();
  if (!drag.active) beginDrag();
  moveOverlay();
  placePlaceholder();
}, { passive: false });

function finishDrag(cancel = false) {
  if (!drag) return;
  if (!drag.active) {
    const pointerId = drag.pointerId;
    drag = null;
    if (document.body.hasPointerCapture(pointerId)) document.body.releasePointerCapture(pointerId);
    applyDeferredTasks();
    return;
  }
  const finished = drag;
  cancelAnimationFrame(finished.scrollFrame);
  const before = positions();
  if (!cancel) tasks = moveTask(tasks, finished.id, finished.section, finished.index);
  finished.placeholder.remove();
  for (const list of Object.values(lists)) {
    list.classList.remove('is-drop-target');
    list.style.minHeight = '';
  }
  drag = null;
  if (document.body.hasPointerCapture(finished.pointerId)) document.body.releasePointerCapture(finished.pointerId);
  settling = true;
  document.body.classList.remove('is-dragging');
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
    $('.drag-handle', target)?.focus({ preventScroll: true });
    settling = false;
    applyDeferredTasks();
  });
  announce(cancel ? 'Move cancelled.' : `Item moved to ${finished.section === 'later' ? 'Later' : 'Today'}.`);
}

document.addEventListener('pointerup', event => { if (event.pointerId === drag?.pointerId) finishDrag(); });
document.addEventListener('pointercancel', () => finishDrag(true));
document.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.pointerId) finishDrag(true); });
window.addEventListener('blur', () => { if (drag) finishDrag(true); });
const sync = new SharedListClient({
  onChange: receiveTasks,
  onStatus(status) { syncStatus = status; updateSaveStatus(); },
});

render();
sync.start();
