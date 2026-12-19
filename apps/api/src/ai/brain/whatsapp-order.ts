import { PaymentMethod } from '@siparis/types';

export interface TextPaymentSettings {
  iban_enabled?: boolean;
  cash_on_delivery_enabled?: boolean;
  card_on_delivery_enabled?: boolean;
  payment_link_enabled?: boolean;
}

export type TextPaymentStatus =
  | 'none'
  | 'ready'
  | 'needs_group'
  | 'needs_on_delivery_method'
  | 'ambiguous_card'
  | 'disabled_link'
  | 'unavailable';

export interface TextPaymentResolution {
  status: TextPaymentStatus;
  method?: PaymentMethod;
  group?: 'on_delivery' | 'iban';
  raw?: string;
}

const normalize = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i');

const hasKapida = (text: string): boolean => /kap.?da/.test(text);
const hasKart = (text: string): boolean => /(kart|kredi|credit|card)/.test(text);
const hasNakit = (text: string): boolean => /(nakit|pe[sş]in|cash|cod)/.test(text);
const hasIban = (text: string): boolean => /(iban|havale|eft|transfer)/.test(text);
const hasLink = (text: string): boolean => /(link|online|website|web|paytr|iyzico)/.test(text);

export function resolveTextPayment(params: {
  raw?: string;
  lastMessage: string;
  group?: 'on_delivery' | 'iban';
  settings: TextPaymentSettings;
}): TextPaymentResolution {
  const user = normalize(params.lastMessage);
  const raw = normalize(params.raw);
  const settings = params.settings || {};

  // Adres içindeki "kart 3" (kat 3), "site", "no" gibi kelimeler ödeme sinyali sayılmasın.
  const addressLike = /(mahalle|mahallesi|cadde|caddesi|sokak|soka[gğ][ıi]|sokagi|apartman|apartman[ıi]|apartmani|blok|kat\b|daire|numara|no\s*\d|[ıi]l[çc]e|ilce)/.test(user);
  const explicitPaymentCue = /(kap.?da|nakit|havale|iban|eft|transfer|kredi\s*kart|kartla|kart\s*ile|karttan|link|online|paytr|iyzico|web\s*sitesi|website)/.test(user);
  if (addressLike && !explicitPaymentCue) {
    return { status: 'none', raw: params.raw };
  }

  if (hasLink(user)) {
    return { status: 'disabled_link', raw: params.raw || params.lastMessage };
  }

  if (hasKapida(user)) {
    if (hasKart(user)) {
      return settings.card_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw || params.lastMessage }
        : { status: 'ready', method: 'kapida_kart', group: 'on_delivery', raw: params.raw || params.lastMessage };
    }
    if (hasNakit(user)) {
      return settings.cash_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw || params.lastMessage }
        : { status: 'ready', method: 'cash_on_delivery', group: 'on_delivery', raw: params.raw || params.lastMessage };
    }
    return { status: 'needs_on_delivery_method', group: 'on_delivery', raw: params.raw || params.lastMessage };
  }

  if (hasIban(user)) {
    return settings.iban_enabled === false
      ? { status: 'unavailable', group: 'iban', raw: params.raw || params.lastMessage }
      : { status: 'ready', method: 'iban', group: 'iban', raw: params.raw || params.lastMessage };
  }

  if (hasNakit(user)) {
    return settings.cash_on_delivery_enabled === false
      ? { status: 'unavailable', group: 'on_delivery', raw: params.raw || params.lastMessage }
      : { status: 'ready', method: 'cash_on_delivery', group: 'on_delivery', raw: params.raw || params.lastMessage };
  }

  if (hasKart(user)) {
    if (params.group === 'on_delivery') {
      return settings.card_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw || params.lastMessage }
        : { status: 'ready', method: 'kapida_kart', group: 'on_delivery', raw: params.raw || params.lastMessage };
    }
    return { status: 'ambiguous_card', raw: params.raw || params.lastMessage };
  }

  const source = raw || user;

  if (hasKapida(source)) {
    if (hasKart(source)) {
      return settings.card_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw }
        : { status: 'ready', method: 'kapida_kart', group: 'on_delivery', raw: params.raw };
    }
    if (hasNakit(source)) {
      return settings.cash_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw }
        : { status: 'ready', method: 'cash_on_delivery', group: 'on_delivery', raw: params.raw };
    }
    return { status: 'needs_on_delivery_method', group: 'on_delivery', raw: params.raw };
  }

  if (hasIban(source)) {
    return settings.iban_enabled === false
      ? { status: 'unavailable', group: 'iban', raw: params.raw }
      : { status: 'ready', method: 'iban', group: 'iban', raw: params.raw };
  }

  if (hasNakit(source)) {
    return settings.cash_on_delivery_enabled === false
      ? { status: 'unavailable', group: 'on_delivery', raw: params.raw }
      : { status: 'ready', method: 'cash_on_delivery', group: 'on_delivery', raw: params.raw };
  }

  if (hasLink(source)) {
    return { status: 'disabled_link', raw: params.raw };
  }

  if (hasKart(source)) {
    if (params.group === 'on_delivery') {
      return settings.card_on_delivery_enabled === false
        ? { status: 'unavailable', group: 'on_delivery', raw: params.raw }
        : { status: 'ready', method: 'kapida_kart', group: 'on_delivery', raw: params.raw };
    }
    return { status: 'ambiguous_card', raw: params.raw };
  }

  return { status: 'none', raw: params.raw };
}

export function textPaymentPrompt(resolution: TextPaymentResolution): string {
  switch (resolution.status) {
    case 'disabled_link':
      return 'Link ile ödeme şu an kullanılmıyor. Havale/EFT ile mi, kapıda ödeme ile mi devam etmek istersiniz?';
    case 'needs_on_delivery_method':
      return 'Kapıda nakit mi, kredi kartı mı tercih edersiniz?';
    case 'ambiguous_card':
      return 'Kapıda kredi kartı ile mi, havale/EFT ile mi ödemek istersiniz?';
    case 'unavailable':
      return 'Seçtiğiniz ödeme yöntemi şu an kullanılamıyor. Havale/EFT veya kapıda ödeme ile devam edebiliriz.';
    case 'needs_group':
    default:
      return 'Ödemeyi havale/EFT ile mi, kapıda ödeme ile mi yapmak istersiniz?';
  }
}
