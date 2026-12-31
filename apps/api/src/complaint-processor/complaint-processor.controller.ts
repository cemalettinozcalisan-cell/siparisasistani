import { Controller, Post, Get, Patch, Body, Param, Query, Logger } from '@nestjs/common';
import { ComplaintProcessorService, AiComplaintInput } from './complaint-processor.service';
import { SupabaseService } from '../common/supabase.client';
import { TimelineService } from '../timeline/timeline.service';
import { OutboundService } from '../messages/outbound.service';
import { cleanOptionalText } from '../common/optional-text';
import { parsePagination, pageMeta } from '../common/pagination';

@Controller('complaints')
export class ComplaintProcessorController {
  private readonly logger = new Logger(ComplaintProcessorController.name);

  constructor(
    private readonly processor: ComplaintProcessorService,
    private readonly supabase: SupabaseService,
    private readonly timeline: TimelineService,
    private readonly outbound: OutboundService,
  ) {}

  @Post('create-from-ai')
  async createFromAi(@Body() body: AiComplaintInput) {
    return this.processor.process(body);
  }

  /** "Talep & İstek" listesi — complaints tablosundan, müşteri bilgisiyle zenginleştirilmiş */
  @Get(':tenantId')
  async list(
    @Param('tenantId') tenantId: string,
    @Query('paged') paged?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('tab') tab?: string,
    @Query('q') q?: string,
  ) {
    if (paged === '1' || paged === 'true') {
      return this.listPaged(tenantId, page, limit, tab, q);
    }
    const { data, error } = await this.supabase.db
      .from('complaints')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      this.logger.error(`Complaint list failed: ${error.message}`);
      return { success: false, message: error.message };
    }

    const rows = (data || []) as Record<string, any>[];

    // Telefon ile müşteri adres/şehir + analiz eşleştir
    const phones = [...new Set(rows.map((r) => String(r.customer_phone || '').trim()).filter(Boolean))];
    let customerIndex: Record<string, Record<string, unknown>> = {};
    if (phones.length) {
      const { data: custRows } = await this.supabase.db
        .from('customers')
        .select('phone, id, name, address, city')
        .in('phone', phones);
      for (const row of custRows || []) {
        customerIndex[String((row as any).phone)] = row as Record<string, unknown>;
      }
    }

    // Müşteri sipariş analizi — order_count, total_spent, avg_basket, last_order_days, segment, risk
    const customerIds = [...new Set(Object.values(customerIndex).map((c) => String((c as any).id || '')).filter(Boolean))];
    const orderAgg: Record<string, { count: number; total: number; lastAt: number }> = {};
    if (customerIds.length) {
      const { data: orderRows } = await this.supabase.db
        .from('orders')
        .select('customer_id, total_price, created_at')
        .in('customer_id', customerIds)
        .order('created_at', { ascending: false });
      for (const o of orderRows || []) {
        const cid = String((o as any).customer_id);
        if (!orderAgg[cid]) orderAgg[cid] = { count: 0, total: 0, lastAt: 0 };
        orderAgg[cid].count += 1;
        orderAgg[cid].total += Number((o as any).total_price || 0);
        if (!orderAgg[cid].lastAt) orderAgg[cid].lastAt = new Date((o as any).created_at).getTime() || 0;
      }
    }

    const analyze = (phone: string) => {
      const cust = customerIndex[phone] || {};
      const agg = orderAgg[String((cust as any).id || '')];
      const orderCount = agg?.count || 0;
      const totalSpent = agg?.total || 0;
      const avgBasket = orderCount > 0 ? Math.round(totalSpent / orderCount) : 0;
      const lastOrderDays = agg?.lastAt
        ? Math.floor((Date.now() - agg.lastAt) / (1000 * 60 * 60 * 24))
        : null;

      let segment = 'Yeni';
      if (totalSpent >= 50000) segment = 'VIP';
      else if (orderCount >= 10) segment = 'Sadık';
      else if (orderCount <= 1) segment = 'Yeni';
      else segment = 'Aktif';

      let risk = 'Düşük';
      if (lastOrderDays == null) risk = 'Bilinmiyor';
      else if (lastOrderDays > 180) risk = 'Yüksek';
      else if (lastOrderDays > 90) risk = 'Orta';

      return { order_count: orderCount, total_spent: totalSpent, avg_basket: avgBasket, last_order_days: lastOrderDays, segment, risk };
    };

