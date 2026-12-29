const UNKNOWN_ADDRESS = /(bilmiyorum|bilmiyorum|hatırlamıyorum|hatirlamiyorum|yok|emin değilim|emin degilim|söyleyemem|soyleyemem|kayıtlı değil|kayitli degil)/i;

export type AddressMissingPart =
  | 'mahalle'
  | 'sokak/cadde'
  | 'apartman/işyeri'
  | 'kapı no'
  | 'kat/daire'
  | 'il'
  | 'ilçe';

export interface AddressValidationOptions {
  lastMessage?: string;
  allowUnknown?: boolean;
  /** AI'nın adres notları ("İş yeri: ..." gibi); bina adı doğrulamasında kullanılır. */
  businessHint?: string;
  /** AI parsed customer.company_name veya açık işyeri niyeti. */
  businessConfirmed?: boolean;
  /** Daha once "bilmiyorum" denmis ve tekrar sorulmamasi gereken alanlar. */
  knownUnknownParts?: AddressMissingPart[];
  /** WhatsApp/metin kanalinda apartman, kapi no ve kat/daire zorunlu degil. */
  optionalBuildingDetails?: boolean;
  /** Metin kanallarinda kapi no zorunlu degil; ayrica sorulup not dusulur. */
  softDoorNumber?: boolean;
}

const BUSINESS_PLACE = /apartman|apartman[ıi]|blok|site|han|plaza|apt|avm|residence|rezidans/;
const BUSINESS_INTENT = /(iş\s?yeri|is\s?yeri|[ıi]s\s?yeri|[ıi]syeri|işyeri|dükkan|dukkan|mağaza|magaza|avm|servis|ofis|otel|iş\s?merkezi|is\s?merkezi|[ıi]s\s?merkezi|iş\s?hanı|is\s?hani|fabrika|atölye|atolye)/i;

