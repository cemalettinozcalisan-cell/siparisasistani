import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { parsePagination, pageMeta } from '../common/pagination';

@Injectable()
export class ConversationsService {
  private readonly logger = new Logger(ConversationsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async getConversationsPaged(params: {
    tenantId: string;
    pageRaw?: string;
    limitRaw?: string;
    channel?: string;
    q?: string;
    sessionId?: string;
  }) {
    const { tenantId, pageRaw, limitRaw, channel, q, sessionId } = params;
    const pageSize = Math.min(Math.max(parseInt(String(limitRaw || '10'), 10) || 10, 1), 100);
    let effectivePageRaw = pageRaw;

    if (sessionId) {
      const { data: target } = await this.supabase.db
        .from('conversation_sessions')
        .select('id, created_at')
        .eq('tenant_id', tenantId)
        .eq('id', sessionId)
        .maybeSingle();
      if (!target) return { items: [], ...pageMeta(0, 1, pageSize) };
      const { count: newer } = await this.supabase.db
        .from('conversation_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .gt('created_at', (target as Record<string, unknown>).created_at);
      effectivePageRaw = String(Math.floor((newer || 0) / pageSize) + 1);
    }

    const { page, pageSize: resolvedPageSize, from, to } = parsePagination(effectivePageRaw, limitRaw, 10, 100);
    const dbChannel = channel === 'voice' ? 'phone' : String(channel || '').toLowerCase();
    const safeQ = String(q || '').replace(/[,()]/g, ' ').trim();

    let matchingOrderIds: string[] = [];
    if (safeQ) {
      const { data: orderMatches } = await this.supabase.db
        .from('orders')
        .select('id')
        .eq('tenant_id', tenantId)
        .or(`order_number.ilike.%${safeQ}%,customer_name.ilike.%${safeQ}%`)
        .limit(500);
      matchingOrderIds = (orderMatches || []).map((order: Record<string, unknown>) => String(order.id || '')).filter(Boolean);
    }

    let query = this.supabase.db
      .from('conversation_sessions')
      .select(
        'id, channel, phone, status, call_status, session_label, session_data, order_id, created_at, ended_at, call_duration, ai_model',
        { count: 'exact' },
      )
      .eq('tenant_id', tenantId);

    if (dbChannel && ['phone', 'whatsapp', 'instagram', 'sms'].includes(dbChannel)) {
      query = query.eq('channel', dbChannel);
    }

    if (safeQ) {
      const parts = [
        `phone.ilike.%${safeQ}%`,
        `session_label.ilike.%${safeQ}%`,
        `session_data->>customer_name.ilike.%${safeQ}%`,
        `session_data->>shortSummary.ilike.%${safeQ}%`,
      ];
      if (matchingOrderIds.length) parts.push(`order_id.in.(${matchingOrderIds.join(',')})`);
      query = query.or(parts.join(','));
    }

    const { data, error, count } = await query
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      this.logger.warn(`Paged conversations query failed: ${error.message}`);
      return { items: [], ...pageMeta(0, page, resolvedPageSize) };
    }

    const rows = (data || []) as Record<string, any>[];
    const sessionIds = rows.map((row) => String(row.id || '')).filter(Boolean);
    const orderIds = Array.from(new Set(rows.map((row) => String(row.order_id || '')).filter(Boolean)));

    const [recordingsResult, ordersResult, activityResult] = await Promise.all([
      sessionIds.length
        ? this.supabase.db
          .from('call_recordings')
          .select('id, session_id, phone, direction, recording_url, duration_seconds, created_at')
          .eq('tenant_id', tenantId)
          .in('session_id', sessionIds)
          .order('created_at', { ascending: false })
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      orderIds.length
        ? this.supabase.db
          .from('orders')
          .select('id, order_number, total_price, customer_name')
          .eq('tenant_id', tenantId)
          .in('id', orderIds)
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      orderIds.length
        ? this.supabase.db
          .from('activity_logs')
          .select('entity_id, event_type, description, metadata, created_at')
          .eq('tenant_id', tenantId)
          .eq('event_type', 'ORDER_CREATED')
          .in('entity_id', orderIds)
          .order('created_at', { ascending: false })
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ]);

    const recordingsBySession = new Map<string, Record<string, unknown>>();
    for (const recording of (recordingsResult.data || []) as Record<string, unknown>[]) {
      const sid = String(recording.session_id || '');
      if (sid && !recordingsBySession.has(sid)) recordingsBySession.set(sid, recording);
    }
    const ordersById = new Map<string, Record<string, unknown>>();
    for (const order of (ordersResult.data || []) as Record<string, unknown>[]) {
      ordersById.set(String(order.id || ''), order);
    }
    const activityByOrder = new Map<string, Record<string, unknown>>();
    for (const activity of (activityResult.data || []) as Record<string, unknown>[]) {
      const oid = String(activity.entity_id || '');
      if (oid && !activityByOrder.has(oid)) activityByOrder.set(oid, activity);
    }

    const channelTypeMap: Record<string, string> = {
      phone: 'VOICE', sms: 'SMS', whatsapp: 'WHATSAPP', instagram: 'INSTAGRAM',
    };

    const items = rows.map((session) => {
      const sessionChannel = String(session.channel || 'phone');
      const orderId = String(session.order_id || '');
      const orderRow = orderId ? ordersById.get(orderId) : undefined;
      const activityOrder = orderId ? activityByOrder.get(orderId) : undefined;
      const recording = recordingsBySession.get(String(session.id || ''));

      let normalizedSummary: unknown = null;
      try {
        const parsed = typeof session.session_data === 'string'
          ? JSON.parse(session.session_data)
          : session.session_data;
        if (parsed && typeof parsed === 'object') {
          const summaryObj = { ...(parsed as Record<string, unknown>) };
          delete summaryObj.metrics;
          if (!summaryObj.customer_name) {
            const fallbackName = String(summaryObj.customerName || orderRow?.customer_name || '').trim();
            if (fallbackName) summaryObj.customer_name = fallbackName;
          }
          normalizedSummary = summaryObj;
        }
      } catch { /* özet parse edilemezse boş kalır */ }

      const hasOrder = !!session.order_id;
      return {
        id: session.id,
        type:
          sessionChannel === 'phone' ? 'call'
            : sessionChannel === 'whatsapp' ? 'whatsapp'
              : sessionChannel === 'instagram' ? 'instagram'
                : 'sms',
        channel: channelTypeMap[sessionChannel] || 'VOICE',
        phone: session.phone,
        sessionLabel: session.session_label,
        status: session.call_status || session.status,
        duration: session.call_duration || recording?.duration_seconds || null,
        recordingUrl: recording?.recording_url || null,
        aiModel: session.ai_model,
        hasOrder,
        orderNumber: orderRow?.order_number || null,
        orderTotal: orderRow?.total_price || null,
        orderInfo: orderRow ? {
          description: (activityOrder?.description as string) || '',
          orderNumber: orderRow.order_number,
          total: orderRow.total_price,
          metadata: activityOrder?.metadata,
        } : null,
        summary: normalizedSummary,
        createdAt: session.created_at,
        endedAt: session.ended_at,
      };
    });

    return { items, ...pageMeta(count || 0, page, resolvedPageSize) };
  }

  async getConversations(tenantId: string, limit = 50) {
    try {
      const [sessions, calls, instagramConvs, orders] = await Promise.all([
        this.supabase.db
          .from('conversation_sessions')
          .select('id, channel, phone, status, call_status, session_label, session_data, order_id, created_at, ended_at, call_duration, ai_model')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(limit),

        this.supabase.db
          .from('call_recordings')
          .select('id, session_id, phone, direction, recording_url, duration_seconds, created_at')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(limit),

        this.supabase.db
          .from('instagram_conversations')
          .select('id, instagram_user_id, username, status, created_at')
          .eq('tenant_id', tenantId)
          .eq('status', 'active')
          .order('created_at', { ascending: false })
          .limit(limit),

        this.supabase.db
          .from('activity_logs')
          .select('entity_id, event_type, description, metadata, created_at')
          .eq('tenant_id', tenantId)
          .eq('event_type', 'ORDER_CREATED')
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      const orderMap = new Map<string, Record<string, unknown>>();
      (orders.data || []).forEach((o: Record<string, unknown>) => {
        orderMap.set(o.entity_id as string, o);
      });
      // Also fetch orders table for direct order_id lookup
      const orderIds = (sessions.data || [])
        .map((s: any) => s.order_id).filter(Boolean) as string[];
      let ordersById = new Map<string, Record<string, unknown>>();
      if (orderIds.length > 0) {
        const { data: orderRows } = await this.supabase.db
          .from('orders')
          .select('id, order_number, total_price, customer_name')
          .eq('tenant_id', tenantId)
          .in('id', orderIds).limit(orderIds.length);
        (orderRows || []).forEach((o: Record<string, unknown>) => {
          ordersById.set(o.id as string, o);
        });
      }

      const results: Record<string, unknown>[] = [];
      const seen = new Set<string>();

      const channelTypeMap: Record<string, string> = {
        phone: 'VOICE', sms: 'SMS', whatsapp: 'WHATSAPP', instagram: 'INSTAGRAM',
      };

      // Merge sessions (phone + sms)
      for (const s of sessions.data || []) {
        const sessionChannel = (s as any).channel || 'phone';
        const key = `${s.id}-${(s as any).created_at}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const recording = (calls.data || []).find((c: Record<string, unknown>) => c.session_id === s.id);
        const sessionData = s as any;
        const hasOrder = !!sessionData.order_id;
        const orderRow = hasOrder ? ordersById.get(sessionData.order_id) : null;
        const activityOrder = orderMap.get(sessionData.order_id as string);
        let normalizedSummary: unknown = sessionData.session_data;
        try {
          const parsed = typeof sessionData.session_data === 'string'
            ? JSON.parse(sessionData.session_data)
            : sessionData.session_data;
          if (parsed && typeof parsed === 'object') {
            const summaryObj = parsed as Record<string, unknown>;
            if (!summaryObj.customer_name) {
              const fallbackName = String(
                summaryObj.customerName || orderRow?.customer_name || '',
              ).trim();
              if (fallbackName) summaryObj.customer_name = fallbackName;
            }
            normalizedSummary = summaryObj;
          }
        } catch {
          /* özet parse edilemezse ham değeri koru */
        }

        results.push({
          id: s.id,
          type:
            sessionChannel === 'phone' ? 'call'
              : sessionChannel === 'whatsapp' ? 'whatsapp'
                : sessionChannel === 'instagram' ? 'instagram'
                  : 'sms',
          channel: channelTypeMap[sessionChannel] || 'VOICE',
          phone: sessionData.phone,
          sessionLabel: sessionData.session_label,
          status: sessionData.call_status || sessionData.status,
          duration: sessionData.call_duration || recording?.duration_seconds || null,
          recordingUrl: recording?.recording_url || null,
          aiModel: sessionData.ai_model,
          hasOrder,
          orderNumber: orderRow?.order_number || null,
          orderTotal: orderRow?.total_price || null,
          orderInfo: orderRow ? {
            description: (activityOrder?.description as string) || '',
            orderNumber: orderRow.order_number,
            total: orderRow.total_price,
            metadata: activityOrder?.metadata,
          } : null,
          summary: normalizedSummary || null,
          createdAt: sessionData.created_at,
          endedAt: sessionData.ended_at,
        });
      }

      // WhatsApp konuşmaları oturumlardan (conversation_sessions) gelir.
      // Eski `wa-<conversationId>` grupları kaldırıldı: mükerrer ve mock detay dönüyordu.

      // Instagram conversations: aynı IGSID için oturum kaydı varsa
      // ayrıca "ig-<conversationId>" hayalet kaydı üretme.
      const instagramSessionPhones = new Set(
        (sessions.data || [])
          .filter((s: any) => String(s.channel || '').toLowerCase() === 'instagram')
          .map((s: any) => String(s.phone || '')),
      );
      for (const ig of instagramConvs.data || []) {
        const key = `ig-${ig.id}-${ig.created_at}`;
        if (seen.has(key)) continue;
        if (instagramSessionPhones.has(String((ig as any).instagram_user_id || ''))) continue;
        seen.add(key);

        results.push({
          id: `ig-${ig.id}`,
          type: 'instagram',
          channel: 'INSTAGRAM',
          phone: (ig as any).instagram_user_id,
          username: (ig as any).username || 'Instagram Kullanıcısı',
          status: 'active',
          messageCount: 0,
          lastMessage: '',
          createdAt: (ig as any).created_at,
        });
      }

      // Sort by created_at descending
      results.sort((a, b) => new Date(b.createdAt as string).getTime() - new Date(a.createdAt as string).getTime());

      return results.slice(0, limit);
    } catch (e) {
      this.logger.warn('Supabase query failed, returning mock data');
      return this.getMockConversations();
    }
  }

  private getMockConversations(): Record<string, unknown>[] {
    const now = Date.now();
    return [
      { id: 'mock-call-1', type: 'call', channel: 'VOICE', phone: '05321234567', sessionLabel: 'SESSION-20260812-0001', status: 'COMPLETED', duration: 272, recordingUrl: null, hasOrder: true, orderInfo: { description: '2 kg Kangal Sucuk + 1 kg Pastırma', metadata: { total: '950 TL' } }, summary: JSON.stringify({ shortSummary: 'Mehmet Yılmaz 2 kg Kangal Sucuk ve 1 kg Pastırma siparişi verdi. Adres Ankara/Etimesgut, ödeme IBAN. Görüşme sorunsuz tamamlandı.', sentiment: 'HAPPY', sentiment_score: 92, products: ['Kangal Sucuk - 2 kg', 'Pastırma - 1 kg'], payment_method: 'IBAN', address: 'Ankara/Etimesgut', customer_name: 'Mehmet Yılmaz', ai_errors: [], needs_human: false }), createdAt: new Date(now - 1800000).toISOString(), endedAt: new Date(now - 1528000).toISOString(), lastMessage: '' },
      { id: 'mock-call-2', type: 'call', channel: 'VOICE', phone: '05339876543', sessionLabel: 'SESSION-20260812-0002', status: 'COMPLETED', duration: 145, recordingUrl: null, hasOrder: true, orderInfo: { description: '3 kg Lokum', metadata: { total: '750 TL' } }, summary: JSON.stringify({ shortSummary: 'Ayşe Demir 3 kg karışık lokum sipariş etti. Kredi kartı ile ödeme yapıldı.', sentiment: 'HAPPY', sentiment_score: 88, products: ['Lokum - 3 kg'], payment_method: 'KAPIDA_KART', address: 'İstanbul/Kadıköy', customer_name: 'Ayşe Demir', ai_errors: [], needs_human: false }), createdAt: new Date(now - 7200000).toISOString(), endedAt: new Date(now - 7055000).toISOString(), lastMessage: '' },
      { id: 'mock-call-3', type: 'call', channel: 'VOICE', phone: '05321234567', sessionLabel: 'SESSION-20260812-0003', status: 'COMPLETED', duration: 198, recordingUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3', hasOrder: true, orderInfo: { description: '1 kg Bükme', metadata: { total: '200 TL' } }, summary: JSON.stringify({ shortSummary: 'Ali Korkmaz 1 kg bükme siparişi verdi. Görüşme sırasında kargo süresi hakkında soru sordu, AI doğru bilgi verdi.', sentiment: 'NEUTRAL', sentiment_score: 65, products: ['Bükme - 1 kg'], payment_method: 'IBAN', address: 'Bursa/Osmangazi', customer_name: 'Ali Korkmaz', ai_errors: [], needs_human: false }), createdAt: new Date(now - 14400000).toISOString(), endedAt: new Date(now - 14202000).toISOString(), lastMessage: '' },
      { id: 'mock-call-4', type: 'call', channel: 'VOICE', phone: '05431234567', sessionLabel: 'SESSION-20260812-0004', status: 'FAILED', duration: 32, recordingUrl: null, hasOrder: false, orderInfo: null, summary: JSON.stringify({ shortSummary: 'Müşteri kargo gecikmesinden şikayetçi. Geçen haftaki siparişin hala ulaşmadığını belirtti.', sentiment: 'ANGRY', sentiment_score: 15, products: [], payment_method: 'BELIRSIZ', address: '', customer_name: 'Fatma Şahin', ai_errors: ['AI müşterinin öfkesini yatıştıramadı'], needs_human: true }), createdAt: new Date(now - 21600000).toISOString(), endedAt: new Date(now - 21568000).toISOString(), lastMessage: '' },
      { id: 'mock-call-5', type: 'sms', channel: 'SMS', phone: '05351234567', sessionLabel: 'SESSION-20260812-0005', status: 'COMPLETED', duration: null, recordingUrl: null, hasOrder: true, orderInfo: { description: '2 kg Yumurta', metadata: { total: '120 TL' } }, summary: JSON.stringify({ shortSummary: 'SMS ile 2 kg yumurta siparişi alındı. Kapıda nakit ödeme.', sentiment: 'NEUTRAL', sentiment_score: 70, products: ['Yumurta - 2 kg'], payment_method: 'KAPIDA_NAKIT', address: 'İzmir/Karşıyaka', customer_name: 'SMS Müşterisi', ai_errors: [], needs_human: false }), createdAt: new Date(now - 36000000).toISOString(), endedAt: null, lastMessage: '' },
      { id: 'wa-demo-1', type: 'whatsapp', channel: 'WHATSAPP', phone: '05451112233', sessionLabel: null, status: 'COMPLETED', duration: null, recordingUrl: null, hasOrder: true, orderInfo: { description: '1 kg Cevizli Sucuk + 500gr Pastırma', metadata: { total: '520 TL' } }, summary: JSON.stringify({ shortSummary: 'Zeynep Kaya WhatsApp üzerinden 1 kg cevizli sucuk ve 500gr pastırma siparişi verdi.', sentiment: 'HAPPY', sentiment_score: 90, products: ['Cevizli Sucuk - 1 kg', 'Pastırma - 500 gr'], payment_method: 'IBAN', address: 'Antalya/Muratpaşa', customer_name: 'Zeynep Kaya', ai_errors: [], needs_human: false }), createdAt: new Date(now - 5400000).toISOString(), endedAt: null, lastMessage: 'Tamam teşekkür ederim' },
      { id: 'ig-demo-1', type: 'instagram', channel: 'INSTAGRAM', phone: '05559876543', username: 'canyildiz', sessionLabel: null, status: 'COMPLETED', duration: null, recordingUrl: null, hasOrder: false, orderInfo: null, summary: JSON.stringify({ shortSummary: 'Can Yıldız Instagram DM üzerinden fiyat sordu, AI ürün kataloğunu ve fiyatları paylaştı. Siparişe dönüşmedi.', sentiment: 'NEUTRAL', sentiment_score: 72, products: [], payment_method: 'BELIRSIZ', address: '', customer_name: 'Can Yıldız', ai_errors: [], needs_human: false }), createdAt: new Date(now - 9000000).toISOString(), endedAt: null, lastMessage: '' },
    ];
  }
}
