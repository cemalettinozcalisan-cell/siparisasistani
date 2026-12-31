import { Controller, Get, Patch, Delete, Param, Query, Body, Logger, UseGuards, BadRequestException } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { TimelineService } from '../timeline/timeline.service';
import { TenantGuard } from '../auth/tenant.guard';
import { Roles } from '../auth/roles.decorator';
import { EventBusService, SystemEvents } from '../event-bus/event-bus.service';
import { normalizeTrPhone } from '../common/phone';
import { cleanOptionalText } from '../common/optional-text';
import { humanizeOrderFields } from '../common/order-update-labels';
import { OrderEngineService } from '../order-engine/order-engine.service';
import { normalizePayment } from '../ai/order-normalize';
import { parsePagination, pageMeta } from '../common/pagination';
import type { AiOrderInput, OrderChannel, PaymentMethod } from '@siparis/types';

function sameText(a: unknown, b: unknown): boolean {
  return cleanOptionalText(a).toLocaleLowerCase('tr-TR') === cleanOptionalText(b).toLocaleLowerCase('tr-TR');
}

function samePhone(a: unknown, b: unknown): boolean {
  return normalizeTrPhone(String(a || '')) === normalizeTrPhone(String(b || ''));
}

function sameDigits(a: unknown, b: unknown): boolean {
  return cleanOptionalText(a).replace(/[^\d]/g, '') === cleanOptionalText(b).replace(/[^\d]/g, '');
}

function samePayment(a: unknown, b: unknown): boolean {
  const left = normalizePayment(a) || cleanOptionalText(a).toLocaleLowerCase('tr-TR');
  const right = normalizePayment(b) || cleanOptionalText(b).toLocaleLowerCase('tr-TR');
  return left === right;
}

function sameItems(a: Record<string, unknown>[], b: Record<string, unknown>[]): boolean {
  if (a.length !== b.length) return false;
  const sig = (items: Record<string, unknown>[]) => items
    .map((it) => `${cleanOptionalText(it.product_name).toLocaleLowerCase('tr-TR')}|${Number(it.quantity) || 0}|${cleanOptionalText(it.unit).toLowerCase()}|${Number(it.unit_price) || 0}`)
    .sort()
    .join(';');
  return sig(a) === sig(b);
}

@UseGuards(TenantGuard)
@Controller('orders-list')
export class OrdersListController {
  private readonly logger = new Logger(OrdersListController.name);
  constructor(
    private readonly supabase: SupabaseService,
    private readonly eventBus: EventBusService,
    private readonly timeline: TimelineService,
    private readonly orderEngine: OrderEngineService,
  ) {}

  @Roles('owner', 'manager', 'staff')
  @Get(':tenantId')
  async list(
    @Param('tenantId') tenantId: string,
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('items') items?: string,
    @Query('paged') paged?: string,
    @Query('page') page?: string,
    @Query('tab') tab?: string,
    @Query('status_filter') statusFilter?: string,
    @Query('sort') sort?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    try {
      if (paged === '1' || paged === 'true') {
        return await this.listPaged({
          tenantId,
          pageRaw: page,
          limitRaw: limit,
          tab,
          statusFilter,
          source,
          q,
          sort,
          items,
          from,
          to,
        });
      }
      const includeItems = items !== 'false';
      const columns = [
        'id, order_number, total_price, status, channel, source, created_at, notes, customer_note, cargo_company, cargo_status, tracking_number, payment_method, payment_status, customer_name, customer_phone, customer_address, customer_city, customer_district, customer:customer_id(id, name, phone, city, address, company_name, identity_number, birth_date)',
        includeItems ? 'items:order_items(product_name, quantity, unit, unit_price)' : '',
      ].filter(Boolean).join(', ');
      let query = this.supabase.db
        .from('orders')
        .select(columns)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false });

      if (status && status !== 'all') {
        const statuses = status.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
        if (statuses.length === 1) query = query.eq('status', statuses[0]);
        else if (statuses.length > 1) query = query.in('status', statuses);
      }
      if (source && source !== 'all') query = query.eq('source', source.toUpperCase());
      if (q) query = query.or(`order_number.ilike.%${q}%`);

      const safeLimit = Math.min(Math.max(parseInt(limit || '100') || 100, 1), 500);
      const { data, error } = await query.limit(safeLimit);
      if (error) {
        this.logger.error(`Supabase query error: ${JSON.stringify(error)}`);
        return this.getMockOrders(source);
      }
      const rawOrders = (data || []) as unknown as Record<string, unknown>[];

      // tax_office kolonu migration öncesi yoksa sipariş listesini bozmamak için
      // opsiyonel ikincil sorgu ile okunur.
      const taxOfficeByCustomer = new Map<string, string>();
      const customerIds = Array.from(new Set(
        rawOrders
          .map((o) => String((o.customer as Record<string, unknown> | null)?.id || ''))
          .filter(Boolean),
      ));
      if (customerIds.length) {
        try {
          const { data: offices, error: officeError } = await this.supabase.db
            .from('customers')
            .select('id, tax_office')
            .eq('tenant_id', tenantId)
            .in('id', customerIds);
          if (!officeError) {
            for (const row of (offices || []) as Record<string, unknown>[]) {
              const id = String(row.id || '');
              const office = String(row.tax_office || '').trim();
              if (id && office) taxOfficeByCustomer.set(id, office);
            }
          }
        } catch { /* kolon yoksa yoksay */ }
      }