function normalize(value: unknown): string {
  return String(value || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

/** Adres metnindeki yaygın Türkçe kısaltmaları açık biçime çevirir. */
export function expandAddressAbbreviations(address?: string): string {
  return String(address || '')
    .replace(/\b(mah|mh)\b\.?/gi, 'Mahallesi')
    .replace(/\b(sk|sok)\b\.?/gi, 'Sokak')
    .replace(/\b(cd|cad)\b\.?/gi, 'Cadde')
    .replace(/\b(blv|bul)\b\.?/gi, 'Bulvarı')
    .replace(/\b(nu|no)\b\.?/gi, 'No')
    .replace(/\bapt\b\.?/gi, 'Apartmanı')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isUnknownAddressValue(text: string): boolean {
  return UNKNOWN_ADDRESS.test(normalize(text));
}

/** Müşteri metni/notları açıkça işyerinden bahsediyor mu? */
export function isBusinessAddressText(text: string): boolean {
  return BUSINESS_INTENT.test(normalize(text));
}

function mentionsBusinessPlace(text: string): boolean {
  return isBusinessAddressText(text);
}

export function hasDoorNumber(address?: string): boolean {
  return /(no|numara|kap[ıi]|nu)\s*[:.]?\s*\d+/i.test(normalize(address));
}

export function softMissingAddressParts(
  address: string | undefined,
  options: Pick<AddressValidationOptions, 'lastMessage' | 'knownUnknownParts'> = {},
): AddressMissingPart[] {
  if (!normalize(address) || hasDoorNumber(address)) return [];
  const lastMessage = normalize(options.lastMessage || '');
  const knownUnknown = new Set(options.knownUnknownParts || []);
  if (knownUnknown.has('kapı no') || (lastMessage && unknownFor('kapı no', lastMessage))) return [];
  return ['kapı no'];
}

function unknownFor(missing: AddressMissingPart, lastMessage: string): boolean {
  if (!isUnknownAddressValue(lastMessage)) return false;
  const m = normalize(lastMessage);
  if (missing === 'kapı no') return /(kap[ıi]|no|numara)/.test(m);
  if (missing === 'kat/daire') return /(kat|daire|katta|dairede)/.test(m);
  if (missing === 'apartman/işyeri') return /(apartman|işyeri|isyeri|site|blok)/.test(m);
  if (missing === 'mahalle') return /mahalle/.test(m);
  if (missing === 'sokak/cadde') return /(sokak|cadde|bulvar)/.test(m);
  if (missing === 'il') return /\bil\b|şehir|sehir/.test(m);
  if (missing === 'ilçe') return /il[çc]e/.test(m);
  return false;
}

export function unknownAddressPartsFromMessage(text: string): AddressMissingPart[] {
  const message = normalize(text);
  if (!isUnknownAddressValue(message)) return [];
  const parts: AddressMissingPart[] = ['apartman/işyeri', 'kapı no', 'kat/daire', 'mahalle', 'sokak/cadde'];
  return parts.filter((part) => unknownFor(part, message));
}

/**
 * Yalın "bilmiyorum/hatırlamıyorum" cevabını, son asistan mesajının sorduğu
 * adres alanıyla eşleştirir. Örn. "Kapı no?" sorusuna "Bilmiyorum" denirse
 * kapı no bilinmiyor kabul edilir; aynı soru tekrar sorulmaz.
 */
export function unknownAddressPartsFromContext(
  text: string,
  lastAssistant?: string,
): AddressMissingPart[] {
  const direct = unknownAddressPartsFromMessage(text);
  if (direct.length || !isUnknownAddressValue(text)) return direct;

  const assistant = normalize(lastAssistant || '');
  if (!assistant) return [];

  const parts: AddressMissingPart[] = [];
  if (/kap[ıi].{0,20}(no|numara)|kap[ıi]\s*no/.test(assistant)) parts.push('kapı no');
  if (/(kat|daire)/.test(assistant)) parts.push('kat/daire');
  if (/(apartman|işyeri|isyeri|site|blok)/.test(assistant)) parts.push('apartman/işyeri');
  return parts;
}

/**
 * Adres metninde eksik görünen bileşenleri döndürür.
 * Kapı no/kat daire gibi alanlar müşteri bilmiyorsa kabul edilebilir; bu durumda
 * son mesajdaki "bilmiyorum" ifadesi ilgili alanı eksik listesinden çıkarır.
 */
export function missingAddressParts(
  address: string,
  city?: string,
  district?: string,
  options: AddressValidationOptions = {},
): AddressMissingPart[] {
  const a = normalize(address);
  const lastMessage = normalize(options.lastMessage || '');
  const missing: AddressMissingPart[] = [];

  if (!/(mahalle|mah\.|mh\.|\bmah\b|\bmh\b)/i.test(a)) missing.push('mahalle');
  if (!/(sokak|cadde|bulvar|sok\.|cad\.|bul\.|\bsk\b|\bsok\b|\bcd\b|\bcad\b|\bblv\b|\bbul\b)/i.test(a)) missing.push('sokak/cadde');
  if (!options.optionalBuildingDetails) {
  if (!BUSINESS_PLACE.test(a)) missing.push('apartman/işyeri');
  if (!options.softDoorNumber && !hasDoorNumber(a)) missing.push('kapı no');
  if (!/(?:\bkat\b\s*[:.]?\s*[0-9a-zçğıöşü]+|[0-9]+\s*\.?\s*kat\b|\bdaire\b\s*[:.]?\s*[0-9a-zçğıöşü]+|[0-9]+\s*\.?\s*daire\b)/i.test(a)) {
    missing.push('kat/daire');
  }
  }
  if (!city || !String(city).trim()) missing.push('il');
  if (!district || !String(district).trim()) missing.push('ilçe');

  if (!options.allowUnknown) return missing;

  // İl/ilçe sipariş için zorunludur; "bilmiyorum" ile geçilemez.
  const knownUnknown = new Set(options.knownUnknownParts || []);
  const filtered = missing.filter((part) => {
    if (part === 'il' || part === 'ilçe') return true;
    if (knownUnknown.has(part)) return false;
    return !lastMessage || !unknownFor(part, lastMessage);
  });

  // Müşteri/notlar/AI açıkça işyeri dediyse bina adı ve kat/daire zorunlu değil.
  const businessConfirmed =
    options.businessConfirmed === true ||
    mentionsBusinessPlace(lastMessage) ||
    mentionsBusinessPlace(String(options.businessHint || ''));
  return filtered.filter((part) => {
    if (!businessConfirmed) return true;
    return part !== 'apartman/işyeri' && part !== 'kat/daire';
  });
}

export function addressMissingPrompt(missing: AddressMissingPart[]): string {
  if (!missing.length) return '';
  return `Adresinizde şu bilgiler eksik görünüyor: ${missing.join(', ')}. Rica etsem eksik bilgileri tamamlar mısınız?`;
}

export function addressUnknownNote(lastMessage: string, lastAssistant?: string): string {
  const parts = unknownAddressPartsFromContext(lastMessage, lastAssistant);
  const notes: string[] = [];
  if (parts.includes('kapı no')) {
    notes.push('Kapı no bilinmiyor; kurye arayacak.');
  }
  if (parts.includes('kat/daire')) {
    notes.push('Kat/daire bilinmiyor; kurye arayacak.');
  }
  return notes.join(' ');
}

export function formatTrLocationName(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase('tr-TR') + word.slice(1))
    .join(' ');
}

/** Adres + ilçe + ili, aynı bilgiyi tekrar etmeden birleştirir. */
export function formatAddressWithLocation(address?: string, district?: string, city?: string): string {
  const base = String(address || '').trim();
  const lower = base.toLocaleLowerCase('tr-TR');
  const extras = [district, city]
    .map((v) => String(v || '').trim())
    .filter((v) => v && !lower.includes(v.toLocaleLowerCase('tr-TR')));
  return [base, ...extras].filter(Boolean).join(', ');
}
