export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TASK = 10;

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export function normalizeAttachments(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const attachments = [];
  for (const file of input) {
    if (!file || !validId(file.id) || seen.has(file.id)
      || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 255
      || /[\u0000-\u001f\u007f/\\]/.test(file.name)
      || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_ATTACHMENT_BYTES
      || typeof file.type !== 'string' || file.type.length > 255
      || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(file.type)
      || typeof file.uploadedAt !== 'string' || !Number.isFinite(Date.parse(file.uploadedAt))) continue;
    seen.add(file.id);
    attachments.push({ id: file.id, name: file.name, size: file.size, type: file.type, uploadedAt: file.uploadedAt });
    if (attachments.length === MAX_ATTACHMENTS_PER_TASK) break;
  }
  return attachments;
}
