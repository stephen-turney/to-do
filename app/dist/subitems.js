export const MAX_SUBITEMS_PER_TASK = 100;
export const MAX_SUBITEM_TEXT_LENGTH = 500;

export function normalizeSubitems(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const subitems = [];
  for (const item of input) {
    if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(item.id)
      || seen.has(item.id) || typeof item.text !== 'string'
      || !item.text.trim() || item.text.trim().length > MAX_SUBITEM_TEXT_LENGTH) continue;
    seen.add(item.id);
    subitems.push({ id: item.id, text: item.text.trim(), completed: item.completed === true });
    if (subitems.length === MAX_SUBITEMS_PER_TASK) break;
  }
  return subitems;
}
