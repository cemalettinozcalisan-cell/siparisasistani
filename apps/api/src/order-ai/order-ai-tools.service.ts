import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as fs from 'fs';
import * as path from 'path';
import { SupabaseService } from '../common/supabase.client';
import { OrderEngineService } from '../order-engine/order-engine.service';
import { OrderPricingService } from '../order-engine/order-pricing.service';
import { OrderValidatorService } from '../ai/conversation/validator/validator';
import { OutboundService } from '../messages/outbound.service';
import { ComplaintProcessorService } from '../complaint-processor/complaint-processor.service';
import { EventBusService, SystemEvents } from '../event-bus/event-bus.service';
import { AliasEngineService } from '../alias-engine/alias-engine.service';
import { resolveTrCity, resolveTrDistrict } from '../geo/tr-geo';
import { normalizeTrPhone } from '../common/phone';
import { formatAddressWithLocation, missingAddressParts as findMissingAddressParts } from '../common/address';
import { AiOrderInput, PaymentMethod } from '@siparis/types';

/**
 * F0: Sipariş AI — adım adım araçlar (granular tools) + sunucu-taraflı taslak (draft).
 * İZOLE: mevcut AiBrainService / realtime.gateway / ai-employee'e DOKUNMAZ.
 * Doğrulama ve sipariş oluşturma mevcut OrderValidator + OrderEngine ile yapılır.
 *
 * Araçlar: set_customer, add_item, set_address, set_payment, set_invoice, confirm_order, update_order, set_birthday, send_payment_info, escalate, sleep.
 */

export type OrderAiTool =
  | 'set_customer' | 'add_item' | 'set_address' | 'set_payment' | 'set_invoice'
  | 'confirm_order' | 'update_order' | 'set_birthday' | 'send_payment_info' | 'escalate' | 'sleep'
  | 'get_order_status' | 'send_tracking' | 'get_customer_address' | 'update_customer'
  | 'cancel_order' | 'report_issue' | 'set_note';

interface Draft {
  customer: { name?: string; phone?: string; address?: string; city?: string; district?: string };
  products: { product_name: string; quantity: number; unit: string }[];
  payment?: PaymentMethod;
  invoice?: { company_name?: string; tax_number?: string };
  notes?: string;
  birthday?: string;
  confirmed?: boolean;
  order?: { orderNumber: string; orderId: string; total: number; status: string };
  createdAt: number;
}

const UNIT_MAP: Record<string, string> = {
  kg: 'KG', kilogram: 'KG', kilo: 'KG', kilograms: 'KG',
  gr: 'GR', gram: 'GR', grams: 'GR', g: 'GR',
  paket: 'PAKET', package: 'PAKET', packet: 'PAKET',
  adet: 'ADET', tane: 'ADET', piece: 'ADET',
  koli: 'KOLI', kasa: 'KOLI',
  tepsi: 'TEPSI',
  sap: 'SAP', sapı: 'SAP', sapi: 'SAP', bağ: 'SAP', bag: 'SAP', demet: 'SAP',
};
const normUnit = (v: unknown): string => {
  const k = String(v ?? '').trim().toLowerCase();
  return UNIT_MAP[k] || (k ? k.toUpperCase() : 'KG');
};
/** Ürün adı normalizasyonu (upsert anahtarı için): trim + TR-duyarlı küçük harf + boşluk sadeleştirme. */
const normName = (v: unknown): string =>
  String(v ?? '').trim().toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ');

const normPayment = (v: unknown): PaymentMethod | undefined => {
  const k = String(v ?? '').trim().toLowerCase();
  if (!k) return undefined;
  const hasKapida = /(kap.?da)/i.test(k);
  const hasKart = /(kart|kredi|credit)/.test(k);
  const hasNakit = /(nakit|pe[sş]in|cash)/.test(k);
  if (hasKapida && hasKart) return 'kapida_kart';
  if (hasKapida || hasNakit || /cod/.test(k)) return 'cash_on_delivery';
  if (/(iban|havale|eft|transfer)/.test(k)) return 'iban';
  if (/(iyzico)/.test(k)) return 'iyzico';
  if (/(paytr)/.test(k) || hasKart) return 'paytr';
  if (/(website|web|site|online)/.test(k)) return 'website';
  if (['iban', 'website', 'paytr', 'iyzico', 'cash_on_delivery', 'kapida_kart'].includes(k)) return k as PaymentMethod;
  return undefined;
};

function missingAddressParts(address: string, city?: string, district?: string): string[] {
  return findMissingAddressParts(address, city, district);
}

const TR_MONTHS: Record<string, number> = {
  ocak: 1, şubat: 2, subat: 2, mart: 3, nisan: 4, mayıs: 5, mayis: 5, haziran: 6,
  temmuz: 7, ağustos: 8, agustos: 8, eylül: 9, eylul: 9, ekim: 10, kasım: 11, kasim: 11, aralık: 12, aralik: 12,
};

function toIsoDate(day: number, month: number, year: number): string | null {
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= 2100)) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Doğum günü argümanını ISO (YYYY-MM-DD) tarihe çevirir (sayısal alanlar veya serbest metin). */
function parseBirthdayArg(args: Record<string, unknown>): string | null {
  const nd = Number(args.day), nm = Number(args.month), ny = Number(args.year);
  if (Number.isFinite(nd) && Number.isFinite(nm) && Number.isFinite(ny) && nd && nm && ny) {
    return toIsoDate(nd, nm, ny);
  }
  const raw = String(args.birthday || args.date || args.value || '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!raw) return null;
  if (/^(bugun|today)$/.test(raw)) {
    const now = new Date();
    return toIsoDate(now.getDate(), now.getMonth() + 1, now.getFullYear());
  }
  let m = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m) return toIsoDate(Number(m[3]), Number(m[2]), Number(m[1]));
  m = raw.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/);
  if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = raw.match(/^(\d{1,2})\s+([a-zçğıöşü]+)\s+(\d{4})$/);
  if (m) { const mo = TR_MONTHS[m[2]]; if (mo) return toIsoDate(Number(m[1]), mo, Number(m[3])); }
  return null;
}

