import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentPreviewKind } from '../dist/attachment-preview.js';

test('common document and image MIME types select safe preview formats', () => {
  for (const type of ['text/plain', 'text/csv', 'text/html', 'application/json', 'application/atom+xml', 'application/ld+json']) {
    assert.equal(attachmentPreviewKind({ name: 'file', type }), 'text');
  }
  for (const type of ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp']) {
    assert.equal(attachmentPreviewKind({ name: 'file', type }), 'image');
  }
  assert.equal(attachmentPreviewKind({ name: 'file', type: 'application/pdf' }), 'pdf');
});

test('generic MIME types use known file extensions without overriding explicit unsupported types', () => {
  assert.equal(attachmentPreviewKind({ name: 'REPORT.PDF', type: 'application/octet-stream' }), 'pdf');
  assert.equal(attachmentPreviewKind({ name: 'notes.txt', type: '' }), 'text');
  assert.equal(attachmentPreviewKind({ name: 'photo.JPEG', type: 'application/octet-stream' }), 'image');
  for (const file of [
    { name: 'archive.zip', type: 'application/zip' },
    { name: 'report.pdf', type: 'application/msword' },
    { name: 'unknown', type: 'application/octet-stream' },
    { name: 'photo.heic', type: 'image/heic' },
  ]) assert.equal(attachmentPreviewKind(file), null);
});
