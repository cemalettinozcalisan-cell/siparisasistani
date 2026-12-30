import { Injectable } from '@nestjs/common';

const CARGO_LABELS: Record<string, string> = {
  yurtici: 'Yurtiçi Kargo',
  mng: 'MNG Kargo',
  aras: 'Aras Kargo',
  surat: 'Sürat Kargo',
  ptt: 'PTT Kargo',
  dhl: 'DHL',
  mock: 'Test Kargo (Sandbox)',
};

function tenantDisplayName(order: Record<string, unknown>): string {
  return String(order.tenant_name || '').trim() || 'SiparişAsistanı';
}

function cargoDisplayName(value: unknown): string {
  const key = String(value || '').trim().toLowerCase();
  return CARGO_LABELS[key] || String(value || '').trim();
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function calculateTotals(order: Record<string, unknown>, items: Record<string, unknown>[]) {
  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0),
    0,
  );
  const orderTotal = Number(order.total_price || 0);
  const total = orderTotal > 0 ? orderTotal : subtotal;
  const shipping = Math.max(0, total - subtotal);
  return { subtotal, shipping, total };
}

@Injectable()
export class PrintFormatService {
  generateThermal(order: Record<string, unknown>, items: Record<string, unknown>[]) {
    const source = String(order.source || 'PHONE');
    const sourceMap: Record<string, string> = {
      PHONE: '📞 TELEFON AI', WHATSAPP: '💬 WHATSAPP', INSTAGRAM: '📸 INSTAGRAM',
      WEBSITE: '🌐 WEB SİTESİ', MANUAL: '🏪 MANUEL', WHOLESALE: '📦 TOPLAN', SMS: '📲 SMS',
    };
    const tenantName = tenantDisplayName(order);
    const cargoName = cargoDisplayName(order.cargo_company);
    const trackingNumber = String(order.tracking_number || '').trim();
    const lines: string[] = [
      '════════════════════════════',
      `  ${tenantName}`,
      '════════════════════════════',
      '',
      `${sourceMap[source] || source}`,
      '',
      `Sipariş ID: #${order.order_number}`,
      `Tarih: ${new Date(order.created_at as string).toLocaleString('tr-TR')}`,
      ...(cargoName ? [`Kargo: ${cargoName}`] : []),
      ...(trackingNumber ? [`Takip No: ${trackingNumber}`] : []),
      '',
      '─── MÜŞTERİ ───',
      `Adı: ${order.customer_name || '-'}`,
      `Tel: ${order.customer_phone || '-'}`,
      `Adres: ${order.customer_address || '-'}`,
      '',
      '─── ÜRÜNLER ───',
    ];

    for (const item of items) {
      const name = String(item.product_name || '');
      const qty = Number(item.quantity || 0);
      const unit = String(item.unit || '');
      const price = Number(item.unit_price || 0);
      const itemTotal = qty * price;
      lines.push(`${qty} ${unit} ${name} ${itemTotal.toLocaleString('tr-TR')} TL`);
    }

    const totals = calculateTotals(order, items);
    lines.push(
      '',
      `Ara Toplam: ${totals.subtotal.toLocaleString('tr-TR')} TL`,
      `Kargo: ${totals.shipping > 0 ? `${totals.shipping.toLocaleString('tr-TR')} TL` : 'Ücretsiz'}`,
      `Toplam: ${totals.total.toLocaleString('tr-TR')} TL`,
    );

    const paymentNote = String(order.payment_note || '');
    if (paymentNote) {
      lines.push('', `💳 ${paymentNote}`);
    }

    const note = String(order.customer_note || order.notes || '');
    if (note) {
      lines.push('', `📝 Not: ${note}`);
    }

    lines.push('', '════════════════════════════');
    return lines.join('\n');
  }

