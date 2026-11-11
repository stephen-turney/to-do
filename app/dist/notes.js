export const MAX_NOTE_LENGTH = 10000;

export function normalizeNote(value) {
  if (typeof value !== 'string') return '';
  const note = value.replace(/\r\n?/g, '\n').slice(0, MAX_NOTE_LENGTH);
  return note.trim() ? note : '';
}
