const URL_PATTERN = /^https:\/\//i;

/**
 * Paneldeki web sitesi adresini güvenli ve tutarlı biçimde normalize eder.
 * Yalnızca https:// adreslerini kabul eder; adres yoksa/geçersizse boş döner.
 */
export function normalizeWebsiteUrl(value: unknown): string {
  let raw = String(value ?? '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) {
    raw = `https://${raw.replace(/^\/+/, '')}`;
  }
  if (!URL_PATTERN.test(raw)) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
    parsed.hash = '';
    const href = parsed.toString();
    return href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}
