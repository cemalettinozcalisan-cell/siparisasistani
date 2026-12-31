import { Controller, Get, Post, Param, Query, Body, Logger, UseGuards } from '@nestjs/common';
import { ConversationsService } from './conversations.service';
import { SupabaseService } from '../common/supabase.client';
import { TenantGuard } from '../auth/tenant.guard';
import { Roles } from '../auth/roles.decorator';

const MOCK_AUDIT = [
  { user_message: 'Merhaba 2 kilo sucuk istiyorum', raw_response: '{"intent":"ORDER","reply":"Merhaba, siparişinizi alabilir miyim? Adınız ve soyadınız nedir?","customer":{"name":""}}', confidence: 95, created_at: new Date().toISOString() },
  { user_message: 'Ahmet Yılmaz', raw_response: '{"intent":"ORDER","reply":"Teşekkürler Ahmet Bey. 2 kg sucuk siparişinizi onaylıyor musunuz?","customer":{"name":"Ahmet Yılmaz"}}', confidence: 92, created_at: new Date(Date.now() + 10000).toISOString() },
  { user_message: 'Evet onaylıyorum', raw_response: '{"intent":"CONFIRM","reply":"Harika! Siparişiniz alındı. Toplam 600 TL. Teslimat için adresinizi alabilir miyim?","customer":{"name":"Ahmet Yılmaz"}}', confidence: 97, created_at: new Date(Date.now() + 20000).toISOString() },
];

const MOCK_WHATSAPP = [
  { id: 'w1', direction: 'incoming', body: 'Merhaba ürünleriniz var mı?', created_at: new Date(Date.now() - 300000).toISOString() },
  { id: 'w2', direction: 'outgoing', body: 'Merhaba! Evet, sucuk, lokum, bükme ve yumurta çeşitlerimiz mevcut. Ne kadar sipariş vermek istersiniz?', created_at: new Date(Date.now() - 280000).toISOString() },
  { id: 'w3', direction: 'incoming', body: '2 kilo sucuk alabilir miyim?', created_at: new Date(Date.now() - 240000).toISOString() },
  { id: 'w4', direction: 'outgoing', body: 'Tabii, 2 kg sucuk siparişiniz alınmıştır. Toplam 600 TL. Teslimat adresinizi öğrenebilir miyim?', created_at: new Date(Date.now() - 200000).toISOString() },
  { id: 'w5', direction: 'incoming', body: 'Tamam teslim adresim aynı', created_at: new Date(Date.now() - 120000).toISOString() },
];

@UseGuards(TenantGuard)
@Controller('conversations')
export class ConversationsController {
  private readonly logger = new Logger(ConversationsController.name);
  constructor(
    private readonly service: ConversationsService,
    private readonly supabase: SupabaseService,
  ) {}

  @Roles('owner', 'manager', 'staff')
  @Get(':tenantId')
  async list(
    @Param('tenantId') tenantId: string,
    @Query('limit') limit?: string,
    @Query('paged') paged?: string,
    @Query('page') page?: string,
    @Query('channel') channel?: string,
    @Query('q') q?: string,
    @Query('session_id') sessionId?: string,
  ) {
    if (paged === '1' || paged === 'true') {
      return this.service.getConversationsPaged({
        tenantId,
        pageRaw: page,
        limitRaw: limit,
        channel,
        q,
        sessionId,
      });
    }
    const safeLimit = Math.min(Math.max(parseInt(limit || '50') || 50, 1), 100);
    return this.service.getConversations(tenantId, safeLimit);
  }