      const results = rawOrders.map((o: Record<string, unknown>) => ({
        id: o.id, order_number: o.order_number, total_price: o.total_price,
        status: o.status, channel: o.channel, source: o.source || 'PHONE',
        notes: o.notes || '', customer_note: (o as any).customer_note || (o as any).notes || '',
        cargo_company: o.cargo_company || '', tracking_number: o.tracking_number || '',
        cargo_status: o.cargo_status || '',
        payment_method: o.payment_method || '', payment_status: o.payment_status || '',
        created_at: o.created_at,
        customer_name: (o as any).customer_name || (o.customer as Record<string, unknown>)?.name || (o as any).customer_name || '',
        customer_phone: normalizeTrPhone(String((o as any).customer_phone || (o.customer as Record<string, unknown>)?.phone || '')),
        customer_city: (o as any).customer_city || (o.customer as Record<string, unknown>)?.city || '',
        customer_district: (o as any).customer_district || '',
        customer_address: (o as any).customer_address || (o.customer as Record<string, unknown>)?.address || (o as any).customer_address || '',
        customer_birthday: (o.customer as Record<string, unknown>)?.birth_date || '',
        customer_identity: cleanOptionalText((o.customer as Record<string, unknown>)?.identity_number),
        customer_company: cleanOptionalText((o.customer as Record<string, unknown>)?.company_name),
        customer_tax_office: cleanOptionalText(taxOfficeByCustomer.get(String((o.customer as Record<string, unknown> | null)?.id || ''))),
        tax_office: cleanOptionalText(taxOfficeByCustomer.get(String((o.customer as Record<string, unknown> | null)?.id || ''))),
      }));

