const imageTypes = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/svg+xml',
]);
const textTypes = new Set([
  'application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
  'application/yaml', 'application/x-yaml', 'application/toml',
]);
const extensionTypes = new Map([
  ['pdf', 'application/pdf'],
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'],
  ['webp', 'image/webp'], ['avif', 'image/avif'], ['bmp', 'image/bmp'], ['svg', 'image/svg+xml'],
  ...['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml', 'toml', 'html', 'htm', 'css', 'js', 'mjs']
    .map(extension => [extension, 'text/plain']),
]);

function previewType(file) {
  const type = (file.type || '').split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream') return type;
  return extensionTypes.get((file.name || '').split('.').pop().toLowerCase()) || '';
}

export function attachmentPreviewKind(file) {
  const type = previewType(file);
  if (type === 'application/pdf') return 'pdf';
  if (imageTypes.has(type)) return 'image';
  if (type.startsWith('text/') || textTypes.has(type) || /^application\/[\w.+-]+\+(?:json|xml)$/.test(type)) return 'text';
  return null;
}

let activePreview = null;
let previewId = 0;

export function openAttachmentPreview(file, path, opener) {
  const kind = attachmentPreviewKind(file);
  if (!kind) return null;
  activePreview?.close(false);
  const taskId = opener?.closest('.task')?.dataset.taskId;
  const attachmentId = opener?.dataset.attachmentId || file.id;

  const dialog = document.createElement('dialog');
  dialog.className = 'attachment-preview';
  dialog.setAttribute('aria-modal', 'true');
  const titleId = `attachment-preview-title-${++previewId}`;
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `<header class="preview-header"><h2 class="preview-title" id="${titleId}"></h2><div class="preview-actions"><a class="preview-download"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m-4-4 4 4 4-4M4 13v4h12v-4"/></svg></a><button type="button" class="preview-close" aria-label="Close preview" title="Close preview" autofocus><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button></div></header><div class="preview-body"><p class="preview-status" role="status">Loading preview…</p></div>`;
  dialog.querySelector('.preview-title').textContent = file.name;
  const download = dialog.querySelector('.preview-download');
  download.href = path;
  download.download = file.name;
  download.setAttribute('aria-label', `Download ${file.name}`);
  download.title = 'Download file';
  const body = dialog.querySelector('.preview-body');
  const status = dialog.querySelector('.preview-status');
  const controller = new AbortController();
  let objectUrl = null;
  let closed = false;
  const state = {
    close(restoreFocus = true) {
      if (closed) return;
      closed = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (dialog.open) dialog.close();
      dialog.remove();
      if (activePreview === state) activePreview = null;
      if (restoreFocus) {
        const row = taskId && document.querySelector(`.task:not(.drag-overlay)[data-task-id="${CSS.escape(taskId)}"]`);
        const currentLink = attachmentId && row?.querySelector(`.attachment-link[data-attachment-id="${CSS.escape(attachmentId)}"]`);
        const target = [opener, currentLink, row].find(element => element?.isConnected && element.getClientRects().length);
        target?.focus({ preventScroll: true });
      }
    },
  };
  activePreview = state;
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    state.close();
  });
  dialog.addEventListener('close', () => state.close());
  dialog.querySelector('.preview-close').addEventListener('click', () => state.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) state.close();
  });
  document.body.append(dialog);
  dialog.showModal();

  void (async () => {
    try {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error('The file could not be loaded. Try downloading it or open the preview again.');
      const blob = await response.blob();
      if (closed) return;
      let content;
      if (kind === 'text') {
        const text = await blob.text();
        if (closed) return;
        content = document.createElement('pre');
        content.className = 'preview-text';
        content.textContent = text;
        content.tabIndex = 0;
      } else {
        // Use a known preview MIME rather than the server's download MIME.
        objectUrl = URL.createObjectURL(new Blob([blob], { type: previewType(file) }));
        content = document.createElement(kind === 'image' ? 'img' : 'iframe');
        content.className = `preview-${kind}`;
        if (kind === 'image') {
          content.alt = file.name;
          content.addEventListener('error', () => {
            if (closed) return;
            status.textContent = 'This image could not be displayed. You can still download the file.';
            status.setAttribute('role', 'alert');
            body.replaceChildren(status);
          });
        } else content.title = `Preview of ${file.name}`;
        content.src = objectUrl;
      }
      body.replaceChildren(content);
    } catch (error) {
      if (closed || error.name === 'AbortError') return;
      status.textContent = error.message === 'Failed to fetch'
        ? 'The file could not be loaded. Check your connection and try again, or download the file.'
        : error.message;
      status.setAttribute('role', 'alert');
    }
  })();
  return dialog;
}
