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
}

const BUSINESS_PLACE = /apartman|apartman[ıi]|iş\s?yeri|is\s?yeri|blok|site|han|plaza|apt|avm|iş\s?merkezi|is\s?merkezi|iş\s?hanı|is\s?hani|servis|dükkan|dukkan|mağaza|magaza|market|ofis|otel|hastane|okul|residence|rezidans|iletişim|iletisim|ticaret|ticari|gıda|gida|firma|şirket|sirket|işletme|isletme|işletmesi|isletmesi|eczane|klinik/;

function normalize(value: unknown): string {
  return String(value || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

export function isUnknownAddressValue(text: string): boolean {
  return UNKNOWN_ADDRESS.test(normalize(text));
}

function mentionsBusinessPlace(text: string): boolean {
  return BUSINESS_PLACE.test(normalize(text));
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

  if (!/mahalle|mah\./.test(a)) missing.push('mahalle');
  if (!/sokak|cadde|bulvar|sok\.|cad\./.test(a)) missing.push('sokak/cadde');
  if (!BUSINESS_PLACE.test(a)) missing.push('apartman/işyeri');
  if (!/(no|numara|kap[ıi])\s*[:.]?\s*\d+/i.test(a)) missing.push('kapı no');
  if (!/(?:\bkat\b\s*[:.]?\s*[0-9a-zçğıöşü]+|[0-9]+\s*\.?\s*kat\b|\bdaire\b\s*[:.]?\s*[0-9a-zçğıöşü]+|[0-9]+\s*\.?\s*daire\b)/i.test(a)) {
    missing.push('kat/daire');
  }
  if (!city || !String(city).trim()) missing.push('il');
  if (!district || !String(district).trim()) missing.push('ilçe');

  if (!options.allowUnknown || !lastMessage) return missing;

  // İl/ilçe sipariş için zorunludur; "bilmiyorum" ile geçilemez.
  const filtered = missing.filter((part) => part === 'il' || part === 'ilçe' ? true : !unknownFor(part, lastMessage));

  // Müşteri/notlar "iş yeri / AVM / iletişim / servis" gibi bir işyeri tarifi verdiyse
  // ayrıca bina adı yazmasını zorlamayalım.
  const businessConfirmed =
    mentionsBusinessPlace(lastMessage) || mentionsBusinessPlace(String(options.businessHint || ''));
  return filtered.filter((part) => part === 'apartman/işyeri' ? !businessConfirmed : true);
}

export function addressMissingPrompt(missing: AddressMissingPart[]): string {
  if (!missing.length) return '';
  return `Adresinizde şu bilgiler eksik görünüyor: ${missing.join(', ')}. Rica etsem eksik bilgileri tamamlar mısınız?`;
}

export function addressUnknownNote(lastMessage: string): string {
  const m = normalize(lastMessage);
  const notes: string[] = [];
  if (isUnknownAddressValue(m) && /(kap[ıi]|no|numara)/.test(m)) {
    notes.push('Kapı no bilinmiyor; kurye arayacak.');
  }
  if (isUnknownAddressValue(m) && /(kat|daire)/.test(m)) {
    notes.push('Kat/daire bilinmiyor; kurye arayacak.');
  }
  return notes.join(' ');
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