  generateA4(order: Record<string, unknown>, items: Record<string, unknown>[]) {
    const source = String(order.source || 'PHONE');
    const sourceMap: Record<string, string> = {
      PHONE: '📞 TELEFON AI', WHATSAPP: '💬 WHATSAPP', INSTAGRAM: '📸 INSTAGRAM',
      WEBSITE: '🌐 WEB SİTESİ', MANUAL: '🏪 MANUEL', WHOLESALE: '📦 TOPLAN', SMS: '📲 SMS',
    };
    const tenantName = tenantDisplayName(order);
    const safeTenantName = escapeHtml(tenantName);
    const cargoName = cargoDisplayName(order.cargo_company);
    const trackingNumber = String(order.tracking_number || '').trim();
    const rows = items.map((item) =>
      `<tr><td>${escapeHtml(item.product_name)}</td><td>${escapeHtml(item.quantity)} ${escapeHtml(item.unit)}</td><td>${Number(item.unit_price || 0).toLocaleString('tr-TR')} TL</td><td>${(Number(item.quantity || 0) * Number(item.unit_price || 0)).toLocaleString('tr-TR')} TL</td></tr>`
    ).join('');
    const totals = calculateTotals(order, items);
    const note = String(order.customer_note || order.notes || '');
    const paymentNote = String(order.payment_note || '');

    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Sipariş #${escapeHtml(order.order_number)} - ${safeTenantName}</title>
<style>
  body{font-family:Arial,sans-serif;margin:30px;color:#333}
  h1{color:#1a56db;border-bottom:2px solid #1a56db;padding-bottom:8px;font-size:20px}
  .source{display:inline-block;background:#f3f4f6;padding:4px 12px;border-radius:6px;font-size:12px;margin:8px 0}
  .info{background:#f9fafb;padding:12px;border-radius:8px;margin:12px 0;font-size:13px;line-height:1.6}
  table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
  th{background:#1a56db;color:#fff;padding:8px 10px;text-align:left}
  td{padding:8px 10px;border-bottom:1px solid #e5e7eb}
  .totals{margin-top:12px;padding-top:8px;border-top:2px solid #1a56db;font-size:13px}
  .totals div{display:flex;justify-content:space-between;padding:3px 0}
  .totals .total{font-size:16px;font-weight:bold;padding-top:6px;border-top:1px solid #e5e7eb}
  .note{background:#fef3c7;padding:8px 12px;border-radius:6px;margin-top:12px;font-size:12px}
  .footer{margin-top:30px;font-size:11px;color:#9ca3af;text-align:center;border-top:1px solid #e5e7eb;padding-top:12px}
</style></head><body>
<h1>📄 ${safeTenantName} - Sipariş Fişi</h1>
<div class="source">${sourceMap[source] || source}</div>
<div class="info">
  <strong>Sipariş ID:</strong> #${escapeHtml(order.order_number)}<br>
  <strong>Tarih:</strong> ${new Date(order.created_at as string).toLocaleString('tr-TR')}<br>
  ${cargoName ? `<strong>Kargo:</strong> ${escapeHtml(cargoName)}<br>` : ''}
  ${trackingNumber ? `<strong>Takip No:</strong> ${escapeHtml(trackingNumber)}<br>` : ''}
  <br>
  <strong>Müşteri:</strong> ${escapeHtml(order.customer_name || '-')}<br>
  <strong>Telefon:</strong> ${escapeHtml(order.customer_phone || '-')}<br>
  <strong>Adres:</strong> ${escapeHtml(order.customer_address || '-')}
</div>
<table><thead><tr><th>Ürün</th><th>Miktar</th><th>Birim Fiyat</th><th>Tutar</th></tr></thead><tbody>${rows}</tbody></table>
<div class="totals">
  <div><span>Ara Toplam</span><span>${totals.subtotal.toLocaleString('tr-TR')} TL</span></div>
  <div><span>Kargo</span><span>${totals.shipping > 0 ? `${totals.shipping.toLocaleString('tr-TR')} TL` : 'Ücretsiz'}</span></div>
  <div class="total"><span>Toplam</span><span>${totals.total.toLocaleString('tr-TR')} TL</span></div>
</div>
${paymentNote ? `<div class="note">💳 ${escapeHtml(paymentNote)}</div>` : ''}
${note ? `<div class="note">📝 Müşteri Notu: ${escapeHtml(note)}</div>` : ''}
<div class="footer">${safeTenantName}</div>
</body></html>`;
  }

  generateComplaintA4(complaint: Record<string, unknown>): string {
    const severityMap: Record<string, string> = {
      LOW: 'Düşük', NORMAL: 'Normal', HIGH: 'Yüksek', CRITICAL: 'Kritik',
    };
    const channelMap: Record<string, string> = {
      VOICE: 'Sesli Arama', WHATSAPP: 'WhatsApp', INSTAGRAM: 'Instagram', SMS: 'SMS', WEB: 'Web', PANEL: 'Panel',
    };
    const severity = String(complaint.severity || 'NORMAL').toUpperCase();
    const severityColor = severity === 'CRITICAL' ? '#dc2626' : severity === 'HIGH' ? '#ea580c' : severity === 'LOW' ? '#059669' : '#d97706';

    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Şikayet #${complaint.ticketNumber || ''}</title>
<style>
  body{font-family:Arial,sans-serif;margin:30px;color:#333}
  h1{color:#dc2626;border-bottom:2px solid #dc2626;padding-bottom:8px;font-size:20px}
  .sev{display:inline-block;color:#fff;background:${severityColor};padding:4px 14px;border-radius:6px;font-size:12px;font-weight:bold;margin:8px 0}
  .info{background:#fef2f2;padding:12px;border-radius:8px;margin:12px 0;font-size:13px;line-height:1.7}
  .desc{background:#f9fafb;border-left:4px solid #dc2626;padding:12px;border-radius:6px;margin:12px 0;font-size:14px}
  .footer{margin-top:30px;font-size:11px;color:#9ca3af;text-align:center;border-top:1px solid #e5e7eb;padding-top:12px}
</style></head><body>
<h1>⚠️ Şikayet Fişi</h1>
<div class="sev">${severityMap[severity] || 'Normal'} Öncelik</div>
<div class="info">
  <strong>Ticket No:</strong> #${complaint.ticketNumber || '-'}<br>
  <strong>Tarih:</strong> ${complaint.created_at ? new Date(complaint.created_at as string).toLocaleString('tr-TR') : new Date().toLocaleString('tr-TR')}<br>
  <strong>Kanal:</strong> ${channelMap[String(complaint.channel || '')] || complaint.channel || '-'}<br>
  <strong>Müşteri:</strong> ${complaint.customerName || '-'}<br>
  <strong>Telefon:</strong> ${complaint.customerPhone || '-'}
</div>
<div class="desc"><strong>Şikayet:</strong><br>${complaint.description || '-'}</div>
<div class="footer">SiparişAsistanı - AI Ticaret İşletim Sistemi</div>
</body></html>`;
  }
}