      if (source && source !== 'all') return results.filter((o) => o.source === source);
      return results;
    } catch (e) {
      this.logger.warn(`Orders list Supabase query failed: ${String(e)}, returning mock`);
      return this.getMockOrders(source);
    }
  }

  private async listPaged(params: {
    tenantId: string;
    pageRaw?: string;
    limitRaw?: string;
    tab?: string;
    statusFilter?: string;
    source?: string;
    q?: string;
    sort?: string;
    items?: string;
    from?: string;
    to?: string;
  }) {
    const { tenantId, pageRaw, limitRaw, tab, statusFilter, source, q, sort, items, from: fromDate, to: toDate } = params;
    const { page, pageSize, from, to } = parsePagination(pageRaw, limitRaw, 10, 100);
    const includeItems = items !== 'false';
    const columns = [
      'id, order_number, total_price, status, channel, source, created_at, notes, customer_note, cargo_company, cargo_status, tracking_number, payment_method, payment_status, customer_name, customer_phone, customer_address, customer_city, customer_district, customer:customer_id(id, name, phone, city, address, company_name, identity_number, birth_date)',
      includeItems ? 'items:order_items(product_name, quantity, unit, unit_price)' : '',
    ].filter(Boolean).join(', ');

    const activeTab = tab === 'history' ? 'history' : tab === 'all' ? 'all' : 'active';
    const filter = String(statusFilter || 'all').toLowerCase();
    let query = this.supabase.db
      .from('orders')
      .select(columns, { count: 'exact' })
      .eq('tenant_id', tenantId);

    if (activeTab === 'active') {
      if (filter === 'payment') query = query.eq('status', 'PAYMENT_WAITING');
      else query = query.in('status', ['new', 'PAYMENT_WAITING']);
    } else if (activeTab === 'history') {
      query = query.not('status', 'in', '("new","PAYMENT_WAITING")');
      if (filter === 'cancelled') query = query.eq('status', 'cancelled');
      else if (filter === 'approved') query = query.not('status', 'eq', 'cancelled');
    }

    if (source && source !== 'all') query = query.eq('source', source.toUpperCase());
    if (fromDate) query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
    if (toDate) query = query.lte('created_at', `${toDate}T23:59:59.999Z`);

    const safeQ = String(q || '').replace(/[,()]/g, ' ').trim();
    if (safeQ) {
      query = query.or(`order_number.ilike.%${safeQ}%,customer_name.ilike.%${safeQ}%`);
    }

    query = query.order('created_at', { ascending: sort === 'asc' });

    const [listResult, latestResult] = await Promise.all([
      query.range(from, to),
      this.supabase.db
        .from('orders')
        .select('id, customer_name')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const latest = (latestResult.data || null) as Record<string, unknown> | null;
    const latestOrderId = latest?.id ? String(latest.id) : null;
    const latestOrderName = latest?.customer_name ? String(latest.customer_name) : null;

    if (listResult.error) {
      this.logger.error(`Supabase paged query error: ${JSON.stringify(listResult.error)}`);
      return {
        items: [],
        ...pageMeta(0, page, pageSize),
        latestOrderId,
        latestOrderName,
      };
    }

    const rawOrders = (listResult.data || []) as unknown as Record<string, unknown>[];
    const taxOfficeByCustomer = new Map<string, string>();
    const customerIds = Array.from(new Set(
      rawOrders
        .map((o) => String((o.customer as Record<string, unknown> | null)?.id || ''))
        .filter(Boolean),
    ));
    if (customerIds.length) {
      try {
        const { data: offices, error: officeError } = await this.supabase.db
          .from('customers')
          .select('id, tax_office')
          .eq('tenant_id', tenantId)
          .in('id', customerIds);
        if (!officeError) {
          for (const row of (offices || []) as Record<string, unknown>[]) {
            const id = String(row.id || '');
            const office = String(row.tax_office || '').trim();
            if (id && office) taxOfficeByCustomer.set(id, office);
          }
        }
      } catch { /* kolon yoksa yoksay */ }
    }

    const results = rawOrders.map((o: Record<string, unknown>) => ({
      id: o.id, order_number: o.order_number, total_price: o.total_price,
      status: o.status, channel: o.channel, source: o.source || 'PHONE',
      notes: o.notes || '', customer_note: (o as any).customer_note || (o as any).notes || '',
      cargo_company: o.cargo_company || '', tracking_number: o.tracking_number || '',
      cargo_status: o.cargo_status || '',
      payment_method: o.payment_method || '', payment_status: o.payment_status || '',
      created_at: o.created_at,
      customer_name: (o as any).customer_name || (o.customer as Record<string, unknown>)?.name || '',
      customer_phone: normalizeTrPhone(String((o as any).customer_phone || (o.customer as Record<string, unknown>)?.phone || '')),
      customer_city: (o as any).customer_city || (o.customer as Record<string, unknown>)?.city || '',
      customer_district: (o as any).customer_district || '',
      customer_address: (o as any).customer_address || (o.customer as Record<string, unknown>)?.address || '',
      customer_birthday: (o.customer as Record<string, unknown>)?.birth_date || '',
      customer_identity: cleanOptionalText((o.customer as Record<string, unknown>)?.identity_number),
      customer_company: cleanOptionalText((o.customer as Record<string, unknown>)?.company_name),
      customer_tax_office: cleanOptionalText(taxOfficeByCustomer.get(String((o.customer as Record<string, unknown> | null)?.id || ''))),
      tax_office: cleanOptionalText(taxOfficeByCustomer.get(String((o.customer as Record<string, unknown> | null)?.id || ''))),
    }));

    return {
      items: results,
      ...pageMeta(listResult.count || 0, page, pageSize),
      latestOrderId,
      latestOrderName,
    };
  }

  private getMockOrders(sourceFilter?: string): Record<string, unknown>[] {
    const now = Date.now();
    const orders = [
      { id: 'ord-001', order_number: '26-00001', total_price: 1780, status: 'DELIVERED', channel: 'phone', source: 'PHONE', notes: '', customer_note: '', created_at: new Date(now - 3600000).toISOString(), customer_name: 'Zafer Ayyıldız', customer_phone: '05321234567', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar, Atatürk Cad. No:42', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 890 }] },
      { id: 'ord-002', order_number: '26-00002', total_price: 4500, status: 'PROCESSING', channel: 'phone', source: 'PHONE', notes: '', customer_note: '', created_at: new Date(now - 7200000).toISOString(), customer_name: 'Mehmet Öztürk', customer_phone: '05339876543', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar, Zafer Mah.', customer_company: '', customer_birthday: '10 Mart', customer_identity: '', items: [{ product_name: 'Pastırma', quantity: 3, unit: 'KG', unit_price: 1200 }, { product_name: 'Dana Parmak Sucuk', quantity: 1, unit: 'KG', unit_price: 890 }] },
      { id: 'ord-003', order_number: '26-00003', total_price: 28500, status: 'APPROVED', channel: 'phone', source: 'PHONE', payment: 'IBAN', notes: 'Toptan sipariş', customer_note: '', created_at: new Date(now - 10800000).toISOString(), customer_name: 'Fatma Şahin', customer_phone: '05449876543', customer_city: 'Ankara', customer_address: 'Ankara, Çankaya', customer_company: 'Şahin Toptan Gıda A.Ş.', customer_birthday: '', customer_identity: '9876543210', items: [{ product_name: 'Köy Yumurtası', quantity: 30, unit: 'KOLİ', unit_price: 650 }, { product_name: 'Bükme (Patatesli)', quantity: 15, unit: 'TEPİ', unit_price: 600 }] },
      { id: 'ord-004', order_number: '26-00004', total_price: 15600, status: 'PACKAGING', channel: 'whatsapp', source: 'WHATSAPP', payment: 'Kapıda Nakit', notes: 'Toptan', customer_note: '', created_at: new Date(now - 14400000).toISOString(), customer_name: 'Hatice Çelik', customer_phone: '05328765432', customer_city: 'Ankara', customer_address: 'Ankara, Keçiören', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Bükme (Patatesli)', quantity: 12, unit: 'TEPİ', unit_price: 600 }, { product_name: 'Haşhaş Ezmesi', quantity: 20, unit: 'KG', unit_price: 420 }] },
      { id: 'ord-005', order_number: '26-00005', total_price: 920, status: 'DELIVERED', channel: 'whatsapp', source: 'WHATSAPP', notes: '', customer_note: '', created_at: new Date(now - 18000000).toISOString(), customer_name: 'Ali Kaya', customer_phone: '05411223344', customer_city: 'İstanbul', customer_address: 'İstanbul, Kadıköy', customer_company: '', customer_birthday: '25 Aralık', customer_identity: '', items: [{ product_name: 'Dana Sucuk', quantity: 1, unit: 'KG', unit_price: 920 }] },
      { id: 'ord-006', order_number: '26-00006', total_price: 3200, status: 'SHIPPED', channel: 'phone', source: 'PERAKENDE', notes: '', customer_note: '', created_at: new Date(now - 21600000).toISOString(), customer_name: 'Mustafa Öztürk', customer_phone: '05551234567', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar, Uzun Çarşı', customer_company: 'Öztürk Kasap', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 890 }, { product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }, { product_name: 'Haşhaş Ezmesi', quantity: 2, unit: 'KG', unit_price: 110 }] },
      { id: 'ord-007', order_number: '26-00007', total_price: 1200, status: 'PROCESSING', channel: 'instagram', source: 'INSTAGRAM', notes: '', customer_note: '', created_at: new Date(now - 25200000).toISOString(), customer_name: 'İbrahim Yıldız', customer_phone: '05438765432', customer_city: 'İstanbul', customer_address: 'İstanbul, Üsküdar', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }] },
      { id: 'ord-008', order_number: '26-00008', total_price: 640, status: 'DELIVERED', channel: 'instagram', source: 'INSTAGRAM', notes: '', customer_note: '', created_at: new Date(now - 28800000).toISOString(), customer_name: 'Zeynep Arslan', customer_phone: '05328765432', customer_city: 'Ankara', customer_address: 'Ankara, Çankaya', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Haşhaş Ezmesi', quantity: 3, unit: 'KG', unit_price: 110 }, { product_name: 'Kaymak', quantity: 1, unit: 'KG', unit_price: 310 }] },
      { id: 'ord-009', order_number: '26-00009', total_price: 2450, status: 'PACKAGING', channel: 'website', source: 'WEBSITE', notes: '', customer_note: '', created_at: new Date(now - 32400000).toISOString(), customer_name: 'Ayşe Demir', customer_phone: '05339876543', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar', customer_company: 'Demir Gıda Ltd.', customer_birthday: '15 Mayıs', customer_identity: '1234567890', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 1, unit: 'KG', unit_price: 890 }, { product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }, { product_name: 'Kaymak', quantity: 1, unit: 'KG', unit_price: 360 }] },
      { id: 'ord-010', order_number: '26-00010', total_price: 890, status: 'CANCELLED', channel: 'website', source: 'WEBSITE', notes: '', customer_note: '', created_at: new Date(now - 36000000).toISOString(), customer_name: 'Elif Koç', customer_phone: '05411239876', customer_city: 'İzmir', customer_address: 'İzmir, Bornova', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Sucuk', quantity: 1, unit: 'KG', unit_price: 890 }] },
      { id: 'ord-011', order_number: '26-00011', total_price: 5340, status: 'SHIPPED', channel: 'whatsapp', source: 'WHATSAPP', notes: '', customer_note: '', created_at: new Date(now - 39600000).toISOString(), customer_name: 'Ahmet Yılmaz', customer_phone: '05334567890', customer_city: 'Eskişehir', customer_address: 'Eskişehir, Odunpazarı', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 3, unit: 'KG', unit_price: 890 }, { product_name: 'Bükme (Patatesli)', quantity: 4, unit: 'TEPİ', unit_price: 600 }, { product_name: 'Kaymak', quantity: 1, unit: 'KG', unit_price: 270 }] },
      { id: 'ord-012', order_number: '26-00012', total_price: 1860, status: 'DELIVERED', channel: 'phone', source: 'PHONE', notes: '', customer_note: '', created_at: new Date(now - 43200000).toISOString(), customer_name: 'Emine Korkmaz', customer_phone: '05448765432', customer_city: 'Kütahya', customer_address: 'Kütahya, Merkez', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }, { product_name: 'Dana Sucuk', quantity: 1, unit: 'KG', unit_price: 660 }] },
      { id: 'ord-013', order_number: '26-00013', total_price: 7120, status: 'COMPLETED', channel: 'phone', source: 'PHONE', notes: '', customer_note: '', created_at: new Date(now - 46800000).toISOString(), customer_name: 'Hasan Demir', customer_phone: '05321239876', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar, Sandıklı', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 5, unit: 'KG', unit_price: 890 }, { product_name: 'Pastırma', quantity: 2, unit: 'KG', unit_price: 1200 }, { product_name: 'Haşhaş Ezmesi', quantity: 2, unit: 'KG', unit_price: 115 }] },
      { id: 'ord-014', order_number: '26-00014', total_price: 2200, status: 'PROCESSING', channel: 'whatsapp', source: 'WHATSAPP', notes: '', customer_note: '', created_at: new Date(now - 50400000).toISOString(), customer_name: 'Selma Koç', customer_phone: '05557654321', customer_city: 'Uşak', customer_address: 'Uşak, Merkez', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Kaymak', quantity: 2, unit: 'KG', unit_price: 350 }, { product_name: 'Bükme (Patatesli)', quantity: 2, unit: 'TEPİ', unit_price: 600 }, { product_name: 'Köy Yumurtası', quantity: 2, unit: 'KOLİ', unit_price: 150 }] },
      { id: 'ord-015', order_number: '26-00015', total_price: 3560, status: 'SHIPPED', channel: 'phone', source: 'PHONE', notes: '', customer_note: '', created_at: new Date(now - 54000000).toISOString(), customer_name: 'Kadir Ateş', customer_phone: '05338765432', customer_city: 'Denizli', customer_address: 'Denizli, Pamukkale', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 4, unit: 'KG', unit_price: 890 }] },
      { id: 'ord-016', order_number: '26-00016', total_price: 1500, status: 'new', channel: 'sms', source: 'SMS', payment: 'IBAN', notes: '', customer_note: '', created_at: new Date(now - 1800000).toISOString(), customer_name: 'Hüseyin Demir', customer_phone: '05333221144', customer_city: 'Konya', customer_address: 'Konya, Selçuklu Mah.', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Kangal Sucuk', quantity: 2, unit: 'KG', unit_price: 750 }] },
      { id: 'ord-017', order_number: '26-00017', total_price: 1840, status: 'PAYMENT_WAITING', channel: 'sms', source: 'SMS', payment: 'Kapıda Nakit', notes: '', customer_note: 'Acele gönderilsin', created_at: new Date(now - 3600000).toISOString(), customer_name: 'Fatma Aydın', customer_phone: '05445556677', customer_city: 'Aydın', customer_address: 'Aydın, Nazilli', customer_company: '', customer_birthday: '03.07.1975', customer_identity: '', items: [{ product_name: 'Acılı Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 920 }] },
      { id: 'ord-018', order_number: '26-00018', total_price: 2680, status: 'new', channel: 'website', source: 'WEBSITE', payment: 'Kapıda Kredi Kartı', notes: '', customer_note: '', created_at: new Date(now - 900000).toISOString(), customer_name: 'İpek Yıldırım', customer_phone: '05369876543', customer_city: 'Antalya', customer_address: 'Antalya, Muratpaşa', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 890 }, { product_name: 'Kaymak', quantity: 2, unit: 'KG', unit_price: 450 }] },
      { id: 'ord-019', order_number: '26-00019', total_price: 2250, status: 'PAYMENT_WAITING', channel: 'phone', source: 'PHONE', payment: 'IBAN', notes: '', customer_note: 'Yarın teslim edilsin', created_at: new Date(now - 2700000).toISOString(), customer_name: 'Ali Kaya', customer_phone: '05411223344', customer_city: 'Afyonkarahisar', customer_address: 'Afyonkarahisar, Merkez', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }, { product_name: 'Kangal Sucuk', quantity: 1, unit: 'KG', unit_price: 750 }, { product_name: 'Haşhaş Ezmesi', quantity: 1, unit: 'KG', unit_price: 300 }] },
      { id: 'ord-020', order_number: '26-00020', total_price: 1780, status: 'new', channel: 'whatsapp', source: 'WHATSAPP', payment: 'Kapıda Nakit', notes: '', customer_note: '', created_at: new Date(now - 4500000).toISOString(), customer_name: 'Dursun Özbek', customer_phone: '05335556677', customer_city: 'Ankara', customer_address: 'Ankara, Çankaya', customer_company: '', customer_birthday: '12.08.1982', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 890 }] },
      { id: 'ord-021', order_number: '26-00021', total_price: 920, status: 'new', channel: 'instagram', source: 'INSTAGRAM', payment: 'Link ile Ödeme', notes: '', customer_note: 'DM\'den yazdı', created_at: new Date(now - 6000000).toISOString(), customer_name: 'Can Uzun', customer_phone: '05331234567', customer_city: 'İzmir', customer_address: 'İzmir, Bornova', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Acılı Parmak Sucuk', quantity: 1, unit: 'KG', unit_price: 920 }] },
      { id: 'ord-022', order_number: '26-00022', total_price: 300, status: 'PAYMENT_WAITING', channel: 'phone', source: 'PHONE', payment: 'IBAN', notes: '', customer_note: '', created_at: new Date(now - 7500000).toISOString(), customer_name: 'Zehra Güler', customer_phone: '05441112233', customer_city: 'Eskişehir', customer_address: 'Eskişehir, Tepebaşı', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Haşhaş Ezmesi', quantity: 1, unit: 'KG', unit_price: 300 }] },
      { id: 'ord-023', order_number: '26-00023', total_price: 2200, status: 'new', channel: 'whatsapp', source: 'WHATSAPP', payment: 'Kapıda Kredi Kartı', notes: '', customer_note: 'Akşam 6\'dan sonra teslim', created_at: new Date(now - 9000000).toISOString(), customer_name: 'Serkan Yalçın', customer_phone: '05551112233', customer_city: 'Uşak', customer_address: 'Uşak, Merkez', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 }, { product_name: 'Tulum Peyniri', quantity: 2, unit: 'KG', unit_price: 500 }] },
      { id: 'ord-024', order_number: '26-00024', total_price: 1150, status: 'PAYMENT_WAITING', channel: 'instagram', source: 'INSTAGRAM', payment: 'IBAN', notes: '', customer_note: '', created_at: new Date(now - 10500000).toISOString(), customer_name: 'Merve Akşit', customer_phone: '05334445566', customer_city: 'Bursa', customer_address: 'Bursa, Nilüfer', customer_company: '', customer_birthday: '28.04.1994', customer_identity: '', items: [{ product_name: 'Kaymak', quantity: 2, unit: 'KG', unit_price: 350 }, { product_name: 'Haşhaş Ezmesi', quantity: 1, unit: 'KG', unit_price: 450 }] },
      { id: 'ord-025', order_number: '26-00025', total_price: 1760, status: 'new', channel: 'website', source: 'WEBSITE', payment: 'Kapıda Nakit', notes: '', customer_note: '', created_at: new Date(now - 12000000).toISOString(), customer_name: 'Engin Tufan', customer_phone: '05325558899', customer_city: 'Denizli', customer_address: 'Denizli, Merkezefendi', customer_company: '', customer_birthday: '', customer_identity: '', items: [{ product_name: 'Dana Parmak Sucuk', quantity: 1, unit: 'KG', unit_price: 890 }, { product_name: 'Kangal Sucuk', quantity: 1, unit: 'KG', unit_price: 750 }, { product_name: 'Haşhaş Ezmesi', quantity: 1, unit: 'KG', unit_price: 120 }] },
    ];
    if (sourceFilter && sourceFilter !== 'all') return orders.filter((o) => o.source === sourceFilter);
    return orders.map((o, i) => ({
      ...o,
      cargo_company: (o as any).cargo_company || ['yurtici', 'mng', 'aras', 'ptt', 'surat', 'dhl'][i % 6],
      tracking_number: (o as any).tracking_number || `${['YT', 'MNG', 'AR', 'PTT', 'SUR', 'DHL'][i % 6]}${String(1000000 + i * 137)}`,
      payment_method: (o as any).payment_method || (o as any).payment || 'iban',
      payment_status: (o as any).payment_status || (['DELIVERED', 'COMPLETED'].includes(String(o.status)) ? 'paid' : 'waiting'),
    }));
  }

  @Roles('owner', 'manager', 'staff')
  @Patch(':tenantId/:id')
  async update(
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    // Split customer fields from order fields
    const customerFields: Record<string, unknown> = {};
    const orderFields: Record<string, unknown> = {};
    const custKeys = ['customer_name', 'customer_phone', 'customer_city', 'customer_address', 'customer_company', 'tax_office', 'customer_identity', 'customer_birthday'];

    // For mock/demo orders (non-UUID IDs), skip all DB ops
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}/.test(id)) {
      this.eventBus.emit(SystemEvents.ORDER_UPDATED, tenantId, { orderId: id, changedFields: Object.keys(body).filter((k) => k !== 'tenant_id' && k !== 'id'), mock: true }, id);
      return { id, ...body, _mock: true };
    }

    const manualItems = Array.isArray(body.items)
      ? (body.items as Record<string, unknown>[])
      : null;
    const manualPayment = String(body.payment_method || '').trim();
    const engineHandled = !!manualItems || !!manualPayment;
    let snapshotOrder: Record<string, unknown> | null = null;
    let snapshotCustomer: Record<string, unknown> | null = null;
    let snapshotItems: Record<string, unknown>[] = [];
    try {
      const { data: oldOrder } = await this.supabase.db
        .from('orders').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
      snapshotOrder = (oldOrder as Record<string, unknown> | null) || null;
      if (snapshotOrder?.customer_id) {
        const { data: oldCustomer } = await this.supabase.db
          .from('customers').select('*').eq('id', snapshotOrder.customer_id).maybeSingle();
        snapshotCustomer = (oldCustomer as Record<string, unknown> | null) || null;
      }
      const { data: oldItems } = await this.supabase.db
        .from('order_items').select('product_name, quantity, unit, unit_price').eq('order_id', id);
      snapshotItems = (oldItems as Record<string, unknown>[] | null) || [];
    } catch { /* fark hesabı için snapshot opsiyoneldir */ }
    if (engineHandled) {
      const { data: current, error: currentError } = await this.supabase.db
        .from('orders')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', id)
        .maybeSingle();
      if (currentError || !current) throw new BadRequestException('Sipariş bulunamadı.');

      const { data: currentItems } = await this.supabase.db
        .from('order_items')
        .select('product_name, quantity, unit')
        .eq('order_id', id);

      const rawItems = manualItems ?? (currentItems || []).map((it: Record<string, unknown>) => ({
        product_name: it.product_name,
        quantity: it.quantity,
        unit: it.unit,
      }));
      const products = rawItems
        .map((it) => ({
          product_name: String(it.product_name || '').trim(),
          quantity: Number(it.quantity) || 0,
          unit: String(it.unit || 'KG'),
        }))
        .filter((it) => it.product_name && it.quantity > 0);
      if (!products.length) throw new BadRequestException('En az bir geçerli ürün kalemi gerekli.');

      const order = current as Record<string, unknown>;
      const customer = {
        name: String(body.customer_name ?? order.customer_name ?? '').trim(),
        phone: String(body.customer_phone ?? order.customer_phone ?? '').trim(),
        address: String(body.customer_address ?? order.customer_address ?? '').trim(),
        city: String(body.customer_city ?? order.customer_city ?? '').trim(),
        district: String(body.customer_district ?? order.customer_district ?? '').trim(),
      };
      const payment = (manualPayment || String(order.payment_method || 'cash_on_delivery')) as PaymentMethod;
      const input: AiOrderInput = {
        customer,
        products,
        payment,
        confirmed: true,
        confidence: Number(order.ai_confidence) || 100,
        channel: (String(order.channel || 'manual') as OrderChannel),
        source: (order.source as AiOrderInput['source']) || 'PANEL',
        notes: typeof body.customer_note === 'string' ? body.customer_note : undefined,
      };
      try {
        await this.orderEngine.updateOrder(id, input, tenantId, { emitEvent: false });
      } catch (e) {
        const message = (e as Error).message;
        if (message === 'ORDER_NOT_UPDATABLE') throw new BadRequestException('Kargoya verilmiş/teslim edilmiş sipariş düzenlenemez.');
        if (message === 'ORDER_NOT_FOUND') throw new BadRequestException('Sipariş bulunamadı.');
        throw new BadRequestException(message || 'Sipariş güncellenemedi.');
      }
    }

    const allowedOrderFields = new Set([
      'status', 'payment_status', 'cargo_company', 'cargo_status', 'tracking_number',
      'customer_note', 'notes', 'payment_method',
    ]);
    for (const [key, value] of Object.entries(body)) {
      if (key === 'items') continue;
      if (engineHandled && (key === 'payment_method' || key === 'customer_note')) continue;
      if (key === 'tax_office') {
        if (value !== undefined) customerFields['tax_office'] = value === '' ? null : value;
        continue;
      }
      if (key.startsWith('customer_')) {
        const dbKey = key === 'customer_name' ? 'name' : key === 'customer_phone' ? 'phone' : key === 'customer_city' ? 'city' : key === 'customer_address' ? 'address' : key === 'customer_company' ? 'company_name' : key === 'customer_identity' ? 'identity_number' : key === 'customer_tax_office' ? 'tax_office' : key === 'customer_birthday' ? 'birth_date' : key.replace('customer_', '');
        if (key === 'customer_note') {
          orderFields['customer_note'] = value;
          continue;
        }
        if (value !== undefined && value !== '') {
          customerFields[dbKey] = key === 'customer_phone' ? normalizeTrPhone(String(value)) : value;
        } else if (value === '' && dbKey === 'tax_office') {
          customerFields[dbKey] = null;
        }
      } else if (allowedOrderFields.has(key)) {
        orderFields[key] = value;
      }
    }

    if (manualPayment && !Object.prototype.hasOwnProperty.call(body, 'payment_status')) {
      const paymentChanged = !snapshotOrder || !samePayment(snapshotOrder.payment_method, manualPayment);
      if (paymentChanged) {
        orderFields.payment_status = /iban|havale|eft/i.test(manualPayment) ? 'awaiting_dekont' : 'waiting';
      }
    }

    // Update customer record if fields exist
    if (Object.keys(customerFields).length > 0) {
      try {
        const { data: orderData } = await this.supabase.db
          .from('orders')
          .select('customer_id')
          .eq('id', id)
          .single();

        if (orderData?.customer_id) {
          const { error: customerUpdateError } = await this.supabase.db
            .from('customers')
            .update(customerFields)
            .eq('id', orderData.customer_id)
            .eq('tenant_id', tenantId);
          if (customerUpdateError) {
            if (customerFields.tax_office !== undefined && /tax_office/i.test(customerUpdateError.message)) {
              throw new BadRequestException(
                'Vergi dairesi alanı için veritabanı migration uygulanmalı (database/091_customer_tax_office.sql).',
              );
            }
            this.logger.error('Failed to update customer fields during order edit', customerUpdateError);
          }
        }
      } catch (e) {
        if (e instanceof BadRequestException) throw e;
        this.logger.error('Failed to update customer fields during order edit', e);
      }
    }

    // Update order record (items/payment engine tarafından işlendiyse boş update yapma)
    let data: Record<string, unknown> | null = null;
    if (Object.keys(orderFields).length > 0) {
      const { data: updated, error } = await this.supabase.db
        .from('orders')
        .update(orderFields)
        .eq('tenant_id', tenantId)
        .eq('id', id)
        .select()
        .single();
      if (error) throw new Error(error.message);
      data = updated as Record<string, unknown> | null;
    } else {
      const { data: current } = await this.supabase.db
        .from('orders')
        .select()
        .eq('tenant_id', tenantId)
        .eq('id', id)
        .single();
      data = current as Record<string, unknown> | null;
    }
    if (data) {
      const oldOrder = snapshotOrder || {};
      const oldCustomer = snapshotCustomer || {};
      const hasBody = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
      const changedFields: string[] = [];
      const addChange = (key: string, changed: boolean) => { if (changed) changedFields.push(key); };

      if (hasBody('customer_name')) addChange('customer_name', !sameText(body.customer_name, oldCustomer.name || oldOrder.customer_name));
      if (hasBody('customer_phone')) addChange('customer_phone', !samePhone(body.customer_phone, oldOrder.customer_phone || oldCustomer.phone));
      if (hasBody('customer_city')) addChange('customer_city', !sameText(body.customer_city, oldOrder.customer_city || oldCustomer.city));
      if (hasBody('customer_district')) addChange('customer_district', !sameText(body.customer_district, oldOrder.customer_district || oldCustomer.district));
      if (hasBody('customer_address')) addChange('customer_address', !sameText(body.customer_address, oldOrder.customer_address || oldCustomer.address));
      if (hasBody('customer_company')) addChange('customer_company', !sameText(body.customer_company, oldCustomer.company_name));
      if (hasBody('customer_identity')) addChange('customer_identity', !sameDigits(body.customer_identity, oldCustomer.identity_number));
      if (hasBody('customer_tax_office') || hasBody('tax_office')) {
        const taxOffice = hasBody('customer_tax_office') ? body.customer_tax_office : body.tax_office;
        addChange('customer_tax_office', !sameText(taxOffice, oldCustomer.tax_office));
      }
      if (hasBody('customer_note')) addChange('customer_note', !sameText(body.customer_note, oldOrder.customer_note || oldOrder.notes));
      if (hasBody('customer_birthday')) addChange('customer_birthday', !sameText(body.customer_birthday, oldCustomer.birth_date));
      if (hasBody('payment_method')) addChange('payment_method', !samePayment(body.payment_method, oldOrder.payment_method));
      if (hasBody('items')) {
        const nextItems = Array.isArray(body.items) ? body.items as Record<string, unknown>[] : [];
        addChange('items', !sameItems(snapshotItems, nextItems));
      }
      for (const key of ['status', 'payment_status', 'cargo_company', 'cargo_status', 'tracking_number']) {
        if (hasBody(key)) addChange(key, !sameText(body[key], oldOrder[key]));
      }

      if (changedFields.length > 0) {
        const changedFieldLabels = humanizeOrderFields(changedFields);
        this.eventBus.emit(
          SystemEvents.ORDER_UPDATED,
          tenantId,
          {
            orderId: id,
            orderNumber: (data as any).order_number,
            customerName: oldOrder.customer_name || (data as any).customer_name,
            channel: (data as any).channel,
            city: (data as any).customer_city || '',
            district: (data as any).customer_district || '',
            totalPrice: (data as any).total_price,
            changedFields,
            changeSummary: `Panelden güncellendi: ${changedFieldLabels.join(', ')}`,
            changeKey: `panel:${changedFields.join(',')}:${Math.floor(Date.now() / 60000)}`,
            description: `#${(data as any).order_number} - ${(data as any).customer_name || ''} - Panelden güncellendi`,
          },
          id,
        );
      }

      if (String(orderFields.status || '').toLowerCase() === 'cancelled') {
        this.eventBus.emit(
          SystemEvents.ORDER_CANCELLED,
          tenantId,
          {
            orderId: id,
            orderNumber: (data as any).order_number,
            customerName: (data as any).customer_name,
            channel: (data as any).channel,
            description: `#${(data as any).order_number} - ${(data as any).customer_name || ''} - Sipariş iptal edildi`,
          },
          id,
        );
      }

      const orderNum = (data as any).order_number ? `#${(data as any).order_number}` : '';
      await this.timeline.logEvent({
        tenantId, entityType: 'order', entityId: id,
        eventType: 'ORDER_UPDATED',
        description: `${orderNum} siparişi düzenlendi`,
        actorType: 'STAFF',
      });
    }
    return data;
  }

  @Roles('owner', 'manager', 'staff')
  @Delete(':tenantId/:id')
  async remove(@Param('tenantId') tenantId: string, @Param('id') id: string) {
    const { error } = await this.supabase.db
      .from('orders')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', id);
    if (error) throw new Error(error.message);

    await this.timeline.logEvent({
      tenantId, entityType: 'order', entityId: id,
      eventType: 'ORDER_CANCELLED',
      description: 'Sipariş silindi',
      actorType: 'STAFF',
    });

    return { deleted: true };
  }
}