    return rows.map((r) => {
      const phone = String(r.customer_phone || '').trim();
      const cust = customerIndex[phone] || {};
      const analysis = analyze(phone);
      return {
        id: r.id,
        ticket_number: r.ticket_number || '',
        channel: r.channel || 'phone',
        category: r.category || 'general',
        status: r.status || 'open', // open | resolved
        severity: String(r.severity || 'medium').toUpperCase(),
        description: r.description || '',
        session_id: r.session_id || null,
        customer_name: r.customer_name || String(cust.name || ''),
        customer_phone: r.customer_phone || '',
        customer_address: String(cust.address || ''),
        customer_city: String(cust.city || ''),
        customer_analysis: analysis,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });
  }

  private async listPaged(tenantId: string, pageRaw?: string, limitRaw?: string, tab?: string, q?: string) {
    const { page, pageSize, from, to } = parsePagination(pageRaw, limitRaw, 10, 100);
    const activeTab = ['all', 'open', 'high', 'resolved'].includes(String(tab || '')) ? String(tab) : 'all';

    let query = this.supabase.db
      .from('complaints')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId);

    if (activeTab === 'open') {
      query = query.neq('status', 'resolved');
    } else if (activeTab === 'high') {
      query = query.neq('status', 'resolved').in('severity', ['high', 'critical', 'HIGH', 'CRITICAL']);
    } else if (activeTab === 'resolved') {
      query = query.eq('status', 'resolved');
    }

    const safeQ = String(q || '').replace(/[,()]/g, ' ').trim();
    if (safeQ) {
      query = query.or(`description.ilike.%${safeQ}%,customer_name.ilike.%${safeQ}%`);
    }

    const [listResult, statsResult] = await Promise.all([
      query.order('created_at', { ascending: false }).range(from, to),
      this.supabase.db
        .from('complaints')
        .select('id, status, severity')
        .eq('tenant_id', tenantId),
    ]);

    const statsRows = (statsResult.data || []) as Record<string, unknown>[];
    const counts = { all: statsRows.length, open: 0, high: 0, resolved: 0 };
    statsRows.forEach((row) => {
      if (String(row.status || '') === 'resolved') {
        counts.resolved += 1;
      } else {
        counts.open += 1;
        const severity = String(row.severity || '').toLowerCase();
        if (severity === 'high' || severity === 'critical') counts.high += 1;
      }
    });

    if (listResult.error) {
      this.logger.error(`Paged complaint list failed: ${listResult.error.message}`);
      return { items: [], ...pageMeta(0, page, pageSize), counts };
    }

    const rows = (listResult.data || []) as Record<string, any>[];
    const phones = [...new Set(rows.map((r) => String(r.customer_phone || '').trim()).filter(Boolean))];
    const customerIndex: Record<string, Record<string, unknown>> = {};
    if (phones.length) {
      const { data: custRows } = await this.supabase.db
        .from('customers')
        .select('phone, id, name, address, city')
        .in('phone', phones);
      for (const row of custRows || []) {
        customerIndex[String((row as any).phone)] = row as Record<string, unknown>;
      }
    }

    const customerIds = [...new Set(Object.values(customerIndex).map((c) => String((c as any).id || '')).filter(Boolean))];
    const orderAgg: Record<string, { count: number; total: number; lastAt: number }> = {};
    if (customerIds.length) {
      const { data: orderRows } = await this.supabase.db
        .from('orders')
        .select('customer_id, total_price, created_at')
        .in('customer_id', customerIds)
        .order('created_at', { ascending: false });
      for (const o of orderRows || []) {
        const cid = String((o as any).customer_id);
        if (!orderAgg[cid]) orderAgg[cid] = { count: 0, total: 0, lastAt: 0 };
        orderAgg[cid].count += 1;
        orderAgg[cid].total += Number((o as any).total_price || 0);
        if (!orderAgg[cid].lastAt) orderAgg[cid].lastAt = new Date((o as any).created_at).getTime() || 0;
      }
    }

