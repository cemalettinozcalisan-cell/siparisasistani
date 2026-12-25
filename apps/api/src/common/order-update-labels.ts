export const ORDER_FIELD_LABELS: Record<string, string> = {
  customer_name: 'Müşteri adı',
  customer_phone: 'Telefon',
  customer_city: 'İl',
  customer_district: 'İlçe',
  customer_address: 'Adres',
  customer_company: 'Firma',
  customer_identity: 'Vergi/TCKN',
  customer_tax_office: 'Vergi dairesi',
  customer_note: 'Müşteri notu',
  customer_birthday: 'Doğum günü',
  payment_method: 'Ödeme yöntemi',
  payment_status: 'Ödeme durumu',
  items: 'Ürünler',
  status: 'Sipariş durumu',
  total_price: 'Toplam',
  cargo_company: 'Kargo firması',
  cargo_status: 'Kargo durumu',
  tracking_number: 'Takip numarası',
  notes: 'Notlar',
};

export function humanizeOrderField(key: string): string {
  return ORDER_FIELD_LABELS[String(key || '').trim()] || 'Sipariş bilgisi';
}

export function humanizeOrderFields(keys: string[]): string[] {
  const labels = keys.map(humanizeOrderField);
  return Array.from(new Set(labels));
}

export function humanizeOrderUpdateSummary(text: string): string {
  let out = String(text || '');
  for (const [key, label] of Object.entries(ORDER_FIELD_LABELS)) {
    if (!out.includes(key)) continue;
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'g'), label);
  }
  return out;
}