  @Roles('owner', 'manager', 'staff')
  @Get('detail/:tenantId/:sessionId')
  async detail(@Param('tenantId') tenantId: string, @Param('sessionId') sessionId: string) {
    try {
      // Instagram sohbetleri instagram_conversations/instagram_messages üzerinden gösterilir.
      if (sessionId.startsWith('ig-')) {
        const igConvId = sessionId.slice(3);
        const { data: igConv } = await this.supabase.db
          .from('instagram_conversations')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('id', igConvId)
          .maybeSingle();
        if (!igConv) return { session: null, recording: null, transcript: [], whatsappMessages: [] };

        const { data: igMessages } = await this.supabase.db
          .from('instagram_messages')
          .select('id, direction, body, created_at')
          .eq('tenant_id', tenantId)
          .eq('conversation_id', igConvId)
          .order('created_at', { ascending: true })
          .limit(500);

        const messages = ((igMessages || []) as Record<string, unknown>[]).map((m) => ({
          id: String(m.id || ''),
          direction: String(m.direction || ''),
          body: String(m.body || ''),
          mediaUrl: undefined,
          createdAt: String(m.created_at || ''),
        }));
        const conv = igConv as Record<string, unknown>;

        return {
          session: {
            id: sessionId,
            channel: 'instagram',
            phone: String(conv.instagram_user_id || ''),
            username: String(conv.username || ''),
            status: String(conv.status || 'active'),
            session_label: String(conv.username || ''),
            created_at: conv.created_at,
          },
          recording: null,
          transcript: messages.map((m) => ({
            user_message: m.direction === 'incoming' ? m.body : '',
            raw_response: m.direction === 'outgoing' ? m.body : '',
            confidence: 0,
            created_at: m.createdAt,
          })),
          whatsappMessages: messages,
        };
      }

      const { data: session } = await this.supabase.db
        .from('conversation_sessions')
        .select('*, messages, session_data')
        .eq('tenant_id', tenantId)
        .eq('id', sessionId)
        .maybeSingle();

      if (!session) {
        if (/^(mock-|ig-|3333)/.test(sessionId)) return this.getMockDetail(sessionId);
        return { session: null, recording: null, transcript: [], whatsappMessages: [] };
      }

      // Get recording (from call_recordings or session fallback)
      const { data: recordings } = await this.supabase.db
        .from('call_recordings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('session_id', sessionId)
        .order('created_at', { ascending: false })
        .limit(1);

      const recording = recordings?.[0] || null;
      const recordingUrl = recording?.recording_url || (session as any).call_recording_url || null;

      // Get audit logs for transcript (filtered by session_id)
      const { data: audits } = await this.supabase.db
        .from('ai_audit_logs')
        .select('user_message, raw_response, confidence, parsed_json, created_at')
        .eq('tenant_id', tenantId)
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true })
        .limit(50);

      const sessionChannel = (session as any).channel;

      // Build transcript from session.messages when no audit logs exist (seed/test data)
      let transcript = audits || [];
      let sessionMessages = (session as any).messages as
        | Array<{ role?: string; content?: string }>
        | string
        | null;
      if (typeof sessionMessages === 'string') {
        try {
          sessionMessages = JSON.parse(sessionMessages);
        } catch {
          sessionMessages = [];
        }
      }
      if (transcript.length === 0 && Array.isArray(sessionMessages) && sessionMessages.length > 0) {
        transcript = sessionMessages.map((m) => ({
          user_message: m.content || '',
          raw_response: m.role === 'user' || m.role === 'customer' ? ' ' : null,
          system_prompt: null,
          confidence: 0,
          parsed_json: null,
          created_at: (session as any).created_at || new Date().toISOString(),
        }));
      }

      // WhatsApp: gerçek mesaj tablosunu kullan; audit yalnızca fallback.
      // Instagram: oturumun IGSID'si üzerinden gerçek DM tablosunu kullan.
      if (sessionChannel === 'instagram') {
        const igUserId = String((session as any).phone || '').trim();
        if (igUserId) {
          const { data: igConv } = await this.supabase.db
            .from('instagram_conversations')
            .select('id')
            .eq('tenant_id', tenantId)
            .eq('instagram_user_id', igUserId)
            .maybeSingle();
          if (igConv?.id) {
            const messageWindow = await this.resolveSessionMessageWindow(tenantId, session as Record<string, unknown>);
            let query = this.supabase.db
              .from('instagram_messages')
              .select('id, direction, body, created_at')
              .eq('tenant_id', tenantId)
              .eq('conversation_id', igConv.id)
              .order('created_at', { ascending: true })
              .limit(500);
            if (messageWindow.start) query = query.gte('created_at', messageWindow.start);
            if (messageWindow.end) query = query.lte('created_at', messageWindow.end);
            const { data: actualMessages } = await query;
            if (actualMessages?.length) {
              transcript = actualMessages.map((m: any) => ({
                id: m.id,
                user_message: m.direction === 'incoming' ? String(m.body || '') : '',
                raw_response: m.direction === 'outgoing' ? String(m.body || '') : null,
                confidence: 0,
                parsed_json: null,
                created_at: m.created_at,
              }));
            }
          }
        }
      }

      let waMessages: any[] = [];
      if (sessionChannel === 'whatsapp') {
        const sessionPhone = String((session as any).phone || '').trim();
        if (sessionPhone) {
          const { data: waConvs } = await this.supabase.db
            .from('whatsapp_conversations')
            .select('id')
            .eq('tenant_id', tenantId)
            .eq('phone', sessionPhone);
          const convIds = (waConvs || [])
            .map((c: Record<string, unknown>) => String(c.id || ''))
            .filter(Boolean);
          if (convIds.length) {
            const messageWindow = await this.resolveSessionMessageWindow(tenantId, session as Record<string, unknown>);
            let query = this.supabase.db
              .from('whatsapp_messages')
              .select('id, direction, body, message, media_url, created_at')
              .eq('tenant_id', tenantId)
              .in('conversation_id', convIds)
              .order('created_at', { ascending: true })
              .limit(500);
            if (messageWindow.start) query = query.gte('created_at', messageWindow.start);
            if (messageWindow.end) query = query.lte('created_at', messageWindow.end);
            const { data: actualMessages } = await query;
            waMessages = (actualMessages || []) as any[];
          }
        }
      }
      if (sessionChannel === 'whatsapp' && waMessages.length === 0) {
        waMessages = ((audits || []) as any[]).flatMap((a) => {
          const out: any[] = [];
          if (a.user_message) {
            out.push({
              id: `u-${a.created_at}`,
              direction: 'incoming',
              body: String(a.user_message),
              created_at: a.created_at,
            });
          }
          if (a.raw_response) {
            let reply = String(a.raw_response);
            try {
              const parsed = JSON.parse(reply);
              reply = String(parsed.reply || reply);
            } catch {
              /* ham metin */
            }
            out.push({
              id: `a-${a.created_at}`,
              direction: 'outgoing',
              body: reply,
              created_at: a.created_at,
            });
          }
          return out;
        });
      }

      // Gerçek oturumda ASLA mock dönme; veri yoksa boş dön (mock yalnız mock id'lerde).
      return {
        session,
        recording: recording ? { ...recording, recording_url: recordingUrl } : recordingUrl ? { recording_url: recordingUrl } : null,
        transcript,
        whatsappMessages: waMessages.map((m: Record<string, unknown>) => ({
          id: m.id,
          direction: m.direction,
          body: m.body || m.message || '',
          mediaUrl: m.media_url,
          createdAt: m.created_at,
        })),
      };
    } catch (e) {
      this.logger.warn('Supabase detail query failed, returning mock');
      return this.getMockDetail(sessionId);
    }
  }

  /**
   * Oturum mesaj penceresi: başlangıç oturumun createdAt'ı, bitiş ise aynı
   * telefon/kanaldaki BİR SONRAKİ oturumun createdAt'ıdır. ended_at sipariş
   * anında yazıldığı için üst sınır olarak kullanılmaz; sipariş sonrası
   * doğum günü/veda mesajları panelde görünür.
   */
  private async resolveSessionMessageWindow(
    tenantId: string,
    session: Record<string, unknown>,
  ): Promise<{ start: string; end: string }> {
    const start = String(session.created_at || '');
    const phone = String(session.phone || '').trim();
    const channel = String(session.channel || '').trim();
    if (!start || !phone || !channel) return { start, end: '' };
    try {
      const { data: nextSessions } = await this.supabase.db
        .from('conversation_sessions')
        .select('created_at')
        .eq('tenant_id', tenantId)
        .eq('channel', channel)
        .eq('phone', phone)
        .gt('created_at', start)
        .order('created_at', { ascending: true })
        .limit(1);
      const nextStart = String((nextSessions?.[0] as Record<string, unknown> | undefined)?.created_at || '');
      return { start, end: nextStart };
    } catch {
      return { start, end: '' };
    }
  }

  private getMockDetail(sessionId: string) {
    const isWhatsapp = sessionId.startsWith('wa-');
    const isInstagram = sessionId.startsWith('ig-');

    const MOCK_INSTAGRAM = [
      { user_message: 'Merhaba, kangal sucuk fiyatı nedir?', raw_response: '{"intent":"PRICE_INFO","reply":"Merhaba Can Bey! Kangal sucuğumuzun kilosu 300 TL. 2 kg ve üzeri alımlarda kargo ücretsiz."}', confidence: 95, created_at: new Date(Date.now() - 120000).toISOString() },
      { user_message: 'Teşekkürler, düşüneyim', raw_response: '{"intent":"GENERAL","reply":"Rica ederim, istediğiniz zaman buradayım. Afiyet olsun!"}', confidence: 90, created_at: new Date(Date.now() - 60000).toISOString() },
    ];

    return {
      session: {
        id: sessionId,
        channel: isInstagram ? 'instagram' : isWhatsapp ? 'whatsapp' : 'phone',
        phone: isInstagram ? '05559876543' : isWhatsapp ? '05431234567' : '05321234567',
        status: 'completed',
        call_status: 'COMPLETED',
        call_duration: isInstagram ? null : 150,
        session_label: isInstagram ? null : isWhatsapp ? null : sessionId === '44444444-4444-4444-4444-444444444444' ? null : 'SESSION-20260722-0001',
        call_recording_url: sessionId === '33333333-3333-3333-3333-333333333333' ? 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' : null,
        created_at: new Date(Date.now() - 3600000).toISOString(),
        ended_at: new Date(Date.now() - 3400000).toISOString(),
      },
      recording: isInstagram ? null : { recording_url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' },
      transcript: isInstagram ? MOCK_INSTAGRAM : MOCK_AUDIT,
      whatsappMessages: isInstagram ? [] : MOCK_WHATSAPP,
    };
  }

  @Roles('owner')
  @Post('seed')
  async seedDemo(@Body() body: { tenantId: string }) {
    const tid = body.tenantId;

    // Demo phone sessions
    for (let i = 0; i < 5; i++) {
      const phone = i % 2 === 0 ? '05321234567' : '05339876543';
      await this.supabase.db.from('conversation_sessions').insert({
        tenant_id: tid, channel: 'phone', channel_source: 'netgsm',
        phone, status: 'completed', call_status: 'COMPLETED',
        session_label: `SESSION-20260722-${String(100 + i).padStart(4, '0')}`,
        call_duration: 120 + i * 30,
        ai_model: 'deepseek-chat',
        created_at: new Date(Date.now() - i * 3600000).toISOString(),
        ended_at: new Date(Date.now() - i * 3600000 + 180000).toISOString(),
      });
    }

    // Demo WhatsApp
    await this.supabase.db.from('whatsapp_conversations').insert({
      tenant_id: tid, phone: '05431234567', status: 'active',
      message_count: 8,
    });

    return { status: 'ok', message: '5 demo conversation added' };
  }
}