    const analyze = (phone: string) => {
      const cust = customerIndex[phone] || {};
      const agg = orderAgg[String((cust as any).id || '')];
      const orderCount = agg?.count || 0;
      const totalSpent = agg?.total || 0;
      const avgBasket = orderCount > 0 ? Math.round(totalSpent / orderCount) : 0;
      const lastOrderDays = agg?.lastAt
        ? Math.floor((Date.now() - agg.lastAt) / (1000 * 60 * 60 * 24))
        : null;

      let segment = 'Yeni';
      if (totalSpent >= 50000) segment = 'VIP';
      else if (orderCount >= 10) segment = 'Sadık';
      else if (orderCount <= 1) segment = 'Yeni';
      else segment = 'Aktif';

      let risk = 'Düşük';
      if (lastOrderDays == null) risk = 'Bilinmiyor';
      else if (lastOrderDays > 180) risk = 'Yüksek';
      else if (lastOrderDays > 90) risk = 'Orta';

      return { order_count: orderCount, total_spent: totalSpent, avg_basket: avgBasket, last_order_days: lastOrderDays, segment, risk };
    };

    const items = rows.map((r) => {
      const phone = String(r.customer_phone || '').trim();
      const cust = customerIndex[phone] || {};
      const analysis = analyze(phone);
      return {
        id: r.id,
        ticket_number: r.ticket_number || '',
        channel: r.channel || 'phone',
        category: r.category || 'general',
        status: r.status || 'open',
        severity: String(r.severity || 'medium').toUpperCase(),
        description: r.description || '',
        session_id: r.session_id || null,
        customer_name: r.customer_name || String(cust.name || ''),
        customer_phone: r.customer_phone || '',
        customer_address: String(cust.address || ''),
        customer_city: String(cust.city || ''),
        customer_analysis: analysis,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });

    return { items, ...pageMeta(listResult.count || 0, page, pageSize), counts };
  }

