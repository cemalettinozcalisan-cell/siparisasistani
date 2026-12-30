const EMPTY_LIKE = new Set(['null', 'undefined', 'none', 'nil', '-']);

export function cleanOptionalText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text) return '';
  return EMPTY_LIKE.has(text.toLocaleLowerCase('tr-TR')) ? '' : text;
}

export function cleanOptionalOrNull(value: unknown): string | null {
  return cleanOptionalText(value) || null;
}
