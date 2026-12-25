import { formatAddressWithLocation } from './address';

type GroupPayload = Record<string, unknown>;

const ORDER_NUMBER_PREFIX = /^\s*#?/;

function normalizeOrderNumber(value: unknown): string {
  return String(value ?? '').replace(ORDER_NUMBER_PREFIX, '').trim();
}

function formatAmount(value: unknown): string {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  return n.toLocaleString('tr-TR');
}

function formatMoney(value: unknown): string {
  const amount = formatAmount(value);
  return amount ? `${amount} TL` : '';
}

function formatItems(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((item) => {
      if (!item || typeof item !== 'object') return '';
      const x = item as Record<string, unknown>;
      const name = String(x.product_name ?? x.name ?? x.productName ?? '').trim();
      if (!name) return '';
      const qty = Number(x.quantity || 0);
      const unit = String(x.unit ?? '').trim().toUpperCase();
      const qtyText = Number.isFinite(qty) && qty > 0
        ? qty.toLocaleString('tr-TR')
        : '';
      return [qtyText, unit, name].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join(', ');
}

function formatCustomerNote(value: unknown): string {
  const note = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!note) return '';
  const shortened = note.length > 300 ? `${note.slice(0, 300).trimEnd()}…` : note;
  return `Müşteri Notu: ${shortened}`;
}

export function formatGroupPayment(method?: unknown, status?: unknown): string {
  const raw = String(method ?? '').trim().toLowerCase();
  const st = String(status ?? '').trim().toLowerCase();
  if (!raw) return '';
  const paid = ['paid', 'dekont_alindi', 'odendi', 'ödendi', 'tamamlandi', 'tamamlandı'].includes(st);

  if (raw === 'iban' || raw.includes('havale') || raw.includes('eft') || raw.includes('transfer')) {
    return `Havale/EFT - ${paid ? 'Ödeme Alındı' : 'Ödeme Bekliyor'}`;
  }
  if (raw === 'kapida_kart' || (raw.includes('kapida') && raw.includes('kart')) || raw.includes('kredi')) {
    return 'Kredi Kartı - Kapıda Ödeme';
  }
  if (raw === 'cash_on_delivery' || raw === 'cod' || raw.includes('nakit')) {
    return 'Nakit - Kapıda Ödeme';
  }
  if (raw === 'website' || raw === 'paytr' || raw === 'iyzico' || raw.includes('online')) {
    return `Online Ödeme - ${paid ? 'Ödeme Alındı' : 'Ödeme Bekliyor'}`;
  }
  return raw;
}

export function formatGroupChannel(channel?: unknown): string {
  const raw = String(channel ?? '').trim().toLowerCase();
  const labels: Record<string, string> = {
    whatsapp: 'WhatsApp',
    instagram: 'Instagram',
    phone: 'Telefon',
    telefon: 'Telefon',
    sms: 'SMS',
    web: 'Web',
    website: 'Web',
  };
  return labels[raw] || (raw ? String(channel).trim() : '');
}

function buildOrderGroupMessage(p: GroupPayload): string {
  const orderNumber = normalizeOrderNumber(p.orderNumber);
  const address = formatAddressWithLocation(
    String(p.address ?? ''),
    String(p.district ?? ''),
    String(p.city ?? ''),
  );
  const channel = formatGroupChannel(p.channel ?? p.source);
  const payment = formatGroupPayment(p.paymentMethod, p.paymentStatus);
  const parts = [
    'Yeni Sipariş',
    orderNumber ? `#${orderNumber}` : '',
    String(p.customerName ?? '').trim(),
    formatItems(p.items),
    formatMoney(p.totalPrice),
    address ? `Adres: ${address}` : '',
    channel ? `Sipariş Kanalı: ${channel}` : '',
    formatCustomerNote(p.notes ?? p.customerNote),
    payment ? `Ödeme Yöntemi: ${payment}` : '',
  ];
  return parts.filter(Boolean).join(' - ');
}

function buildPaymentConfirmedGroupMessage(p: GroupPayload): string {
  const orderNumber = normalizeOrderNumber(p.orderNumber);
  const customerName = String(p.customerName ?? '').trim();
  const amount = formatAmount(p.totalPrice);
  const title = 'Ödeme Bilgisi :';
  if (orderNumber && customerName) {
    const amountPart = amount ? `, ${amount} TL tutarındaki` : '';
    return `${title} #${orderNumber} numaralı ${customerName} adına verilen${amountPart} sipariş ödemesi tamamlandı, lütfen kontrol ediniz.`;
  }
  if (orderNumber) {
    const amountPart = amount ? `, ${amount} TL tutarındaki` : '';
    return `${title} #${orderNumber} numaralı${amountPart} sipariş ödemesi tamamlandı, lütfen kontrol ediniz.`;
  }
  return `${title} ${amount ? `${amount} TL tutarındaki ` : ''}sipariş ödemesi tamamlandı, lütfen kontrol ediniz.`;
}

function buildRequestOrComplaintMessage(kind: 'request' | 'complaint' | 'human', p: GroupPayload): string {
  const ticketNumber = normalizeOrderNumber(p.ticketNumber);
  const customerName = String(p.customerName ?? '').trim();
  const description = String(p.description ?? '').replace(/\s+/g, ' ').trim();
  const label = kind === 'request'
    ? 'Yeni Talep/İstek'
    : kind === 'complaint'
      ? 'Yeni Şikayet'
      : 'İnsan Desteği Gerekli';
  return [label, ticketNumber ? `#${ticketNumber}` : '', customerName, description].filter(Boolean).join(' - ');
}

export function buildGroupMessage(eventType: string, payload: GroupPayload): string | null {
  const type = String(eventType || '').toUpperCase();
  if (type === 'ORDER_CREATED') return buildOrderGroupMessage(payload);
  if (type === 'ORDER_PAYMENT_CONFIRMED') return buildPaymentConfirmedGroupMessage(payload);

  const kindRaw = String(payload.notificationKind ?? '').toLowerCase();
  const isRequest = payload.isRequest === true || kindRaw === 'request' || type === 'REQUEST_CREATED';
  if (type === 'REQUEST_CREATED') return buildRequestOrComplaintMessage('request', payload);
  if (type === 'COMPLAINT_CREATED') return buildRequestOrComplaintMessage('complaint', payload);
  if (type === 'HUMAN_REQUIRED') {
    if (isRequest) return buildRequestOrComplaintMessage('request', payload);
    if (kindRaw === 'complaint') return buildRequestOrComplaintMessage('complaint', payload);
    if (String(payload.entityType ?? '').toLowerCase() === 'complaint') {
      return buildRequestOrComplaintMessage('complaint', payload);
    }
    return buildRequestOrComplaintMessage('human', payload);
  }
  if (type === 'CALLBACK_REQUIRED') return buildRequestOrComplaintMessage('human', payload);
  return null;
}