@Injectable()
export class OrderAiToolsService {
  private readonly logger = new Logger(OrderAiToolsService.name);
  private readonly drafts = new Map<string, Draft>();
  private readonly tenantPhoneCache = new Map<string, string>();
  private readonly confirmLocks = new Map<string, Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string }>>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly orderEngine: OrderEngineService,
    private readonly pricing: OrderPricingService,
    private readonly validator: OrderValidatorService,
    private readonly outbound: OutboundService,
    private readonly complaintProcessor: ComplaintProcessorService,
    private readonly eventBus: EventBusService,
    private readonly aliasEngine: AliasEngineService,
  ) {}

  private key(tenantId: string, sessionId: string) { return `${tenantId}:${sessionId}`; }

  /** Tenant'ın kendi telefonu (normalize) — model yanlışlıkla bunu müşteriye yazmasın diye. */
  private async getTenantPhone(tenantId: string): Promise<string> {
    if (this.tenantPhoneCache.has(tenantId)) return this.tenantPhoneCache.get(tenantId)!;
    let phone = '';
    try {
      const { data } = await this.supabase.db.from('tenants').select('phone').eq('id', tenantId).maybeSingle();
      phone = String((data as { phone?: string } | null)?.phone || '').replace(/[^\d]/g, '').replace(/^0/, '');
    } catch { /* yoksay */ }
    this.tenantPhoneCache.set(tenantId, phone);
    return phone;
  }

  private getDraft(tenantId: string, sessionId: string): Draft {
    const k = this.key(tenantId, sessionId);
    let d = this.drafts.get(k);
    if (!d) { d = { customer: {}, products: [], createdAt: Date.now() }; this.drafts.set(k, d); }
    return d;
  }

  reset(tenantId: string, sessionId: string) { this.drafts.delete(this.key(tenantId, sessionId)); }

  /** Toparlanma (watchdog) için güncel sipariş taslağı özeti (salt-okunur). */
  getDraftSummary(tenantId: string, sessionId: string): Record<string, unknown> {
    const d = this.getDraft(tenantId, sessionId);
    return {
      customer: d.customer,
      products: d.products,
      payment: d.payment || null,
      invoice: d.invoice || null,
      confirmed: !!d.confirmed,
      order: d.order || null,
    };
  }

  /** Bir aracı çalıştırır. Dönüş: { ok, result?, error? }. */
  async runTool(
    tenantId: string, sessionId: string, tool: OrderAiTool | string, args: Record<string, unknown> = {},
  ): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string }> {
    if (!tenantId) return { ok: false, error: 'tenantId gerekli' };
    const sid = sessionId || 'default';

    // Aynı oturumda agent/model aynı onayı iki kez gönderirse ikinci kez sipariş açma.
    // İkinci çağrı, devam eden ilk confirm_order işleminin sonucunu bekler.
    if (tool === 'confirm_order') {
      const key = this.key(tenantId, sid);
      const inFlight = this.confirmLocks.get(key);
      if (inFlight) return inFlight;

      const promise = this.runToolInternal(tenantId, sid, tool, args);
      this.confirmLocks.set(key, promise);
      try {
        return await promise;
      } finally {
        this.confirmLocks.delete(key);
      }
    }

    return this.runToolInternal(tenantId, sid, tool, args);
  }

  private async runToolInternal(
    tenantId: string, sessionId: string, tool: OrderAiTool | string, args: Record<string, unknown> = {},
  ): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string }> {
    if (!tenantId) return { ok: false, error: 'tenantId gerekli' };
    const sid = sessionId || 'default';
    const d = this.getDraft(tenantId, sid);

    try {
      switch (tool) {
        case 'set_customer': {
          const name = String(args.name || args.customer_name || '').trim();
          let phone = normalizeTrPhone(String(args.phone || args.customer_phone || ''));
          if (name) d.customer.name = name;
          // Model, prompt'taki FİRMA telefonunu müşteriye yazabiliyor → firma numarasını yok say.
          if (phone) {
            const tenantPhone = await this.getTenantPhone(tenantId);
            if (tenantPhone && phone === tenantPhone) phone = '';
          }
          // Arayan numara oturum başında tohumlanmışsa ÜZERİNE YAZMA (arayan numara korunur).
          if (phone && !d.customer.phone) d.customer.phone = phone;
          return { ok: true, result: { customer: d.customer } };
        }
        case 'add_item': {
          let product_name = String(args.product_name || args.product || args.name || '').trim();
          const quantity = Number(String(args.quantity ?? args.qty ?? 1).replace(/[^\d.,]/g, '').replace(',', '.'));
          const unit = normUnit(args.unit || 'KG');
          if (!product_name) return { ok: false, error: 'ürün adı gerekli' };
          if (!isFinite(quantity) || quantity <= 0) return { ok: false, error: 'miktar pozitif olmalı' };
          // Sadece "sucuk" denirse çeşit tahmin etme; müşteriye sorulur.
          const rawKey = normName(product_name);
          const hasType = /kangal|sap|acısız|acisiz|acılı|acili|normal|dana|parmak|kuzu|ceviz|isot|bahar/.test(rawKey);
          if (rawKey === 'sucuk' || (rawKey.includes('sucuk') && !hasType)) {
            return { ok: false, error: 'Sucuk çeşidi belirtilmedi. Müşteriye hangi çeşit olduğunu sor (ör. kangal, dana parmak, acılı parmak). Müşteri sap istemedikçe sap seçeneklerini önerme.' };
          }
          // Ürün alias'ları: acısız/normal/kangal sucuk -> kanonik ürün (örn. Kangal Sucuk).
          try {
            const resolved = await this.aliasEngine.resolve(tenantId, product_name);
            if (resolved.matched && resolved.confidence >= 85) product_name = resolved.productName;
          } catch { /* yoksay */ }
          // Panelde tanımlı satış tiplerini kontrol et: yanlış birimle fiyat hesaplanmasını engelle.
          try {
            const { data: productRows } = await this.supabase.db
              .from('products')
              .select('product_name, sale_types')
              .eq('tenant_id', tenantId)
              .eq('active', true)
              .is('deleted_at', null)
              .eq('product_name', product_name)
              .limit(1);
            const productRow = (productRows || [])[0] as { product_name?: string; sale_types?: unknown } | undefined;
            if (productRow) {
              const rawSaleTypes = productRow.sale_types;
              const saleTypes: string[] = typeof rawSaleTypes === 'string'
                ? (() => { try { const p = JSON.parse(rawSaleTypes); return Array.isArray(p) ? p.map((v) => String(v).toUpperCase()) : []; } catch { return []; } })()
                : Array.isArray(rawSaleTypes) ? rawSaleTypes.map((v) => String(v).toUpperCase()) : [];
              if (saleTypes.length && !saleTypes.includes(unit)) {
                if (unit === 'SAP') {
                  return {
                    ok: false,
                    error: `"${product_name}" için SAP satış tipi tanımlı değil. Paneldeki sap sucuk seçeneklerini kullan veya müşteriye KG/PAKET gibi tanımlı birim öner.`,
                  };
                }
                return {
                  ok: false,
                  error: `"${product_name}" için ${unit} satış tipi tanımlı değil. Kullanılabilir birim(ler): ${saleTypes.join(', ')}. Müşteriden bu birimlerden birini isteyin.`,
                };
              }
            }
          } catch { /* doğrulama başarısızsa mevcut akış devam etsin */ }
          // UPSERT (idempotent): anahtar = normalize ürün adı + birim. Eşleşirse miktarı güncelle,
          // eşleşmezse yeni satır ekle. Böylece toparlanma/retry çift satır oluşturmaz, düzeltmeler doğal çalışır.
          const itemKey = normName(product_name) + '|' + unit;
          const existingIdx = d.products.findIndex((p) => normName(p.product_name) + '|' + p.unit === itemKey);
          if (existingIdx >= 0) d.products[existingIdx] = { product_name, quantity, unit };
          else d.products.push({ product_name, quantity, unit });
          // Toplamı KATALOGDAN hesapla (LLM'in kendi hesabına güvenme) → AI bu değeri söylesin.
          let total = 0;
          try {
            total = await this.orderEngine.calculateTotal({ products: d.products } as AiOrderInput, tenantId);
          } catch { /* yoksay */ }
          let quote: { subtotal: number; shipping: number; total: number; free_shipping: boolean; items: unknown[] } | null = null;
          let hasPendingPricing = false;
          try {
            const q = await this.pricing.quote(tenantId, d.products);
            quote = { subtotal: q.subtotal, shipping: q.shipping, total: q.total, free_shipping: q.free_shipping, items: q.items };
            total = q.total;
            hasPendingPricing = q.items.some((item) => item.pricing === 'pending');
          } catch { /* yoksay */ }
          const hasSap = d.products.some((p) => String(p.unit || '').toUpperCase() === 'SAP');
          const pricing = hasPendingPricing ? 'pending' : hasSap ? (total > 0 ? 'estimated' : 'pending') : 'exact';
          return {
            ok: true,
            result: {
              products: d.products,
              total,
              pricing,
              quote,
              pricingNote: 'total kargo dahildir; kargo tekrar EKLENMEZ. Urun bedeli quote.subtotal, kargo quote.shipping.',
            },
          };
        }
        case 'set_address': {
          const address = String(args.address || '').trim();
          const city = String(args.city || '').trim();
          const district = String(args.district || args.ilce || '').trim();
          const oldCity = d.customer.city;
          let nextCity = oldCity;
          let nextDistrict = d.customer.district;

          if (city) {
            const resolvedCity = resolveTrCity(city);
            if (!resolvedCity) {
              return { ok: false, error: `"${city}" geçerli bir il değil. Müşteriden ili tekrar sorun.` };
            }
            nextCity = resolvedCity;
            if (!district && nextCity !== oldCity) nextDistrict = undefined;
          }

          if (district) {
            if (!nextCity) {
              nextDistrict = district;
            } else {
              const resolvedDistrict = resolveTrDistrict(nextCity, district);
              if (!resolvedDistrict) {
                return {
                  ok: false,
                  error: `${nextCity} için "${district}" geçerli bir ilçe değil. Müşteriden ilçeyi tekrar sorun; "Merkez" metropolitan illerde geçerli değildir.`,
                };
              }
              nextDistrict = resolvedDistrict;
            }
          }

          if (address) d.customer.address = address;
          if (nextCity) d.customer.city = nextCity;
          if (district || (city && !district && nextCity !== oldCity)) d.customer.district = nextDistrict;
          const missing = missingAddressParts(d.customer.address || '', d.customer.city, d.customer.district);
          return { ok: true, result: { address: d.customer.address, city: d.customer.city, district: d.customer.district, missing } };
        }
        case 'set_payment': {
          const p = normPayment(args.payment ?? args.method);
          if (!p) return { ok: false, error: 'geçersiz ödeme yöntemi (iban|website|paytr|iyzico|cash_on_delivery|kapida_kart)' };
          d.payment = p;
          const cod = p === 'cash_on_delivery' || p === 'kapida_kart';
          return {
            ok: true,
            result: {
              payment: p,
              note: cod
                ? 'Kapida odemede ek ucret/komisyon alinmaz; kargo ucreti ayri ve net tutara dahildir.'
                : undefined,
            },
          };
        }
        case 'set_invoice': {
          const company_name = String(args.company_name || args.company || args.firma || '').trim();
          const tax_number = String(args.tax_number || args.vkn || args.tckn || args.tax || '').replace(/[^\d]/g, '');
          d.invoice = d.invoice || {};
          if (company_name) d.invoice.company_name = company_name;
          if (tax_number) d.invoice.tax_number = tax_number;
          return { ok: true, result: { invoice: d.invoice } };
        }
        case 'confirm_order': {
          // İdempotent (FAZ 1): sipariş zaten oluştuysa hata yerine GÜNCELLE → onay sonrası değişiklik kaybolmaz.
          const alreadyCreated = !!(d.confirmed && d.order);
          const input: AiOrderInput = {
            customer: {
              name: String(d.customer.name || '').trim(),
              phone: String(d.customer.phone || '').replace(/[^\d]/g, ''),
              address: d.customer.address || undefined,
              city: d.customer.city || undefined,
              district: d.customer.district || undefined,
              company_name: d.invoice?.company_name || undefined,
              identity_number: d.invoice?.tax_number || undefined,
            },
            products: d.products,
            payment: d.payment as PaymentMethod,
            confirmed: true,
            confidence: 90,
            channel: 'phone',
            source: 'PHONE',
            notes: d.notes,
          };
          const v = this.validator.validate(input);
          if (!v.valid) {
            const errs = v.errors.join(' | ');
            return { ok: false, error: `EKSİK/GEÇERSİZ BİLGİ: ${errs}. Şu an sipariş OLUŞMADI. confirm_order'ı TEKRAR ÇAĞIRMA; kullanıcıdan eksik bilgiyi iste (örn. telefon için "Telefon numaranızı alabilir miyim efendim?"), ilgili araçla (set_customer/set_address) kaydet, SONRA confirm_order'ı çağır.` };
          }
          const order = alreadyCreated
            ? await this.orderEngine.updateOrder(d.order!.orderId, v.data, tenantId)
            : await this.orderEngine.process(v.data, tenantId);
          d.confirmed = true;
          d.order = { orderNumber: order.order_number, orderId: order.order_id, total: order.total_price, status: order.status };
          await this.recordSession(tenantId, sid, d, order);
          // H5: Sipariş oluşunca müşteriye özet gönder (WhatsApp → olmazsa SMS). Sadece ilk oluşturmada.
          if (!alreadyCreated) void this.sendOrderSummaryToCustomer(tenantId, d, order);
          // IBAN ise havale bilgilerini telefon görüşmesi sırasında otomatik gönder.
          const isIban = String(d.payment || '').toLowerCase() === 'iban';
          let paymentInfo: { sent: boolean; channel: string } | null = null;
          if (!alreadyCreated && isIban) {
            try {
              const pi = await this.sendPaymentInfo(tenantId, d);
              paymentInfo = { sent: pi.sent, channel: pi.channel };
            } catch (e) {
              this.logger.warn(`Havale bilgisi otomatik gönderilemedi: ${(e as Error).message}`);
            }
          }
          return {
            ok: true,
            result: {
              // IBAN'da sipariş numarası dekont onayından önce müşteriye/AI'ya verilmez.
              orderNumber: isIban ? null : order.order_number,
              orderNumberDeferred: isIban,
              orderId: order.order_id,
              total: order.total_price,
              status: order.status,
              updated: alreadyCreated,
              askBirthday: !isIban,
              paymentInfoSent: paymentInfo?.sent ?? null,
              paymentInfoChannel: paymentInfo?.channel ?? null,
              paymentInfoFallback: isIban && paymentInfo ? !paymentInfo.sent : null,
            },
          };
        }
        case 'update_order': {
          const found = await this.findOrderForCaller(tenantId, d, args);
          if (!found) return { ok: false, error: 'Siparis bulunamadi. Siparis numarasini veya arayan telefonu teyit edin.' };
          if (['shipped', 'completed', 'delivered', 'cancelled'].includes(String(found.status || '').toLowerCase())) {
            return { ok: false, error: `#${found.orderNumber} kargoda/teslim/iptal; guncellenemez.` };
          }
          const { data: currentOrder } = await this.supabase.db.from('orders').select('*, customer:customer_id(name, phone)')
            .eq('tenant_id', tenantId).eq('id', found.orderId).maybeSingle();
          if (!currentOrder) return { ok: false, error: 'Siparis kaydi bulunamadi.' };
          const co = currentOrder as any;
          const { data: currentItemsData } = await this.supabase.db.from('order_items')
            .select('product_name, quantity, unit').eq('order_id', found.orderId);
          const currentItems = ((currentItemsData || []) as any[]).map((it) => ({
            product_name: String(it.product_name || ''),
            quantity: Number(it.quantity || 0),
            unit: String(it.unit || 'KG'),
          }));
          const currentPayment = String(co.payment_method || 'iban');
          const payment = (d.payment || (currentPayment === 'cod' ? 'cash_on_delivery' : currentPayment)) as PaymentMethod;
          const cc = co.customer || {};
          const input: AiOrderInput = {
            customer: {
              name: String(d.customer.name || co.customer_name || cc.name || '').trim(),
              phone: String(d.customer.phone || co.customer_phone || cc.phone || '').replace(/[^\d]/g, ''),
              address: d.customer.address || co.customer_address || undefined,
              city: d.customer.city || co.customer_city || undefined,
              district: d.customer.district || co.customer_district || undefined,
              company_name: d.invoice?.company_name || co.company_name || undefined,
              identity_number: d.invoice?.tax_number || co.tax_number || undefined,
            },
            products: d.products.length ? d.products : currentItems,
            payment,
            confirmed: true,
            confidence: 90,
            channel: 'phone',
            source: 'PHONE',
            notes: d.notes || co.customer_note || undefined,
          };
          const uv = this.validator.validate(input);
          if (!uv.valid) return { ok: false, error: `EKSIK/GECERSIZ BILGI: ${uv.errors.join(' | ')}. Siparis GUNCELLENMEDI.` };
          const updated = await this.orderEngine.updateOrder(found.orderId, uv.data, tenantId);
          d.confirmed = true;
          d.order = { orderNumber: updated.order_number, orderId: updated.order_id, total: updated.total_price, status: updated.status };
          await this.recordSession(tenantId, sid, d, updated);
          const isIbanUpdate = String(payment).toLowerCase() === 'iban';
          return {
            ok: true,
            result: {
              orderNumber: isIbanUpdate ? null : updated.order_number,
              orderNumberDeferred: isIbanUpdate,
              orderId: updated.order_id,
              total: updated.total_price,
              status: updated.status,
              updated: true,
              askBirthday: !isIbanUpdate,
            },
          };
        }
        case 'cancel_order': {
          if (!d.order) {
            return { ok: false, error: 'Onaylanmış sipariş yok; önce sipariş oluşturulmalı.' };
          }
          const reason = String(args.reason || args.note || 'Müşteri talebi');
          const requested = await this.orderEngine.requestCancellation(d.order.orderId, reason);
          return requested
            ? {
                ok: true,
                result: {
                  requested: true,
                  orderNumber: d.order.orderNumber,
                  message: 'İptal talebi esnafa iletildi; esnaf kontrol edecek.',
                },
              }
            : { ok: false, error: 'İptal talebi iletilemedi.' };
        }
        case 'set_birthday': {
          const iso = parseBirthdayArg(args);
          if (!iso) {
            return { ok: false, error: 'Doğum günü anlaşılamadı. Gün, ay VE yılı (ör. 10 Şubat 1987) al ve gün/ay/yıl olarak gönder.' };
          }
          d.birthday = iso;
          // Doğum günü sipariş sonrası (veda) sorulur; müşteri zaten oluşmuştur → telefon+tenant ile bul ve yaz.
          const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
          let saved = false;
          if (phone) {
            try {
              const { data } = await this.supabase.db
                .from('customers')
                .update({ birth_date: iso })
                .eq('tenant_id', tenantId)
                .eq('phone', phone)
                .select('id')
                .maybeSingle();
              saved = !!data;
            } catch { /* yoksay */ }
          }
          return { ok: true, result: { birthday: iso, saved } };
        }
        case 'send_payment_info': {
          if (!d.order) return { ok: false, error: 'Henüz onaylanmış sipariş yok; önce siparişi onayla (confirm_order).' };
          const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
          if (!phone) return { ok: false, error: 'Müşteri telefonu yok; havale bilgileri gönderilemez. Telefonu set_customer ile kaydet.' };
          const pi = await this.sendPaymentInfo(tenantId, d);
          return {
            ok: true,
            result: {
              sent: pi.sent,
              queued: pi.queued,
              channel: pi.channel,
              fallback: !pi.sent,
              to: this.toIntlPhone(phone),
              message: pi.sent
                ? 'Havale ve sipariş bilgileri müşteriye iletildi.'
                : 'Havale ve sipariş bilgileri işletme tarafından iletilecek.',
            },
          };
        }
        case 'set_note': {
          const note = String(args.note || args.text || args.message || '').trim();
          if (!note) return { ok: false, error: 'Not metni gerekli.' };
          d.notes = d.notes ? `${d.notes}; ${note}` : note;
          return { ok: true, result: { notes: d.notes } };
        }
        case 'get_order_status': {
          const found = await this.findOrderForCaller(tenantId, d, args);
          if (!found) return { ok: false, error: 'Sipariş bulunamadı. Sipariş numarasını veya kayıtlı telefon numarasını teyit edin.' };
          return { ok: true, result: found };
        }
        case 'send_tracking': {
          const found = await this.findOrderForCaller(tenantId, d, args);
          if (!found) return { ok: false, error: 'Sipariş bulunamadı.' };
          const phone = String(found.customerPhone || d.customer.phone || '').replace(/[^\d]/g, '');
          if (!phone) return { ok: false, error: 'Telefon numarası yok; takip kodu gönderilemez.' };
          if (!found.trackingNumber) return { ok: false, error: 'Sipariş henüz kargoya verilmemiş; takip kodu oluşmamış.' };
          const body = `Sayın ${found.customerName || 'müşterimiz'}, #${found.orderNumber} nolu siparişiniz ${found.cargoCompany || 'kargo'} ile yola çıktı. Takip No: ${found.trackingNumber}`;
          const sent = await this.sendWhatsappThenSms(tenantId, phone, body, found.orderId);
          return { ok: true, result: { sent: sent.success, channel: sent.channel, trackingNumber: found.trackingNumber, cargoCompany: found.cargoCompany } };
        }
        case 'get_customer_address': {
          const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
          if (!phone) return { ok: false, error: 'Arayan numara yok.' };
          const { data } = await this.supabase.db.from('customers').select('name, address, city').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
          const c = (data || {}) as any;
          if (!c.address && !c.city) return { ok: true, result: { found: false } };
          return { ok: true, result: { found: true, name: c.name || '', address: c.address || '', city: c.city || '' } };
        }
        case 'update_customer': {
          const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
          if (!phone) return { ok: false, error: 'Arayan numara yok; müşteri güncellenemez.' };
          const patch: Record<string, unknown> = {};
          const newAddress = String(args.address || '').trim();
          const newCity = String(args.city || '').trim();
          const newDistrict = String(args.district || '').trim();
          const newPhone = String(args.phone || '').replace(/[^\d]/g, '');
          if (newAddress) patch.address = newAddress;
          if (newCity) patch.city = newCity;
          if (newDistrict) patch.address = [String(patch.address || d.customer.address || ''), newDistrict].filter(Boolean).join(', ');
          if (newPhone && newPhone !== phone) patch.phone = newPhone;
          if (Object.keys(patch).length === 0) return { ok: false, error: 'Güncellenecek alan yok.' };
          await this.supabase.db.from('customers').update(patch).eq('tenant_id', tenantId).eq('phone', phone);
          if (patch.address) d.customer.address = String(patch.address);
          if (patch.city) d.customer.city = String(patch.city);
          if (newDistrict) d.customer.district = newDistrict;
          if (patch.phone) d.customer.phone = String(patch.phone);
          this.eventBus.emit(SystemEvents.HUMAN_REQUIRED, tenantId, {
            entityType: 'customer',
            description: `Müşteri bilgisi güncellendi: ${d.customer.name || phone} (${Object.keys(patch).join(', ')})`,
            customerName: d.customer.name || '', customerPhone: String(patch.phone || phone),
            channel: 'VOICE', priority: 'NORMAL',
          });
          return { ok: true, result: { updated: Object.keys(patch) } };
        }
        case 'cancel_order': {
          const found = await this.findOrderForCaller(tenantId, d, args);
          if (!found) return { ok: false, error: 'Sipariş bulunamadı.' };
          if (['shipped', 'completed', 'delivered'].includes(String(found.status || '').toLowerCase())) {
            return { ok: false, error: `#${found.orderNumber} kargoda/teslim edilmiş; iptal edilemez. Esnafa bildirildi.` };
          }
          await this.orderEngine.cancelOrder(found.orderId);
          this.eventBus.emit(SystemEvents.HUMAN_REQUIRED, tenantId, {
            entityType: 'order', orderNumber: found.orderNumber,
            description: `Müşteri #${found.orderNumber} nolu siparişi İPTAL etmek istiyor — aramanızı bekliyor.`,
            customerName: found.customerName, customerPhone: found.customerPhone,
            channel: 'VOICE', priority: 'URGENT',
          }, found.orderId);
          return { ok: true, result: { cancelled: true, orderNumber: found.orderNumber } };
        }
        case 'report_issue': {
          const description = String(args.description || args.text || args.message || '').trim();
          if (!description) return { ok: false, error: 'Talep/şikayet metni gerekli.' };
          const type = String(args.type || args.issue_type || 'other').trim();
          const result = await this.complaintProcessor.process({
            tenantId,
            customer: { name: d.customer.name || undefined, phone: d.customer.phone || undefined },
            orderId: d.order?.orderId,
            complaintType: type,
            complaintSeverity: String(args.severity || 'NORMAL').toUpperCase(),
            description,
            channel: 'phone',
            sessionId: sid,
          });
          return { ok: true, result: { ticketNumber: result.ticketNumber, created: result.created } };
        }
        case 'escalate':
          return { ok: true, result: { escalated: true, message: 'Görüşme insana devredilecek.' } };
        case 'sleep':
          return { ok: true, result: { sleep: true, message: 'Görüşme kapatılıyor.' } };
        default:
          return { ok: false, error: 'bilinmeyen araç: ' + tool };
      }
    } catch (e) {
      this.logger.warn(`order-ai tool ${tool} hata: ${(e as Error).message}`);
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Havale/sipariş bilgileri WhatsApp mesajı (IBAN + sipariş detayı + tutar + kargo + adres + telefon). */
  private async buildPaymentMessage(tenantId: string, d: Draft): Promise<string> {
    const tl = (n: any) => Number(n || 0).toLocaleString('tr-TR');
    let tenantName = '';
    let iban = '';
    try {
      const { data } = await this.supabase.db.from('tenants').select('company_name, iban').eq('id', tenantId).maybeSingle();
      tenantName = String((data as any)?.company_name || '').trim();
      iban = String((data as any)?.iban || '').trim();
    } catch { /* yoksay */ }

    let cargoLine = '';
    try {
      const quote = await this.pricing.quote(tenantId, d.products);
      cargoLine = quote.free_shipping
        ? 'Kargo: Ücretsiz'
        : quote.shipping > 0
          ? `Kargo: ${tl(quote.shipping)} TL`
          : '';
    } catch { /* yoksay */ }

    const items = d.products.map((p) => `${p.quantity} ${p.unit.toLowerCase()} ${p.product_name}`).join(', ');
    const address = formatAddressWithLocation(d.customer.address, d.customer.district, d.customer.city);
    return [
      `🧾 ${tenantName} — Sipariş Bilgileri`,
      `Sipariş No: Dekont onayından sonra iletilecek`,
      `Alıcı: ${d.customer.name || '-'}`,
      `Ürünler: ${items}`,
      `Toplam: ${tl(d.order?.total)} TL`,
      cargoLine,
      'Ödeme: Havale/EFT',
      iban ? `IBAN: ${iban}` : '',
      `Teslimat Adresi: ${address || '-'}`,
      `Telefon: ${d.customer.phone || '-'}`,
    ].filter(Boolean).join('\n');
  }

  /** Oturum kaydı (conversation_sessions) — sipariş oluşunca. */
  private async recordSession(tenantId: string, sessionId: string, d: Draft, order: { order_id: string; order_number: string; total_price: number }): Promise<void> {
    try {
      const now = new Date().toISOString();
      const summary = `${d.customer.name || 'Müşteri'} siparişi alındı (#${order.order_number}), ${d.products.length} kalem, ${order.total_price} TL.`;
      await this.supabase.db.from('conversation_sessions').insert({
        tenant_id: tenantId,
        channel: 'phone',
        phone: d.customer.phone || null,
        status: 'completed',
        session_label: `ORDER-AI-${Date.now()}`,
        ai_model: 'gemini-live',
        source: 'order-ai',
        order_id: order.order_id,
        started_at: new Date(d.createdAt).toISOString(),
        ended_at: now,
        created_at: now,
        session_data: {
          customer_name: d.customer.name || '',
          products: d.products.map((p) => p.product_name),
          items: d.products,
          payment: d.payment || '',
          address: d.customer.address || '',
          city: d.customer.city || '',
          district: d.customer.district || '',
          order_number: order.order_number,
          company_name: d.invoice?.company_name || '',
          tax_number: d.invoice?.tax_number || '',
          summary,
          external_session_id: sessionId,
        },
      });
    } catch (e) {
      const err = e as { message?: string; code?: string; details?: string; hint?: string };
      this.logger.error(
        `conversation_sessions kaydı başarısız: ${err?.message || String(e)} | code=${err?.code || ''} | details=${err?.details || ''} | hint=${err?.hint || ''}`,
      );
    }
  }

  /**
   * Sipariş ONAYLANMADAN/OLUŞMADAN kapanan çağrıyı conversation_sessions'a yazar.
   * status: 'no_confirm' (ürün alınmış ama onay yok) | 'abandoned' (hiç sipariş yok).
   */
  async recordSessionEnd(tenantId: string, sessionId: string): Promise<{ ok: boolean; status?: string; recorded?: boolean; reason?: string }> {
    const d = this.drafts.get(this.key(tenantId, sessionId));
    if (d?.confirmed) return { ok: true, status: 'completed', recorded: false, reason: 'onaylı sipariş zaten kayıtlı' };
    if (!d) return { ok: true, status: 'abandoned', recorded: false, reason: 'taslak yok' };
    const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
    const now = new Date().toISOString();
    const status = d.products.length > 0 ? 'no_confirm' : 'abandoned';
    try {
      await this.supabase.db.from('conversation_sessions').insert({
        tenant_id: tenantId,
        channel: 'phone',
        phone: phone || 'bilinmiyor',
        status,
        session_label: `ORDER-AI-${Date.now()}`,
        ai_model: 'gemini-live',
        source: 'order-ai',
        started_at: new Date(d.createdAt).toISOString(),
        ended_at: now,
        created_at: now,
        updated_at: now,
        session_data: {
          outcome: status,
          customer_name: d.customer.name || '',
          products: d.products.map((p) => p.product_name),
          items: d.products,
          payment: d.payment || '',
          address: d.customer.address || '',
          city: d.customer.city || '',
          district: d.customer.district || '',
          notes: d.notes || '',
          external_session_id: sessionId,
        },
      });
      return { ok: true, status, recorded: true };
    } catch (e) {
      const err = e as { message?: string; code?: string; details?: string; hint?: string };
      this.logger.error(
        `recordSessionEnd kaydı başarısız: ${err?.message || String(e)} | code=${err?.code || ''} | details=${err?.details || ''} | hint=${err?.hint || ''}`,
      );
      return { ok: false, reason: err?.message || String(e) };
    }
  }

  async recordMetrics(
    tenantId: string,
    sessionId: string,
    metrics: Record<string, unknown>,
  ): Promise<{ ok: boolean; id?: string; reason?: string }> {
    try {
      const { data, error } = await this.supabase.db
        .from('conversation_sessions')
        .select('id, session_data, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      const raw = (data || []).find((s) => {
        const sd = typeof s.session_data === 'string'
          ? (() => { try { return JSON.parse(s.session_data) as Record<string, unknown>; } catch { return null; } })()
          : (s.session_data as Record<string, unknown> | null);
        return sd?.external_session_id === sessionId;
      });
      if (!raw) return { ok: false, reason: 'oturum bulunamadı' };
      const existing = typeof raw.session_data === 'string'
        ? (() => { try { return JSON.parse(raw.session_data) as Record<string, unknown>; } catch { return {}; } })()
        : ((raw.session_data as Record<string, unknown> | null) || {});
      const { error: updErr } = await this.supabase.db
        .from('conversation_sessions')
        .update({ session_data: { ...existing, metrics }, updated_at: new Date().toISOString() })
        .eq('id', raw.id);
      if (updErr) throw updErr;
      return { ok: true, id: raw.id };
    } catch (e) {
      this.logger.error(`recordMetrics başarısız: ${(e as Error).message}`);
      return { ok: false, reason: (e as Error).message };
    }
  }

  /** Sesli görüşmenin gerçek transkriptini ai_audit_logs'a yazar (detay sayfası buradan okur). */
  async recordTranscript(
    tenantId: string,
    sessionId: string,
    messages: Array<{ role: string; text: string; at?: number }>,
  ): Promise<{ ok: boolean; count?: number }> {
    try {
    // Oda adı (room) -> conversation_sessions.id (detay bu id ile arıyor).
    let dbSessionId: string | null = null;
    try {
      const { data } = await this.supabase.db
        .from('conversation_sessions')
        .select('id, session_data, phone, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(30);
      const m = (data || []).find((s) => (s.session_data as Record<string, unknown> | null)?.external_session_id === sessionId);
      dbSessionId = m?.id || null;

      // Dar fallback: YALNIZCA telefon eşleşen + son 30 dk içindeki oturum. Eşleşme yoksa null (yanlış oturuma bağlama).
      if (!dbSessionId) {
        const ph = sessionId.replace(/\D/g, '').slice(-10);
        const cutoff = Date.now() - 30 * 60 * 1000;
        const recent = (data || []) as any[];
        const match = recent.find((s) => {
          const sp = String(s.phone || (s.session_data || {}).phone || '').replace(/[^\d]/g, '');
          const created = s.created_at ? new Date(s.created_at).getTime() : 0;
          return !!ph && !!sp && sp.slice(-10) === ph && created >= cutoff;
        });
        if (match) dbSessionId = match.id;
      }
    } catch { /* yoksay */ }

      const rows = (messages || [])
        .filter((m) => m && String(m.text || '').trim())
        .map((m) => ({
          tenant_id: tenantId,
          session_id: dbSessionId,
          user_message: m.role === 'user' ? String(m.text).trim() : null,
          raw_response: m.role === 'assistant' ? String(m.text).trim() : null,
          model: 'livekit-pipeline',
          provider: 'livekit',
          success: true,
          ...(m.at ? { created_at: new Date(m.at).toISOString() } : {}),
        }));
      if (!rows.length) return { ok: true, count: 0 };
      const { error } = await this.supabase.db.from('ai_audit_logs').insert(rows);
      if (error) throw error;
      return { ok: true, count: rows.length };
    } catch (e) {
      this.logger.error(`recordTranscript başarısız: ${(e as Error).message}`);
      return { ok: false };
    }
  }

  /** Görüşme ses kaydını call_recordings'e yazar (esnaf panelden dinler). */
  async recordRecording(
    tenantId: string,
    sessionId: string,
    phone: string,
    file: string,
  ): Promise<{ ok: boolean }> {
    try {
    // room adı (external_session_id) -> conversation_sessions.id
    let dbSessionId: string | null = null;
    try {
      const { data } = await this.supabase.db
        .from('conversation_sessions')
        .select('id, session_data, phone, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(30);
      const m = (data || []).find((s) => (s.session_data as Record<string, unknown> | null)?.external_session_id === sessionId);
      dbSessionId = m?.id || null;

      // Dar fallback: YALNIZCA telefon eşleşen + son 30 dk içindeki oturum. Eşleşme yoksa null.
      if (!dbSessionId) {
        const phoneClean = String(phone || '').replace(/[^\d]/g, '');
        const cutoff = Date.now() - 30 * 60 * 1000;
        const recent = (data || []) as any[];
        const match = recent.find((s) => {
          const sd = (s.session_data || {}) as Record<string, unknown>;
          const sp = String(s.phone || sd.phone || '').replace(/[^\d]/g, '');
          const created = s.created_at ? new Date(s.created_at).getTime() : 0;
          return !!phoneClean && !!sp && sp.slice(-10) === phoneClean.slice(-10) && created >= cutoff;
        });
        if (match) dbSessionId = match.id;
      }
    } catch { /* yoksay */ }

      const url = `/api/order-ai/agent/recordings/${encodeURIComponent(file)}`;
      await this.supabase.db.from('call_recordings').insert({
        tenant_id: tenantId,
        session_id: dbSessionId,
        phone: String(phone || '').replace(/[^\d]/g, '') || 'bilinmiyor',
        direction: 'incoming',
        recording_url: url,
        status: 'completed',
        created_at: new Date().toISOString(),
      });
      return { ok: true };
    } catch (e) {
      this.logger.error(`recordRecording başarısız: ${(e as Error).message}`);
      return { ok: false };
    }
  }

  /** Günlük temizlik: retention süresini aşan ses kayıtlarını (DB + dosya) siler. */
  @Cron('0 3 * * *')
  async cleanupOldRecordings(): Promise<void> {
    try {
      const { data: settings } = await this.supabase.db
        .from('tenant_settings')
        .select('tenant_id, recording_retention_days, auto_cleanup_enabled')
        .eq('auto_cleanup_enabled', true);
      const dir = 'C:\\SiparisAsistani\\apps\\api\\backups\\recordings';
      for (const s of (settings || []) as Array<Record<string, unknown>>) {
        const days = Number(s.recording_retention_days) || 15;
        const cutoff = new Date(Date.now() - days * 86400000).toISOString();
        const { data: old } = await this.supabase.db
          .from('call_recordings')
          .select('id, recording_url')
          .eq('tenant_id', String(s.tenant_id))
          .lt('created_at', cutoff);
        const rows = (old || []) as Array<{ id: string; recording_url?: string }>;
        if (!rows.length) continue;
        for (const r of rows) {
          try {
            const file = String(r.recording_url || '').split('/').pop() || '';
            if (file) fs.rmSync(path.join(dir, decodeURIComponent(file)), { force: true });
          } catch { /* yoksay */ }
        }
        await this.supabase.db.from('call_recordings').delete().in('id', rows.map((x) => x.id));
      }
    } catch (e) {
      this.logger.warn(`kayıt temizliği hatası: ${(e as Error).message}`);
    }
  }

  /** Sipariş no veya arayan telefonla sipariş bul (ses ajanı araçları için). */
  private async findOrderForCaller(
    tenantId: string,
    d: Draft,
    args: Record<string, unknown>,
  ): Promise<{
    orderId: string; orderNumber: string; status: string; total: number;
    cargoCompany: string; trackingNumber: string; customerName: string; customerPhone: string; createdAt: string;
  } | null> {
    const wanted = this.normalizeOrderNumber(String(args.order_number || args.orderNumber || args.no || ''));
    const phone = String(args.phone || d.customer.phone || '').replace(/[^\d]/g, '');
    const sel = 'id, order_number, status, total_price, cargo_company, tracking_number, created_at, customer_name, customer_phone, customer:customer_id(name, phone)';
    try {
      if (wanted) {
        const { data } = await this.supabase.db.from('orders').select(sel)
          .eq('tenant_id', tenantId).eq('order_number', wanted).maybeSingle();
        if (data) return this.mapOrder(data);
        // Sipariş numarası verildiyse telefonla başka siparişe düşme.
        return null;
      }
      if (phone) {
        const { data: cust } = await this.supabase.db.from('customers').select('id')
          .eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
        if (cust) {
          const { data } = await this.supabase.db.from('orders').select(sel)
            .eq('tenant_id', tenantId).eq('customer_id', (cust as any).id)
            .order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (data) return this.mapOrder(data);
        }
      }
    } catch { /* yoksay */ }
    return null;
  }

  private normalizeOrderNumber(value: string): string {
    const raw = String(value || '').replace(/^\s*#/, '').trim();
    const digits = raw.replace(/\D/g, '');
    if (/^\d{7}$/.test(digits)) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
    return raw;
  }

  private mapOrder(o: any) {
    const c = (o.customer || {}) as any;
    return {
      orderId: String(o.id), orderNumber: String(o.order_number), status: String(o.status),
      total: Number(o.total_price || 0), cargoCompany: String(o.cargo_company || ''),
      trackingNumber: String(o.tracking_number || ''),
      // Sipariş anındaki snapshot esastır; customer_id ilişkisi sadece fallback.
      customerName: String(o.customer_name || c.name || ''),
      customerPhone: String(o.customer_phone || c.phone || ''),
      createdAt: String(o.created_at || ''),
    };
  }

  /** Havale/IBAN bilgilerini WhatsApp → olmazsa SMS ile gönderir; gerçek sonucu döner. */
  private async sendPaymentInfo(
    tenantId: string,
    d: Draft,
  ): Promise<{ sent: boolean; channel: string; queued: boolean }> {
    const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
    if (!d.order || !phone) return { sent: false, channel: 'none', queued: false };
    const body = await this.buildPaymentMessage(tenantId, d);
    let templateVars: Record<string, string> | undefined;
    try {
      const { data: tenant } = await this.supabase.db
        .from('tenants')
        .select('company_name, iban')
        .eq('id', tenantId)
        .maybeSingle();
      templateVars = {
        '1': d.customer.name || 'Değerli müşterimiz',
        '2': `${Number(d.order.total || 0).toLocaleString('tr-TR')} TL`,
        '3': String((tenant as Record<string, unknown> | null)?.iban || '').trim(),
      };
    } catch { /* yoksay */ }
    const result = await this.sendWhatsappThenSms(tenantId, phone, body, d.order.orderId, {
      name: 'payment_info',
      variables: templateVars || {},
    });
    if (!result.success) {
      // Müşteriye hata söylenmez; esnaf panelinde manuel gönderim uyarısı oluşur.
      try {
        await this.supabase.db.from('activity_logs').insert({
          tenant_id: tenantId,
          entity_type: 'order',
          entity_id: d.order.orderId,
          event_type: 'PAYMENT_INFO_DELIVERY_FAILED',
          description: 'Havale bilgileri müşteriye otomatik iletilemedi; manuel gönderim gerekli.',
          metadata: {
            orderNumber: d.order.orderNumber,
            customerPhone: this.toIntlPhone(phone),
            manualWhatsappUrl: `https://wa.me/${this.toIntlPhone(phone)}?text=${encodeURIComponent(body)}`,
          },
          actor_type: 'AI',
          actor_id: null,
        });
      } catch (e) {
        this.logger.warn(`Panel bildirimi yazılamadı: ${(e as Error).message}`);
      }
    }
    return { sent: result.success, channel: result.channel, queued: !result.success };
  }

  /** H5: Sipariş oluşunca müşteriye özet gönder (WhatsApp → olmazsa SMS). */
  private async sendOrderSummaryToCustomer(tenantId: string, d: Draft, order: { order_number: string; total_price: number }): Promise<void> {
    try {
      const phone = String(d.customer.phone || '').replace(/[^\d]/g, '');
      if (!phone) return;
      const tl = (n: number) => Number(n || 0).toLocaleString('tr-TR');
      const items = d.products.map((p) => `${p.quantity} ${String(p.unit).toLowerCase()} ${p.product_name}`).join(', ');
      const address = formatAddressWithLocation(d.customer.address, d.customer.district, d.customer.city);
      const isIban = String(d.payment || '').toLowerCase() === 'iban';
      const body = [
        isIban
          ? 'Siparişiniz alındı. Sipariş numaranız dekont onayından sonra iletilecektir.'
          : `Siparişiniz alındı. Sipariş No: #${order.order_number}`,
        `Ürünler: ${items}`,
        `Toplam: ${tl(order.total_price)} TL`,
        address ? `Teslimat: ${address}` : '',
        isIban ? 'Dekontu ilettiğinizde siparişinizi onaylayıp kargoya verelim.' : 'Bilgi için bizi arayabilirsiniz. Afiyet olsun!',
      ].filter(Boolean).join('\n');
      await this.sendWhatsappThenSms(tenantId, phone, body, d.order?.orderId);
    } catch { /* yoksay */ }
  }

  /** Telefon numarasını Meta/SMS'in beklediği TR E.164 formatına çevirir. */
  private toIntlPhone(value: string): string {
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('90') && digits.length === 12) return digits;
    if (digits.startsWith('0') && digits.length === 11) return '90' + digits.slice(1);
    if (digits.length === 10) return '90' + digits;
    return digits;
  }

  /** WhatsApp önce; 24h/şablon hatasında onaylı şablon; olmazsa SMS (FAZ 1-2). */
  private async sendWhatsappThenSms(
    tenantId: string,
    to: string,
    body: string,
    orderId?: string,
    template?: { name: string; variables: Record<string, string> },
  ): Promise<{ success: boolean; channel: string }> {
    const target = this.toIntlPhone(to);
    if (!target) return { success: false, channel: 'none' };
    try {
      const wa = await this.outbound.send({ tenantId, channel: 'whatsapp', to: target, body, orderId });
      if (wa.success) return { success: true, channel: 'whatsapp' };
    } catch { /* yoksay */ }
    // 24 saat penceresi kapalıysa onaylı utility şablonu dene.
    if (template?.name) {
      try {
        const { data: tpl } = await this.supabase.db
          .from('whatsapp_templates')
          .select('name')
          .eq('tenant_id', tenantId)
          .eq('name', template.name)
          .eq('status', 'approved')
          .maybeSingle();
        if (tpl?.name) {
          const waTpl = await this.outbound.send({
            tenantId,
            channel: 'whatsapp',
            to: target,
            body,
            orderId,
            templateId: template.name,
            variables: template.variables,
          });
          if (waTpl.success) return { success: true, channel: 'whatsapp' };
        }
      } catch { /* yoksay */ }
    }
    try {
      const sms = await this.outbound.send({ tenantId, channel: 'sms', to: target, body, orderId });
      if (sms.success) return { success: true, channel: 'sms' };
    } catch { /* yoksay */ }
    return { success: false, channel: 'none' };
  }
}