  /**
   * "Çözüldü Olarak İşaretle" — esnaf notu müşteriye otomatik gönderilir.
   * Not önce WhatsApp ile denenir; başarısızsa SMS fallback yapılır.
   */
  @Patch(':id/resolve')
  async resolve(@Param('id') id: string, @Body() body: { tenantId: string; note?: string }) {
    const { tenantId, note } = body;
    if (!tenantId || !id) return { success: false, message: 'tenantId ve id zorunlu.' };
    const trimmedNote = String(note || '').trim();

    try {
      const { data: complaint } = await this.supabase.db
        .from('complaints')
        .select('*')
        .eq('id', id)
        .eq('tenant_id', tenantId)
        .maybeSingle();

      if (!complaint) return { success: false, message: 'Talep bulunamadı.' };

      await this.supabase.db
        .from('complaints')
        .update({ status: 'resolved', updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('tenant_id', tenantId);

      const resolvedName = await this.resolveCustomerName(tenantId, complaint as Record<string, unknown>);
      const displayName = resolvedName || complaint.customer_name || 'Bilinmiyor';

      // Timeline: çözüldü
      await this.timeline.logEvent({
        tenantId,
        entityType: 'complaint',
        entityId: id,
        eventType: 'COMPLAINT_RESOLVED',
        description: `Talep çözüldü${trimmedNote ? ` — Not: ${trimmedNote}` : ''} (${displayName})`,
        metadata: { ticket_number: complaint.ticket_number, note: trimmedNote || null },
        channel: 'SYSTEM',
        actorType: 'STAFF',
      });

      let messageSent = false;
      let deliveryChannel: 'whatsapp' | 'sms' | null = null;
      let messageError: string | null = null;
      let messageSkipped = false;

      const phone = String(complaint.customer_phone || '').trim();
      if (trimmedNote && phone) {
        const greeting = resolvedName ? `Merhaba ${resolvedName},` : 'Merhaba,';
        const message = `${greeting} talebiniz çözümlenmiştir. ${trimmedNote}`.trim();
        const trySend = async (channel: 'whatsapp' | 'sms'): Promise<{ success: boolean; error?: string }> => {
          try {
            const result = await this.outbound.send({
              tenantId,
              channel,
              to: phone,
              body: message,
              orderId: complaint.order_id || undefined,
            });
            return { success: result.success, error: result.error };
          } catch (err) {
            return { success: false, error: (err as Error).message };
          }
        };

        this.logger.log(`Complaint resolve note sending to ${phone} (ticket ${complaint.ticket_number || id})`);
        const whatsapp = await trySend('whatsapp');
        if (whatsapp.success) {
          messageSent = true;
          deliveryChannel = 'whatsapp';
        } else {
          this.logger.warn(`Complaint resolve WhatsApp failed for ${phone}: ${whatsapp.error || 'unknown'}; SMS fallback`);
          const sms = await trySend('sms');
          if (sms.success) {
            messageSent = true;
            deliveryChannel = 'sms';
          } else {
            messageError = `WhatsApp: ${whatsapp.error || 'bilinmiyor'} | SMS: ${sms.error || 'bilinmiyor'}`;
            this.logger.error(`Complaint resolve message failed for ${phone}: ${messageError}`);
          }
        }
      } else if (trimmedNote) {
        messageError = 'Müşteri telefonu yok';
      } else {
        messageSkipped = true;
      }

      return {
        success: true,
        messageSent,
        deliveryChannel,
        messageSkipped,
        messageError,
      };
    } catch (err) {
      this.logger.error(`Complaint resolve failed: ${(err as Error).message}`);
      return { success: false, message: `Çözülürken hata: ${(err as Error).message}` };
    }
  }

  private async resolveCustomerName(tenantId: string, complaint: Record<string, unknown>): Promise<string> {
    const direct = cleanOptionalText(complaint.customer_name);
    if (direct) return direct;

    const phone = String(complaint.customer_phone || '').replace(/\D/g, '');
    if (phone) {
      const variants = new Set<string>([phone]);
      if (phone.startsWith('90') && phone.length === 12) {
        variants.add(`0${phone.slice(2)}`);
        variants.add(phone.slice(2));
      } else if (phone.startsWith('0') && phone.length === 11) {
        variants.add(`90${phone.slice(1)}`);
        variants.add(phone.slice(1));
      } else if (phone.length === 10) {
        variants.add(`90${phone}`);
        variants.add(`0${phone}`);
      }
      try {
        const { data } = await this.supabase.db
          .from('customers')
          .select('name')
          .eq('tenant_id', tenantId)
          .in('phone', [...variants])
          .limit(1)
          .maybeSingle();
        const name = cleanOptionalText((data as { name?: unknown } | null)?.name);
        if (name) return name;
      } catch { /* session fallback */ }
    }

    const orderId = String(complaint.order_id || '');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
      try {
        const { data } = await this.supabase.db
          .from('orders')
          .select('customer_name')
          .eq('id', orderId)
          .maybeSingle();
        const name = cleanOptionalText((data as { customer_name?: unknown } | null)?.customer_name);
        if (name) return name;
      } catch { /* session fallback */ }
    }

    const sessionId = String(complaint.session_id || '');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      try {
        const { data } = await this.supabase.db
          .from('conversation_sessions')
          .select('session_data')
          .eq('id', sessionId)
          .maybeSingle();
        const raw = (data as { session_data?: unknown } | null)?.session_data;
        let sessionData: Record<string, unknown> = {};
        try {
          sessionData = typeof raw === 'string' ? JSON.parse(raw) : ((raw as Record<string, unknown>) || {});
        } catch { sessionData = {}; }
        const name = cleanOptionalText(sessionData.customerName);
        if (name) return name;
      } catch { /* no name */ }
    }

    return '';
  }
}
