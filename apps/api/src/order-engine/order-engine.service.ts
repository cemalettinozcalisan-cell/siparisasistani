import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { AiOrderInput, OrderResult } from '@siparis/types';
import { EventBusService, SystemEvents } from '../event-bus/event-bus.service';
import { WhatsAppConversationsService } from '../whatsapp/conversations/conversations.service';
import { OutboundService } from '../messages/outbound.service';
import { ProductLookupService } from '../common/product-lookup.service';
import { normalizeTrPhone, phoneVariants } from '../common/phone';
import { formatAddressWithLocation, formatTrLocationName } from '../common/address';
import { cleanOptionalText } from '../common/optional-text';
import { OrderPricingService } from './order-pricing.service';
import { getCargoTrackingUrl } from '../cargo-tracking/cargo-tracking.service';

const PREPAID_METHODS = ['iban', 'paytr', 'iyzico', 'website'];

function isPrepaid(paymentMethod?: string): boolean {
  return PREPAID_METHODS.includes(String(paymentMethod || '').toLowerCase());
}

@Injectable()
export class OrderEngineService {
  private readonly logger = new Logger(OrderEngineService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly eventBus: EventBusService,
    private readonly whatsapp: WhatsAppConversationsService,
    private readonly outbound: OutboundService,
    private readonly productLookup: ProductLookupService,
    private readonly pricing: OrderPricingService,
  ) {}

  private normalizeLocation(input: AiOrderInput): void {
    if (input.customer?.city) input.customer.city = formatTrLocationName(input.customer.city);
    if (input.customer?.district) input.customer.district = formatTrLocationName(input.customer.district);
    if (input.customer) {
      input.customer.company_name = cleanOptionalText(input.customer.company_name) || undefined;
      input.customer.tax_office = cleanOptionalText(input.customer.tax_office) || undefined;
      input.customer.identity_number = cleanOptionalText(input.customer.identity_number).replace(/[^\d]/g, '') || undefined;
    }
  }

  async process(input: AiOrderInput, tenantId: string): Promise<OrderResult> {
    this.normalizeLocation(input);
    const steps = {
      customerResolution: async () => this.resolveCustomer(input, tenantId),
      orderCreation: async (customerId: string) =>
        this.createOrder(input, tenantId, customerId),
    };

    const customer = await steps.customerResolution();
    const order = await steps.orderCreation(customer.id);

    return order;
  }

  private async resolveCustomer(
    input: AiOrderInput,
    tenantId: string,
  ) {
    const phone = normalizeTrPhone(input.customer.phone);
    input.customer.phone = phone || input.customer.phone;
    const variants = phoneVariants(phone);
    const { data: matches } = await this.supabase.db
      .from('customers')
      .select('id, name, phone')
      .eq('tenant_id', tenantId)
      .in('phone', variants)
      .limit(10);
    const rows = (matches || []) as any[];
    const existing = rows.find((c) => normalizeTrPhone(c.phone) === phone && String(c.name || '').toLocaleLowerCase('tr-TR') === String(input.customer.name || '').toLocaleLowerCase('tr-TR'))
      || rows.find((c) => normalizeTrPhone(c.phone) === phone)
      || rows[0];

    if (existing) {
      this.logger.log(`Existing customer: ${existing.id}`);
      // Fatura bilgisi verilmişse mevcut müşteriyi güncelle (P63)
      const patch: Record<string, unknown> = {};
      if (input.customer.name) patch.name = input.customer.name;
      const companyName = cleanOptionalText(input.customer.company_name);
      const identityNumber = cleanOptionalText(input.customer.identity_number);
      const taxOffice = cleanOptionalText(input.customer.tax_office);
      if (companyName) patch.company_name = companyName;
      if (identityNumber) patch.identity_number = identityNumber;
      if (taxOffice) patch.tax_office = taxOffice;
      if (Object.keys(patch).length) {
        await this.supabase.db.from('customers').update(patch).eq('id', existing.id);
      }
      return existing;
    }

    const customerInsert: Record<string, unknown> = {
      tenant_id: tenantId,
      name: input.customer.name,
      phone,

      address: formatAddressWithLocation(input.customer.address, input.customer.district, input.customer.city) || null,
      city: input.customer.city || null,
      company_name: cleanOptionalText(input.customer.company_name) || null,
      identity_number: cleanOptionalText(input.customer.identity_number) || null,
    };
    const customerTaxOffice = cleanOptionalText(input.customer.tax_office);
    if (customerTaxOffice) customerInsert.tax_office = customerTaxOffice;
    const { data: created, error } = await this.supabase.db
      .from('customers')
      .insert(customerInsert)
      .select('id, name, phone')
      .single();

    if (error) {
      this.logger.error(`Customer creation failed: ${error.message}`);
      throw new Error(`Customer creation failed: ${error.message}`);
    }

    this.logger.log(`New customer created: ${created.id}`);
    return created;
  }

