import { MAX_SUBITEMS_PER_TASK, MAX_SUBITEM_TEXT_LENGTH } from './subitems.js';

const $ = (selector, parent = document) => parent?.querySelector(selector);
const svg = paths => `<svg viewBox="0 0 20 20" aria-hidden="true">${paths}</svg>`;
const checklistIcon = svg('<path d="m3 5 1.5 1.5L7 3.5M10 5h7M3 11h4M10 11h7M5 15v4M3 17h4M10 17h7"/>');
const checkIcon = svg('<path d="m5 10 3.2 3.2L15 6.5"/>');
const cancelIcon = svg('<path d="m6 6 8 8M14 6l-8 8"/>');
const trashIcon = svg('<path d="M3 5h14M8 2h4l1 3M5 5l1 12h8l1-12M8 8v6M12 8v6"/>');
const gripIcon = svg('<path d="M7 5h.01M13 5h.01M7 10h.01M13 10h.01M7 15h.01M13 15h.01" stroke-width="3"/>');

export function createSubitemUI({ getTasks, render, change, focusTask, closeMenu, isBusy }) {
  const drafts = new Map();
  const taskFor = id => getTasks().find(task => task.id === id);
  const rowFor = id => $(`.task:not(.drag-overlay)[data-task-id="${CSS.escape(id)}"]`);

  function focusInput(id, select = false) {
    const input = $('.subitem-input', rowFor(id));
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: 'nearest' });
    if (select) input?.select();
  }

  function open(id, subitemId = null) {
    const task = taskFor(id);
    const item = task?.subitems?.find(item => item.id === subitemId);
    if (!task || isBusy() || (subitemId && !item)
      || (!subitemId && (task.subitems?.length || 0) >= MAX_SUBITEMS_PER_TASK)) return;
    closeMenu();
    if (drafts.get(id)?.subitemId !== subitemId) drafts.set(id, { subitemId, text: item?.text || '' });
    render();
    focusInput(id, Boolean(subitemId));
  }

  function cancel(id) {
    const subitemId = drafts.get(id)?.subitemId;
    drafts.delete(id);
    render();
    focusTask(id, subitemId ? 'subitem-text' : 'subitem-button', subitemId);
  }

  function save(id) {
    const task = taskFor(id);
    const draft = drafts.get(id);
    if (!task || !draft) return;
    const text = draft.text.trim();
    if (!text) {
      const input = $('.subitem-input', rowFor(id));
      input?.setCustomValidity('Enter sub-item text.');
      input?.reportValidity();
      return;
    }
    if (draft.subitemId) {
      drafts.delete(id);
      change({ type: 'subitem-text', id, subitemId: draft.subitemId, text }, `Updated sub-item ${text}.`);
      // Saving unchanged text does not trigger a shared-state render.
      if ($('.subitem-input', rowFor(id))) render();
      focusTask(id, 'subitem-text', draft.subitemId);
    } else {
      if ((task.subitems?.length || 0) >= MAX_SUBITEMS_PER_TASK) return;
      const subitem = { id: crypto.randomUUID(), text };
      const atLimit = (task.subitems?.length || 0) + 1 >= MAX_SUBITEMS_PER_TASK;
      if (atLimit) drafts.delete(id);
      else drafts.set(id, { subitemId: null, text: '' });
      change({ type: 'subitem-add', id, subitem }, `Added ${text} to ${task.text}.`);
      if (atLimit) focusTask(id, 'subitem-text', subitem.id);
      else focusInput(id);
    }
  }

  function formFor(task, draft) {
    const form = document.createElement('form');
    form.className = 'subitem-form';
    form.innerHTML = `<input class="subitem-input" required maxlength="${MAX_SUBITEM_TEXT_LENGTH}" enterkeyhint="done" autocomplete="off"><button type="submit" class="subitem-save" aria-label="Save sub-item" title="Save sub-item">${checkIcon}</button><button type="button" class="subitem-cancel" aria-label="Cancel sub-item" title="Cancel">${cancelIcon}</button>`;
    const input = $('.subitem-input', form);
    input.setAttribute('aria-label', `${draft.subitemId ? 'Sub-item text' : 'New sub-item'} for ${task.text}`);
    input.placeholder = 'New sub-item';
    input.value = draft.text;
    $('.subitem-save', form).disabled = !draft.subitemId && (task.subitems?.length || 0) >= MAX_SUBITEMS_PER_TASK;
    return form;
  }

  function decorate(row, task) {
    const items = task.subitems || [];
    const draft = drafts.get(task.id);
    const atLimit = items.length >= MAX_SUBITEMS_PER_TASK;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'subitem-button';
    trigger.innerHTML = checklistIcon;
    trigger.setAttribute('aria-label', `Add sub-item to ${task.text}`);
    trigger.title = atLimit ? `Up to ${MAX_SUBITEMS_PER_TASK} sub-items per task` : 'Add sub-item';
    trigger.disabled = atLimit;
    $('.note-button', row).before(trigger);
    if (!items.length && !draft) return;
    row.classList.add('has-subitems');
    const group = document.createElement('div');
    group.className = 'task-subitems';
    if (items.length) {
      const heading = document.createElement('div');
      heading.className = 'subitems-heading';
      const label = document.createElement('span');
      label.textContent = 'Sub-items';
      const progress = document.createElement('span');
      progress.className = 'subitems-progress';
      progress.textContent = `${items.filter(item => item.completed).length} of ${items.length} complete`;
      heading.append(label, progress);
      group.append(heading);
    }
    const list = document.createElement('ul');
    list.className = 'subitem-list';
    list.setAttribute('aria-label', `Sub-items for ${task.text}`);
    for (const item of items) {
      const child = document.createElement('li');
      child.className = `subitem${item.completed ? ' is-complete' : ''}`;
      child.dataset.subitemId = item.id;
      if (items.length > 1) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'subitem-handle';
        handle.innerHTML = gripIcon;
        handle.setAttribute('aria-label', `Reorder sub-item ${item.text}`);
        handle.setAttribute('aria-describedby', 'subitem-drag-help');
        handle.title = 'Drag to reorder, or use the Up and Down arrow keys';
        child.append(handle);
      }
      const checkbox = document.createElement('button');
      checkbox.type = 'button';
      checkbox.className = 'subitem-check';
      checkbox.setAttribute('role', 'checkbox');
      checkbox.setAttribute('aria-checked', String(item.completed));
      checkbox.setAttribute('aria-label', item.completed ? `Mark sub-item ${item.text} incomplete` : `Complete sub-item ${item.text}`);
      checkbox.innerHTML = checkIcon;
      child.append(checkbox);
      if (draft?.subitemId === item.id) child.append(formFor(task, draft));
      else {
        const text = document.createElement('button');
        text.type = 'button';
        text.className = 'subitem-text';
        text.textContent = item.text;
        text.setAttribute('aria-label', `Edit sub-item ${item.text}`);
        text.title = 'Edit sub-item';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'subitem-delete';
        remove.innerHTML = trashIcon;
        remove.setAttribute('aria-label', `Delete sub-item ${item.text}`);
        remove.title = 'Delete sub-item';
        child.append(text, remove);
      }
      list.append(child);
    }
    group.append(list);
    if (draft && !draft.subitemId) {
      group.append(formFor(task, draft));
      if (atLimit) {
        const limit = document.createElement('p');
        limit.className = 'subitem-limit';
        limit.setAttribute('role', 'status');
        limit.textContent = 'Delete a sub-item to add another.';
        group.append(limit);
      }
    }
    else if (!atLimit) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'subitem-add';
      add.textContent = '+ Add sub-item';
      add.setAttribute('aria-label', `Add another sub-item to ${task.text}`);
      group.append(add);
    }
    $('.task-header', row).after(group);
  }

  function prune() {
    for (const [id, draft] of drafts) {
      const task = taskFor(id);
      if (!task || (draft.subitemId && !task.subitems?.some(item => item.id === draft.subitemId))) drafts.delete(id);
    }
  }

  function move(id, subitemId, index) {
    const items = taskFor(id)?.subitems || [];
    const from = items.findIndex(item => item.id === subitemId);
    if (from < 0 || index === from || index < 0 || index >= items.length) return;
    const siblings = items.filter(item => item.id !== subitemId);
    const action = { type: 'subitem-move', id, subitemId,
      beforeId: siblings[index]?.id ?? null, afterId: siblings[index - 1]?.id ?? null };
    change(action, `Moved ${items[from].text} to position ${index + 1} of ${items.length}.`);
  }

  document.addEventListener('input', event => {
    if (!event.target.matches('.subitem-input')) return;
    const draft = drafts.get(event.target.closest('.task').dataset.taskId);
    if (draft) draft.text = event.target.value;
    event.target.setCustomValidity('');
  });

  document.addEventListener('submit', event => {
    if (!event.target.matches('.subitem-form')) return;
    event.preventDefault();
    if (!isBusy()) save(event.target.closest('.task').dataset.taskId);
  });

  document.addEventListener('click', event => {
    const row = event.target.closest('.task:not(.drag-overlay)');
    if (!row || isBusy()) return;
    const id = row.dataset.taskId;
    if (event.target.closest('.subitem-button, .subitem-add')) { open(id); return; }
    if (event.target.closest('.subitem-cancel')) { cancel(id); return; }
    const child = event.target.closest('.subitem');
    if (!child) return;
    const subitemId = child.dataset.subitemId;
    if (event.target.closest('.subitem-text')) { open(id, subitemId); return; }
    if (event.target.closest('.subitem-check')) {
      const item = taskFor(id)?.subitems?.find(item => item.id === subitemId);
      if (!item) return;
      change({ type: 'subitem-complete', id, subitemId, completed: !item.completed }, `${item.text} ${item.completed ? 'marked incomplete' : 'completed'}.`);
      focusTask(id, 'subitem-check', subitemId);
    } else if (event.target.closest('.subitem-delete')) {
      const items = taskFor(id)?.subitems || [];
      const index = items.findIndex(item => item.id === subitemId);
      const next = items[index + 1] || items[index - 1];
      change({ type: 'subitem-delete', id, subitemId }, 'Deleted sub-item.');
      focusTask(id, next ? 'subitem-text' : 'subitem-button', next?.id);
    }
  });

  document.addEventListener('keydown', event => {
    if (event.target.matches('.subitem-handle') && !isBusy()) {
      const child = event.target.closest('.subitem');
      const id = child.closest('.task').dataset.taskId;
      const siblings = [...child.parentElement.children];
      const index = siblings.indexOf(child);
      const destinations = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: siblings.length - 1 };
      if (Object.hasOwn(destinations, event.key)) {
        event.preventDefault();
        move(id, child.dataset.subitemId, destinations[event.key]);
        document.activeElement?.closest('.subitem')?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (event.key !== 'Escape' || !event.target.closest('.subitem-form') || isBusy()) return;
    event.preventDefault();
    cancel(event.target.closest('.task').dataset.taskId);
  });

  return { decorate, open, prune, move };
}
