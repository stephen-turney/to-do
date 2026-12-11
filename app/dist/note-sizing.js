const storagePrefix = 'to-do.note-height.v1.';
const heights = new Map();

function rememberHeight(id, height) {
  if (heights.get(id) === height) return;
  if (height === undefined) heights.delete(id);
  else heights.set(id, height);
  try {
    if (height === undefined) localStorage.removeItem(storagePrefix + id);
    else localStorage.setItem(storagePrefix + id, String(height));
  }
  catch { /* Keep the chosen size in this tab when storage is unavailable. */ }
}

function updateControls(input) {
  const height = parseFloat(input.style.height);
  const custom = Number.isFinite(height);
  rememberHeight(input.closest('.task').dataset.taskId, custom ? height : undefined);
  if (!input.clientHeight) return;
  const controls = input.closest('.task-note').querySelector('.note-size-controls');
  controls.hidden = !custom && input.scrollHeight <= input.clientHeight;
  controls.querySelector('.note-shorter').disabled = !custom || input.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(input).minHeight));
}

const observer = new ResizeObserver(entries => {
  for (const { target } of entries) if (target.isConnected) updateControls(target);
});

// A list render replaces all the editors, including ones the browser just resized.
export function beforeNoteRender(tasks, drafts) {
  observer.disconnect();
  const remaining = new Set(tasks.filter(task => task.note || drafts.has(task.id)).map(task => task.id));
  for (const input of document.querySelectorAll('.task-list .note-input[style]')) {
    const id = input.closest('.task').dataset.taskId;
    const height = parseFloat(input.style.height);
    if (remaining.has(id) && Number.isFinite(height)) rememberHeight(id, height);
  }
  for (const id of heights.keys()) if (!remaining.has(id)) rememberHeight(id, undefined);
}

export function addNoteSizeControls(task, input, header) {
  if (!heights.has(task.id)) {
    try {
      const saved = Number(localStorage.getItem(storagePrefix + task.id));
      if (Number.isFinite(saved) && saved > 0) heights.set(task.id, saved);
    } catch { /* The default size works without browser storage. */ }
  }
  const height = heights.get(task.id);
  if (height !== undefined) input.style.height = `${height}px`;
  const controls = document.createElement('div');
  controls.className = 'note-size-controls';
  controls.hidden = true;
  controls.innerHTML = '<span>Height</span><button type="button" class="note-shorter">−</button><button type="button" class="note-taller">+</button>';
  for (const button of controls.querySelectorAll('button')) {
    const taller = button.classList.contains('note-taller');
    button.title = taller ? 'Increase note height' : 'Decrease note height';
    button.setAttribute('aria-label', `${button.title} for ${task.text}`);
    button.addEventListener('click', () => {
      const style = getComputedStyle(input);
      const step = Math.round(input.rows * parseFloat(style.lineHeight));
      const next = input.offsetHeight + (taller ? step : -step);
      input.style.height = next > Math.ceil(parseFloat(style.minHeight)) ? `${next}px` : '';
      updateControls(input);
    });
  }
  header.querySelector('.note-toggle').after(controls);
  input.addEventListener('input', () => updateControls(input));
  observer.observe(input);
}