  private async createOrder(
    input: AiOrderInput,
    tenantId: string,
    customerId: string,
  ): Promise<OrderResult> {
    const orderNumber = await this.generateOrderNumber(tenantId);
    const totalPrice = await this.calculateTotal(input, tenantId);

    const sourceMap: Record<string, string> = {
      phone: 'PHONE',
      whatsapp: 'WHATSAPP',
      instagram: 'INSTAGRAM',
      sms: 'SMS',
      manual: 'PANEL',
      web: 'WEBSITE',
    };
    const source = input.source || sourceMap[input.channel] || 'PANEL';
    const customerPhone = input.channel === 'instagram'
      ? normalizeTrPhone(input.customer.phone || '')
      : input.customer.phone;

    const { data: order, error: orderError } = await this.supabase.db
      .from('orders')
      .insert({
        tenant_id: tenantId,
        customer_id: customerId,
        order_number: orderNumber,
        channel: input.channel,
        source,
        status: 'new',
        payment_method: this.normalizePayment(input.payment),
        payment_status: this.normalizePayment(input.payment) === 'iban' ? 'awaiting_dekont' : 'waiting',
        total_price: totalPrice,
        customer_note: input.notes || null,
        customer_name: input.customer.name || null,
        customer_phone: customerPhone || null,
        customer_address: formatAddressWithLocation(input.customer.address, input.customer.district, input.customer.city) || null,
        customer_city: input.customer.city || null,
        customer_district: input.customer.district || null,
      })
      .select()
      .single();

    if (orderError) {
      this.logger.error(`Order creation failed: ${orderError.message}`);
      throw new Error(`Order creation failed: ${orderError.message}`);
    }

    await this.createOrderItems(order.id, input.products, tenantId);

    const paymentMethod = this.normalizePayment(input.payment);
    const esnafNotify = !isPrepaid(paymentMethod);

    // NOT: "Yeni Sipariş" bildirimi tek kaynaktan (notification-engine/order-created.handler) düşer.
    // Burada ikinci kez insert ETME → aynı sipariş için çift bildirim oluşuyordu.
    await this.logAiEvent(tenantId, order.id, 'order_received', {
      confidence: input.confidence,
      channel: input.channel,
      products: input.products.length,
      payment_method: paymentMethod,
      esnaf_notified: esnafNotify,
    });

    if (input.confidence < 70) {
      await this.logAiEvent(tenantId, order.id, 'order_failed', {
        reason: 'low_confidence',
        confidence: input.confidence,
      });
    }

    this.eventBus.emit(SystemEvents.ORDER_CREATED, tenantId, {
      entityType: 'order',
      orderId: order.id,
      orderNumber,
      totalPrice,
      customerId,
      customerName: input.customer?.name || '',
      city: input.customer?.city || '',
      district: input.customer?.district || '',
      items: (input.products || []).map((p) => ({
        name:
          (p as { productName?: string; name?: string; product_name?: string }).productName ||
          (p as { name?: string }).name ||
          (p as { product_name?: string }).product_name ||
          '',
        quantity: (p as { quantity?: number }).quantity || 0,
        unit: (p as { unit?: string }).unit || '',
      })),
      address: input.customer?.address || '',
      notes: input.notes || '',
      confidence: input.confidence,
      channel: input.channel,
      paymentMethod,
      paymentStatus: paymentMethod === 'iban' ? 'awaiting_dekont' : 'waiting',
      esnafNotify,
      description: `#${orderNumber} - ${input.customer?.name || ''}${input.customer?.name ? ' - ' : ''}${
        (input.products || []).map((p) => {
          const x = p as { productName?: string; name?: string; product_name?: string };
          return `${(p as { quantity?: number }).quantity || ''} ${(p as { unit?: string }).unit || ''} ${x.productName || x.name || x.product_name || ''}`.trim();
        }).filter(Boolean).join(', ')
      } - ${totalPrice.toLocaleString('tr-TR')} TL${paymentMethod === 'iban' ? ' - Ödeme bekliyor' : ''}`,
      productCount: input.products.length,
    }, order.id);

    return {
      order_id: order.id,
      order_number: orderNumber,
      tenant_id: tenantId,
      customer_id: customerId,
      total_price: totalPrice,
      status: 'new',
      confidence: input.confidence,
    };
  }

