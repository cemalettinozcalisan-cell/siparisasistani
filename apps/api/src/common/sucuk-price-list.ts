import { normalizeProductName, parseSaleTypes } from './product-name';

type ProductRow = Record<string, unknown>;

function hasSapWord(value: string): boolean {
  return /(^|[^a-z])sap([^a-z]|$)/.test(value);
}

function hasSapSucukPhrase(value: string): boolean {
  return /(^|[^a-z])sap\s+sucuk([^a-z]|$)/.test(value);
}

/** Panelde SAP sucuk olarak tanımlı ürün mü? (kategori/ad/kural/satış tipi) */
export function isSapProductRow(row: ProductRow): boolean {
  const saleTypes = parseSaleTypes(row['sale_types']);
  const name = normalizeProductName(row['product_name']);
  const category = normalizeProductName(row['category']);
  const rules = normalizeProductName(row['ai_rules']);
  return saleTypes.includes('SAP')
    || hasSapWord(category)
    || hasSapWord(name)
    || hasSapSucukPhrase(rules);
}

export function isSucukProductRow(row: ProductRow): boolean {
  const name = normalizeProductName(row['product_name']);
  const category = normalizeProductName(row['category']);
  return name.includes('sucuk') || category.includes('sucuk');
}

/** Genel sucuk fiyat listesi: yalnızca KG satılan, SAP olmayan sucuklar. */
export function isKgSucukRow(row: ProductRow): boolean {
  if (!isSucukProductRow(row)) return false;
  if (isSapProductRow(row)) return false;
  const saleTypes = parseSaleTypes(row['sale_types']);
  if (saleTypes.length) return saleTypes.includes('KG');
  return String(row['unit'] || 'KG').toUpperCase() === 'KG';
}

export function kgSucukRows(rows: ProductRow[]): ProductRow[] {
  return rows.filter(isKgSucukRow);
}

export function sapSucukRows(rows: ProductRow[]): ProductRow[] {
  return rows.filter(isSapProductRow);
}

function formatPrice(value: unknown): string {
  return Number(value || 0).toLocaleString('tr-TR');
}

function saleUnit(row: ProductRow, fallback = 'PAKET'): string {
  const saleTypes = parseSaleTypes(row['sale_types']);
  if (saleTypes.includes('PAKET')) return 'paket';
  if (saleTypes.includes('SAP')) return 'sap';
  if (saleTypes.includes('KG')) return 'kg';
  if (saleTypes.includes('ADET')) return 'adet';
  return String(row['unit'] || fallback).toLocaleLowerCase('tr-TR');
}

export function kgSucukLine(row: ProductRow): string {
  return `${String(row['product_name'] || '').trim()}: ${formatPrice(row['price'])} TL/kg`;
}

export function sapSucukLine(row: ProductRow): string {
  return `${String(row['product_name'] || '').trim()}: ${formatPrice(row['price'])} TL/${saleUnit(row)}`;
}

export function formatKgSucukPriceList(rows: ProductRow[]): string {
  const items = kgSucukRows(rows);
  if (!items.length) return '';
  return [
    'Tabii hemen yardımcı olayım efendim, kilogram olarak satılan sucuk çeşitlerimizin fiyatları şöyle:',
    ...items.map(kgSucukLine),
    'Ayrıca sap(adet) olarak satılan sucuk seçeneklerimizi de paylaşabilirim isterseniz.',
    'Buyurun, sizi dinliyorum. Hangisini tercih edersiniz?',
  ].join('\n');
}

export function formatSapSucukPriceList(rows: ProductRow[]): string {
  const items = sapSucukRows(rows);
  if (!items.length) return '';
  return [
    'Tabii efendim, sap(adet/kangal) olarak satılan sucuk seçeneklerimiz ise şöyle:',
    ...items.map(sapSucukLine),
    'Sap(adet/kangal) olarak satılan sucukların gramajı değişkenlik gösterebiliyor; isterseniz kilogram olarak da alabilirsiniz, Hangisini tercih edersiniz?',
  ].join('\n');
}

export function productGram(row: ProductRow): number {
  const avg = Number(row['avg_weight_gr'] || 0);
  if (avg > 0) return avg;
  const match = String(row['product_name'] || '').match(/(\d+(?:[.,]\d+)?)\s*(?:gr|gram)\b/i);
  if (!match) return 0;
  return Number(match[1].replace(',', '.')) || 0;
}

export function formatSapGramOptions(rows: ProductRow[]): string {
  const items = sapSucukRows(rows)
    .map((row) => ({ row, gram: productGram(row) }))
    .filter((item) => item.gram > 0);
  if (!items.length) return '';
  const seen = new Set<string>();
  const options: string[] = [];
  for (const { row, gram } of items) {
    const key = `${gram}`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(`${gram} gr (${formatPrice(row['price'])} TL)`);
  }
  return options.join(', ');
}

export function kgSucukVariantNames(rows: ProductRow[]): string[] {
  return kgSucukRows(rows)
    .map((row) => String(row['product_name'] || '').trim())
    .filter(Boolean);
}
