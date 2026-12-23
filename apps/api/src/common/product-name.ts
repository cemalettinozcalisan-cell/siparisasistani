import { foldTr } from './text-normalize';

/** Ürün adını karşılaştırma için sadeleştirir: TR harf katlama, noktalama ve boşluk normalizasyonu. */
export function normalizeProductName(value: unknown): string {
  return foldTr(String(value ?? ''))
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PRODUCT_TOKEN_TYPOS: Record<string, string> = {
  cocuk: 'sucuk',
  cocuklar: 'sucuk',
  scuk: 'sucuk',
  sufuk: 'sucuk',
  suck: 'sucuk',
  sck: 'sucuk',
  sicak: 'sucuk',
  kangil: 'kangal',
  jangal: 'kangal',
  kanal: 'kangal',
  kangl: 'kangal',
};

/**
 * Yalnızca ürün sorgusunda kullanılır: müşteri/ASR yazım hatalarını kanonik
 * ürün kelimelerine çevirir (çocuk→sucuk, kangıl→kangal). İsim/adres gibi
 * serbest metinlere uygulanmaz.
 */
export function canonicalizeProductQuery(value: unknown): string {
  const normalized = normalizeProductName(value);
  if (!normalized) return '';
  const tokens: string[] = [];
  for (const token of normalized.split(/\s+/)) {
    const mapped = PRODUCT_TOKEN_TYPOS[token] || token;
    if (tokens.length && tokens[tokens.length - 1] === mapped) continue;
    tokens.push(mapped);
  }
  return tokens.join(' ');
}

export function parseSaleTypes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim().toUpperCase()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim().toUpperCase()).filter(Boolean);
      }
    } catch {
      /* JSON değilse ayırıcıya göre böl */
    }
    return trimmed.split(/[\/,]/).map((v) => v.trim().toUpperCase()).filter(Boolean);
  }
  return [];
}

export function normalizeProductUnit(raw: unknown): string {
  const key = foldTr(String(raw ?? '')).replace(/[^a-z]/g, '');
  if (!key) return 'KG';
  const map: Record<string, string> = {
    kg: 'KG',
    kilo: 'KG',
    kilogram: 'KG',
    kilograms: 'KG',
    gr: 'GR',
    gram: 'GR',
    grams: 'GR',
    g: 'GR',
    paket: 'PAKET',
    package: 'PAKET',
    packet: 'PAKET',
    adet: 'ADET',
    tane: 'ADET',
    piece: 'ADET',
    koli: 'KOLI',
    kasa: 'KOLI',
    tepsi: 'TEPSI',
    sap: 'SAP',
    sapi: 'SAP',
    bag: 'SAP',
    demet: 'SAP',
    kangal: 'SAP',
    palet: 'PALET',
  };
  return map[key] || key.toUpperCase();
}

/** İki ürün adı token'ı arasındaki benzerlik (0-1); yazım hatalarını tolere eder. */
export function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) return 0.9;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const next = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = next;
  }
  return prev[n];
}