  /**
   * Onaylanmış bir siparişi günceller (ürün/miktar/ödeme/not değişikliği).
   * Kalemleri yeniden yazar, toplamı yeniden hesaplar ve ORDER_UPDATED yayar.
   */
  async updateOrder(
    orderId: string,
    input: AiOrderInput,
    tenantId: string,
    options: { emitEvent?: boolean } = {},
  ): Promise<OrderResult> {
    this.normalizeLocation(input);
    // Kargoya verilmiş/teslim edilmiş/iptal sipariş güncellenemez.
    const { data: currentOrder } = await this.supabase.db
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (!currentOrder) throw new Error('ORDER_NOT_FOUND');
    const old = currentOrder as Record<string, unknown>;
    const currentStatus = String(old.status || '').toLowerCase();
    const currentCargo = String(old.cargo_status || '').toLowerCase();
    if (
      ['shipped', 'delivered', 'completed', 'cancelled'].includes(currentStatus) ||
      ['in_transit', 'at_branch', 'out_for_delivery', 'delivered'].includes(currentCargo)
    ) {
      throw new Error('ORDER_NOT_UPDATABLE');
    }

    const totalPrice = await this.calculateTotal(input, tenantId);
    const { data: oldItemsData } = await this.supabase.db
      .from('order_items')
      .select('product_name, quantity, unit')
      .eq('order_id', orderId);
    const oldItems = (oldItemsData || []) as Record<string, unknown>[];

    // Düzenleme notu (FAZ 4): mevcut müşteri notunu koru + yeni not + zaman damgası
    const editNote = `Müşteri ${new Date().toLocaleString('tr-TR')} tarihinde siparişi düzenledi`;
    const prevNote = String(old.customer_note || '').trim();
    const notesToAdd = input.notes && !prevNote.includes(String(input.notes)) ? String(input.notes) : '';
    const customerNote = [prevNote, notesToAdd, editNote].filter(Boolean).join(' | ');

    const newPayment = this.normalizePayment(input.payment);
    const newCity = input.customer?.city || String(old.customer_city || '');
    const newDistrict = input.customer?.district || String(old.customer_district || '');
    const newAddress = input.customer?.address
      ? formatAddressWithLocation(input.customer.address, newDistrict, newCity)
      : String(old.customer_address || '');
    const newName = input.customer?.name || String(old.customer_name || '');
    const newPhone = normalizeTrPhone(input.customer?.phone || String(old.customer_phone || ''));

    const { data: order, error } = await this.supabase.db
      .from('orders')
      .update({
        total_price: totalPrice,
        payment_method: newPayment,
        customer_note: customerNote,
        customer_name: newName || null,
        customer_phone: newPhone || null,
        customer_address: newAddress || null,
        customer_city: newCity || null,
        customer_district: newDistrict || null,
      })
      .eq('id', orderId)
      .eq('tenant_id', tenantId)
      .select()
      .single();

    if (error) {
      this.logger.error(`Order update failed: ${error.message}`);
      throw new Error(`Order update failed: ${error.message}`);
    }

    const customerId = String(old.customer_id || '');
    if (customerId) {
      const customerPatch: Record<string, unknown> = {};
      if (newName) customerPatch.name = newName;
      if (newPhone) customerPatch.phone = newPhone;
      if (newAddress) customerPatch.address = newAddress;
      if (newCity) customerPatch.city = newCity;
      if (input.customer.company_name) customerPatch.company_name = input.customer.company_name;
      if (input.customer.identity_number) customerPatch.identity_number = input.customer.identity_number;
      if (input.customer.tax_office) customerPatch.tax_office = input.customer.tax_office;
      if (Object.keys(customerPatch).length > 0) {
        await this.supabase.db
          .from('customers')
          .update(customerPatch)
          .eq('id', customerId)
          .eq('tenant_id', tenantId);
      }
    }

    await this.supabase.db.from('order_items').delete().eq('order_id', orderId);
    await this.createOrderItems(orderId, input.products, tenantId);

    const o = order as Record<string, unknown>;
    const orderNumber = String(o.order_number);

    const keyOf = (name: unknown, unit: unknown) =>
      `${String(name || '').trim().toLocaleLowerCase('tr-TR')}|${String(unit || '').toLowerCase()}`;
    const oldMap = new Map<string, { name: string; qty: number; unit: string }>();
    for (const it of oldItems) {
      oldMap.set(keyOf(it.product_name, it.unit), {
        name: String(it.product_name || ''),
        qty: Number(it.quantity || 0),
        unit: String(it.unit || ''),
      });
    }
    const newMap = new Map<string, { name: string; qty: number; unit: string }>();
    for (const p of input.products) {
      newMap.set(keyOf(p.product_name, p.unit), {
        name: p.product_name,
        qty: Number(p.quantity || 0),
        unit: String(p.unit || ''),
      });
    }

    const parts: string[] = [];
    for (const [key, next] of newMap) {
      const prev = oldMap.get(key);
      if (!prev) parts.push(`${next.qty} ${next.unit} ${next.name} eklendi`);
      else if (prev.qty !== next.qty) parts.push(`${next.name}: ${prev.qty} ${prev.unit} → ${next.qty} ${next.unit}`);
    }
    for (const [key, prev] of oldMap) {
      if (!newMap.has(key)) parts.push(`${prev.qty} ${prev.unit} ${prev.name} çıkarıldı`);
    }
    const oldPayment = this.normalizePayment(String(old.payment_method || ''));
    if (oldPayment !== newPayment) parts.push(`Ödeme yöntemi: ${oldPayment} → ${newPayment}`);
    const oldAddress = [old.customer_district, old.customer_city, old.customer_address]
      .filter(Boolean)
      .join(' / ');
    const newAddressFull = [newDistrict, newCity, newAddress].filter(Boolean).join(' / ');
    if (newAddressFull && oldAddress !== newAddressFull) {
      parts.push(`Adres güncellendi: ${newAddressFull}`);
    }
    const changeSummary = parts.length ? parts.join('; ') : 'Sipariş güncellendi';
    const changedFields = ['items', 'address', 'payment', 'total'];
    const changeKey = `${changedFields.join(',')}:${totalPrice}:${Math.floor(Date.now() / 60000)}`;

    await this.logAiEvent(tenantId, orderId, 'order_updated', {
      channel: input.channel,
      products: input.products.length,
      payment_method: newPayment,
      total_price: totalPrice,
      change_summary: changeSummary,
    });

    if (options.emitEvent !== false) {
      this.eventBus.emit(SystemEvents.ORDER_UPDATED, tenantId, {
        entityType: 'order',
        orderId,
        orderNumber,
        totalPrice,
        paymentMethod: newPayment,
        paymentStatus: String(old.payment_status || ''),
        productCount: input.products.length,
        customerName: newName,
        city: newCity,
        district: newDistrict,
        address: newAddress,
        notes: customerNote || '',
        items: input.products.map((p) => ({ name: p.product_name, quantity: p.quantity, unit: p.unit })),
        channel: input.channel,
        changeSummary,
        changedFields,
        changeKey,
        description: `#${orderNumber} - ${newName} - ${changeSummary} - ${totalPrice.toLocaleString('tr-TR')} TL`,
      }, orderId);
    }

    return {
      order_id: orderId,
      order_number: orderNumber,
      tenant_id: tenantId,
      customer_id: String(o.customer_id),
      total_price: totalPrice,
      status: (o.status ? String(o.status) : 'new') as OrderResult['status'],
      confidence: input.confidence,
    };
  }

  /** Aktif kampanyalardan, miktar koşulu sağlanan hediye ürünlerini döndürür (0 TL kalem). */
  private async resolveCampaignGifts(
    products: AiOrderInput['products'],
    tenantId: string,
  ): Promise<Array<{ product: string; qty: number; unit: string }>> {
    try {
      const { data } = await this.supabase.db
        .from('campaigns')
        .select('gift_product, gift_quantity, gift_unit, target_product, min_quantity, active')
        .eq('tenant_id', tenantId)
        .eq('active', true);
      const gifts: Array<{ product: string; qty: number; unit: string }> = [];
      const seen = new Set<string>();
      for (const c of (data || []) as Array<Record<string, unknown>>) {
        const gift = String(c.gift_product || '').trim();
        if (!gift) continue;
        const minQ = Number(c.min_quantity) || 0;
        // Eşik girilmemişse (0/boş) hediye verme — yanlış hediye eklenmesin.
        if (minQ <= 0) continue;
        const target = String(c.target_product || '').trim().toLowerCase();
        const matchedQty = products
          .filter((p) => !target || String(p.product_name).toLowerCase().includes(target))
          .reduce((s, p) => s + Number(p.quantity || 0), 0);
        if (matchedQty < minQ) continue;
        const key = gift.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        gifts.push({ product: gift, qty: Number(c.gift_quantity) || 1, unit: String(c.gift_unit || 'KG') });
      }
      return gifts;
    } catch {
      return [];
    }
  }

  private async createOrderItems(
    orderId: string,
    products: AiOrderInput['products'],
    tenantId: string,
  ) {
    const items: Array<Record<string, unknown>> = await Promise.all(
      products.map(async (p) => {
        const product = await this.productLookup.findByName(tenantId, p.product_name);
        const line = this.calculateLinePrice(product, p);
        return {
          order_id: orderId,
          product_id: product?.id || null,
          product_name: p.product_name,
          quantity: p.quantity,
          unit: p.unit,
          unit_price: line.unitPrice,
          total: line.total,
        };
      }),
    );

    // Kampanya hediyeleri → 0 TL kalem olarak eklenir (esnaf paketin içine koysun diye görünür).
    try {
      const gifts = await this.resolveCampaignGifts(products, tenantId);
      for (const g of gifts) {
        items.push({
          order_id: orderId,
          product_id: null,
          product_name: g.product,
          quantity: g.qty,
          unit: g.unit,
          unit_price: 0,
          total: 0,
        });
      }
    } catch { /* yoksay */ }

    const { error } = await this.supabase.db
      .from('order_items')
      .insert(items);

    if (error) {
      this.logger.error(`Order items creation failed: ${error.message}`);
    }
  }

  private async generateOrderNumber(tenantId: string): Promise<string> {
    const yearPrefix = new Date().getFullYear().toString().slice(-2);

    // FAZ 5: atomik sayaç (race-free) — aynı anda gelen siparişler aynı numarayı almaz.
    // Sayaç tablosu/fonksiyonu yoksa (migration uygulanmadıysa) eski mantığa düşer.
    try {
      const { data, error } = await this.supabase.db.rpc('next_order_seq', {
        p_tenant: tenantId,
        p_year_prefix: yearPrefix,
      });
      if (!error && data != null) {
        return `${yearPrefix}-${Number(data).toString().padStart(5, '0')}`;
      }
    } catch { /* fallback */ }

    const { data: lastOrder } = await this.supabase.db
      .from('orders')
      .select('order_number')
      .eq('tenant_id', tenantId)
      .like('order_number', `${yearPrefix}-%`)
      .order('order_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    let seq = 1;
    if (lastOrder) {
      const parts = lastOrder.order_number.split('-');
      seq = parseInt(parts[1], 10) + 1;
    }

    return `${yearPrefix}-${seq.toString().padStart(5, '0')}`;
  }

  /** Birim fiyat: miktar toptan eşiğine ulaşıyorsa wholesale_price, aksi halde price. */
  private resolveUnitPrice(
    product: { price?: number | string | null; wholesale_price?: number | string | null; wholesale_min_qty?: number | string | null } | null,
    qty: number,
  ): number {
    if (!product) return 0;
    const base = Number(product.price) || 0;
    const wholesale = Number(product.wholesale_price) || 0;
    const minQty = Number(product.wholesale_min_qty) || 0;
    if (wholesale > 0 && minQty > 0 && qty >= minQty) return wholesale;
    return base;
  }

  private calculateLinePrice(
    product: Record<string, unknown> | null,
    p: AiOrderInput['products'][number],
  ): { unitPrice: number; total: number; pricing: 'exact' | 'estimated' | 'pending' } {
    const price = this.resolveUnitPrice(
      product as
        | { price?: number | string | null; wholesale_price?: number | string | null; wholesale_min_qty?: number | string | null }
        | null,
      p.quantity,
    );
    const unit = String(p.unit || '').toUpperCase();
    const isSap = unit === 'SAP';

    if (unit === 'PAKET') {
      const avg = Number(product?.avg_weight_gr) || 0;
      if (!avg || !price) {
        return { unitPrice: 0, total: 0, pricing: 'pending' };
      }
      const total = Math.round(price * p.quantity * 100) / 100;
      return { unitPrice: price, total, pricing: 'exact' };
    }

    if (!isSap) {
      const total = Math.round(price * p.quantity * 100) / 100;
      return { unitPrice: price, total, pricing: 'exact' };
    }

    const avg = Number(product?.avg_weight_gr) || 0;
    const min = Number(product?.min_weight_gr) || 0;
    const max = Number(product?.max_weight_gr) || 0;
    const grams = avg > 0 ? avg : (min > 0 && max > 0 ? (min + max) / 2 : (min || max));
    if (!grams || !price) {
      return { unitPrice: 0, total: 0, pricing: 'pending' };
    }

    const unitPrice = Math.round(price * (grams / 1000) * 100) / 100;
    const total = Math.round(unitPrice * p.quantity * 100) / 100;
    return { unitPrice, total, pricing: 'estimated' };
  }

  async calculateTotal(
    input: AiOrderInput,
    tenantId: string,
  ): Promise<number> {
    const quote = await this.pricing.quote(tenantId, input.products || []);
    return quote.total;
  }

  private async createNotification(
    tenantId: string,
    orderId: string,
    orderNumber: string,
    totalPrice: number,
  ) {
    // Kullanılmıyor: sipariş bildirimi order-created.handler'dan geçer (çift bildirimi önlemek için kapatıldı).
    void tenantId; void orderId; void orderNumber; void totalPrice;
  }

  private async logAiEvent(
    tenantId: string,
    orderId: string,
    eventType: string,
    eventData: Record<string, unknown>,
  ) {
    await this.supabase.db.from('ai_events').insert({
      tenant_id: tenantId,
      order_id: orderId,
      event_type: eventType,
      event_data: eventData,
    });
  }

  private normalizePayment(payment?: string): string {
    const map: Record<string, string> = {
      IBAN: 'iban', iban: 'iban', 'IBAN (Havale/EFT)': 'iban', HAVALE: 'iban', EFT: 'iban',
      CASH_ON_DELIVERY: 'cod', cash_on_delivery: 'cod', COD: 'cod', cod: 'cod',
      kapida_kart: 'kapida_kart', KAPIDA_KART: 'kapida_kart',
      'KAPIDA NAKİT': 'cod', 'Kapıda Nakit': 'cod', KAPIDA_NAKIT: 'cod', 'KAPIDA ODEME': 'cod', 'Kapıda Ödeme': 'cod',
      'KAPIDA KREDI KARTI': 'kapida_kart', 'Kapıda Kredi Kartı': 'kapida_kart', 'Kapıda Kart': 'kapida_kart',
      CASH: 'cod', CARD: 'website', WEBSITE: 'website', website: 'website',
      PAYTR: 'paytr', paytr: 'paytr', PAYMENT_LINK: 'paytr', LINK: 'paytr',
      IYZICO: 'iyzico', iyzico: 'iyzico',
    };
    return map[String(payment || '').trim()] || 'iban';
  }

  /**
   * IBAN siparişinde dekont alındığını işaretler ve esnaf bildirim zincirini tetikler.
   * source: 'auto' (müşteri beyanı/gelen mesaj) | 'esnaf' (manuel onay)
   */
  async markDekontReceived(orderId: string, source: 'auto' | 'esnaf' = 'auto'): Promise<boolean> {
    const { data: order } = await this.supabase.db
      .from('orders')
      .select('*, customer:customer_id(name, phone)')
      .eq('id', orderId)
      .maybeSingle();

    if (!order) return false;

    const o = order as Record<string, unknown>;
    if (this.normalizePayment(String(o.payment_method || '')) !== 'iban') return false;
    if (['paid', 'dekont_alindi'].includes(String(o.payment_status || ''))) return false;

    const paymentNote = source === 'auto'
      ? 'Müşteri dekont gönderdi — onay bekliyor'
      : 'Dekont esnafça görüldü — onaylandı';

    await this.supabase.db
      .from('orders')
      .update({ payment_status: 'dekont_alindi', payment_note: paymentNote })
      .eq('id', orderId);

    const { data: itemRows } = await this.supabase.db
      .from('order_items')
      .select('product_name, quantity, unit')
      .eq('order_id', orderId);
    const items = ((itemRows || []) as Record<string, unknown>[]).map((it) => ({
      name: String(it.product_name || ''),
      quantity: Number(it.quantity || 0),
      unit: String(it.unit || ''),
    }));
    const customerName = String(
      o.customer_name || (o.customer as Record<string, unknown> | undefined)?.name || '',
    );

    this.eventBus.emit(SystemEvents.ORDER_PAYMENT_CONFIRMED, String(o.tenant_id), {
      entityType: 'order',
      orderId,
      orderNumber: o.order_number,
      customerName,
      customerPhone: (o.customer as Record<string, unknown>)?.phone || o.customer_phone || '',
      city: o.customer_city || '',
      district: o.customer_district || '',
      address: o.customer_address || '',
      channel: o.channel || '',
      totalPrice: o.total_price,
      paymentMethod: 'iban',
      paymentStatus: 'dekont_alindi',
      paymentNote,
      items,
      dekont: true,
      description: `#${o.order_number} - ${customerName} - Havale ödemesi tamamlandı - ${
        Number(o.total_price || 0).toLocaleString('tr-TR')
      } TL`,
    }, orderId);

    this.logger.log(`Dekont received (${source}) for order ${o.order_number}`);
    return true;
  }

  /**
   * Müşteri sadece yazıyla ödeme yaptığını/dekont gönderdiğini beyan ettiğinde
   * dekont_alindi yapmadan not düşer; görsel/onay gelene kadar ödeme beklemede kalır.
   */
  async recordDekontClaim(orderId: string): Promise<boolean> {
    const { data: order } = await this.supabase.db
      .from('orders')
      .select('id, payment_method, payment_status')
      .eq('id', orderId)
      .maybeSingle();

    if (!order) return false;
    const o = order as Record<string, unknown>;
    if (this.normalizePayment(String(o.payment_method || '')) !== 'iban') return false;
    if (!['awaiting_dekont', 'waiting'].includes(String(o.payment_status || ''))) return false;

    await this.supabase.db
      .from('orders')
      .update({ payment_note: 'Müşteri ödeme yaptığını bildirdi; dekont görseli bekleniyor' })
      .eq('id', orderId);

    this.logger.log(`Dekont claim recorded (awaiting image) for order ${orderId}`);
    return true;
  }

  /** Ödeme bekleyen (dekont beklenen) IBAN siparişini telefon numarasına göre bulur. */
  async findAwaitingDekontOrder(
    tenantId: string,
    phone: string,
  ): Promise<{ id: string; order_number?: string; customer_name?: string } | null> {
    const variants = this.phoneVariants(phone);
    if (!variants.length) return null;

    const { data: order } = await this.supabase.db
      .from('orders')
      .select('id, order_number, customer_name')
      .eq('tenant_id', tenantId)
      .eq('payment_method', 'iban')
      .in('payment_status', ['awaiting_dekont', 'waiting'])
      .neq('status', 'cancelled')
      .gte('created_at', new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString())
      .in('customer_phone', variants)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    return order
      ? {
          id: String(order.id),
          order_number: (order as Record<string, unknown>).order_number as string | undefined,
          customer_name: (order as Record<string, unknown>).customer_name as string | undefined,
        }
      : null;
  }

  /** Aynı telefon numarasına ait bekleyen IBAN siparişlerini listeler. */
  async findAwaitingDekontOrders(
    tenantId: string,
    phone: string,
  ): Promise<{ id: string; order_number?: string; customer_name?: string }[]> {
    const variants = this.phoneVariants(phone);
    if (!variants.length) return [];

    const { data } = await this.supabase.db
      .from('orders')
      .select('id, order_number, customer_name')
      .eq('tenant_id', tenantId)
      .eq('payment_method', 'iban')
      .in('payment_status', ['awaiting_dekont', 'waiting'])
      .neq('status', 'cancelled')
      .gte('created_at', new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString())
      .in('customer_phone', variants)
      .order('created_at', { ascending: false })
      .limit(10);

    return (data || []).map((order) => ({
      id: String(order.id),
      order_number: (order as Record<string, unknown>).order_number as string | undefined,
      customer_name: (order as Record<string, unknown>).customer_name as string | undefined,
    }));
  }

  /** Telefonun son 7 gündeki en son siparişi (yeni sipariş / mevcut siparişe ekleme ayrımı için). */
  async findRecentOrderByPhone(
    tenantId: string,
    phone: string,
  ): Promise<{
    id: string;
    order_number?: string;
    status?: string;
    cargo_status?: string;
    cargo_company?: string;
    tracking_number?: string;
    total_price?: number;
    payment_method?: string;
    payment_status?: string;
    created_at?: string;
    customer_name?: string;
  } | null> {
    const variants = this.phoneVariants(phone);
    if (!variants.length) return null;

    const { data } = await this.supabase.db
      .from('orders')
      .select(
        'id, order_number, status, cargo_status, cargo_company, tracking_number, total_price, payment_method, payment_status, created_at, customer_name',
      )
      .eq('tenant_id', tenantId)
      .in('customer_phone', variants)
      .neq('status', 'cancelled')
      .gte('created_at', new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) return null;
    const o = data as Record<string, unknown>;
    return {
      id: String(o.id),
      order_number: o.order_number ? String(o.order_number) : undefined,
      status: o.status ? String(o.status) : undefined,
      cargo_status: o.cargo_status ? String(o.cargo_status) : undefined,
      cargo_company: o.cargo_company ? String(o.cargo_company) : undefined,
      tracking_number: o.tracking_number ? String(o.tracking_number) : undefined,
      total_price: Number(o.total_price || 0) || undefined,
      payment_method: o.payment_method ? String(o.payment_method) : undefined,
      payment_status: o.payment_status ? String(o.payment_status) : undefined,
      created_at: o.created_at ? String(o.created_at) : undefined,
      customer_name: o.customer_name ? String(o.customer_name) : undefined,
    };
  }

  /** Telefon varyantları: 905…, 0 5…, 5… (kanallar arası eşleşme için). */
  private phoneVariants(phone: string): string[] {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return [];
    const set = new Set<string>([digits]);
    if (digits.startsWith('90') && digits.length > 10) {
      set.add('0' + digits.slice(2));
      set.add(digits.slice(2));
    } else if (digits.startsWith('0') && digits.length >= 11) {
      set.add('9' + digits);
      set.add(digits.slice(1));
    } else if (digits.length === 10) {
      set.add('90' + digits);
      set.add('0' + digits);
    }
    return Array.from(set);
  }

  async updateStatus(orderId: string, status: string): Promise<void> {
    const { data: order, error: fetchError } = await this.supabase.db
      .from('orders')
      .select('tenant_id, order_number, customer_name, channel')
      .eq('id', orderId)
      .single();

    if (fetchError) throw new Error(`Order fetch failed: ${fetchError.message}`);

    const { error } = await this.supabase.db
      .from('orders')
      .update({ status })
      .eq('id', orderId);

    if (error) {
      this.logger.error(`Status update failed: ${error.message}`);
      throw new Error(`Status update failed: ${error.message}`);
    }

    if (status === 'shipped') {
      this.eventBus.emit(SystemEvents.ORDER_SHIPPED, order.tenant_id, {
        entityType: 'order',
        orderId,
        description: `Sipariş #${order.order_number} kargoya verildi`,
      }, orderId);
    }

    if (status !== 'cancelled') {
      this.eventBus.emit(SystemEvents.ORDER_UPDATED, order.tenant_id, {
        entityType: 'order',
        orderId,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        channel: order.channel,
        newStatus: status,
        changeSummary: `Sipariş durumu: ${status}`,
        changeKey: `status:${status}:${Math.floor(Date.now() / 60000)}`,
        description: `#${order.order_number} - ${order.customer_name || ''} - Sipariş durumu: ${status}`,
      }, orderId);
    }
  }

  async cancelOrder(orderId: string, reason?: string): Promise<void> {
    const { data: order } = await this.supabase.db
      .from('orders')
      .select('tenant_id, order_number, customer_name, channel')
      .eq('id', orderId)
      .single();

    await this.updateStatus(orderId, 'cancelled');

    if (order) {
      this.eventBus.emit(SystemEvents.ORDER_CANCELLED, order.tenant_id, {
        entityType: 'order',
        orderId,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        channel: order.channel,
        cancelReason: reason || '',
        description: `#${order.order_number} - ${order.customer_name || ''} - Sipariş iptal edildi${reason ? ' - ' + reason : ''}`,
      }, orderId);
    }
  }

  /** Müşteri iptal talebi: siparişi iptal etmez; esnafa bildirim gider, panelden onaylanır. */
  async requestCancellation(orderId: string, reason?: string): Promise<boolean> {
    const { data: order } = await this.supabase.db
      .from('orders')
      .select('tenant_id, order_number, customer_name, channel, status')
      .eq('id', orderId)
      .maybeSingle();
    if (!order) return false;
    const o = order as Record<string, unknown>;
    if (String(o.status || '').toLowerCase() === 'cancelled') return false;
    this.eventBus.emit(SystemEvents.ORDER_CANCEL_REQUESTED, String(o.tenant_id), {
      entityType: 'order',
      orderId,
      orderNumber: o.order_number,
      customerName: o.customer_name,
      channel: o.channel,
      cancelReason: reason || '',
      description: `#${o.order_number} - ${o.customer_name || ''} - Müşteri iptal talebi${reason ? ' - ' + reason : ''}`,
    }, orderId);
    return true;
  }

  async updateCargo(orderId: string, cargoCompany: string, trackingNumber: string): Promise<void> {
    const { data: order } = await this.supabase.db
      .from('orders')
      .select('tenant_id, order_number, customer_phone, customer_name, customer_id, channel, source, id')
      .eq('id', orderId)
      .single();

    if (!order) throw new Error('Order not found');

    await this.supabase.db
      .from('orders')
      .update({
        cargo_company: cargoCompany,
        tracking_number: trackingNumber,
        status: 'SHIPPED',
      })
      .eq('id', orderId);

    const orderData = order as Record<string, unknown>;
    const tenantId = orderData.tenant_id as string;

    // Timeline event
    await this.supabase.db.from('activity_logs').insert({
      tenant_id: tenantId,
      entity_type: 'order',
      entity_id: orderId,
      event_type: 'STATUS_SHIPPED',
      actor_type: 'STAFF',
      channel: 'SYSTEM',
      description: `Kargo bilgisi girildi: ${cargoCompany} - ${trackingNumber}`,
      metadata: { cargo_company: cargoCompany, tracking_number: trackingNumber },
    });

    // Kargo bildirimi: siparişin geldiği kanal öncelikli, sonra WhatsApp/SMS fallback.
    const { data: customer } = await this.supabase.db
      .from('customers')
      .select('name, phone')
      .eq('id', orderData.customer_id)
      .single();

    const customerName = String(orderData.customer_name || (customer as any)?.name || '').trim() || 'Değerli Müşterimiz';
    const customerPhone = String((customer as any)?.phone || orderData.customer_phone || '').trim();
    const orderChannel = String(orderData.channel || orderData.source || '').toLowerCase();
    let tenantName = '';
    try {
      const { data: tenant } = await this.supabase.db
        .from('tenants')
        .select('company_name')
        .eq('id', tenantId)
        .maybeSingle();
      tenantName = String((tenant as Record<string, unknown> | null)?.company_name || '').trim();
    } catch { /* fallback */ }
    const signature = tenantName || 'SiparişAsistanı';
    const trackingUrl = getCargoTrackingUrl(cargoCompany, trackingNumber);
    const message = `Merhaba Sayın ${customerName}, #${orderData.order_number} nolu siparişiniz kargoya verilmiştir.\nKargo Firması: ${cargoCompany}\nTakip No: ${trackingNumber}${trackingUrl ? `\nTakip: ${trackingUrl}` : ''}\nŞimdiden afiyet olsun efendim.\n\n${signature}`;

    let igSent = false;
    if (orderChannel === 'instagram') {
      try {
        const { data: session } = await this.supabase.db
          .from('conversation_sessions')
          .select('phone')
          .eq('tenant_id', tenantId)
          .eq('order_id', orderId)
          .eq('channel', 'instagram')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const igUserId = String((session as Record<string, unknown> | null)?.phone || '').trim();
        if (igUserId) {
          const res = await this.outbound.send({ tenantId, channel: 'instagram', to: igUserId, body: message, orderId });
          igSent = res.success;
          if (!res.success) this.logger.warn(`Instagram kargo bildirimi başarısız, WhatsApp/SMS fallback: ${res.error || ''}`);
        }
      } catch (e) {
        this.logger.warn(`Instagram kargo bildirimi hatası, WhatsApp/SMS fallback: ${(e as Error).message}`);
      }
    }

    if (!igSent && customerPhone) {
      // WhatsApp dene; başarısızsa SMS.
      let sent = false;
      try {
        const res = await this.outbound.send({ tenantId, channel: 'whatsapp', to: customerPhone, body: message, orderId });
        sent = res.success;
      } catch { /* yoksay */ }
      if (!sent) {
        try { await this.outbound.send({ tenantId, channel: 'sms', to: customerPhone, body: message, orderId }); } catch { /* yoksay */ }
      }
      // Panel konuşma kaydı (best effort)
      try {
        const convId = await this.whatsapp.findOrCreate(tenantId, customerPhone);
        await this.whatsapp.addMessage({ tenantId, conversationId: convId, direction: 'outgoing', body: message });
      } catch { /* yoksay */ }
    }

    this.eventBus.emit(SystemEvents.ORDER_SHIPPED, tenantId, {
      entityType: 'order',
      orderId,
      cargoCompany,
      trackingNumber,
      description: `Sipariş #${orderData.order_number} kargoya verildi - ${cargoCompany} (${trackingNumber})`,
    }, orderId);
  }
}
