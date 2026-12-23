import { Injectable, Logger } from '@nestjs/common';
import { AiBrainService } from '../ai/brain/ai-brain.service';
import { VerimorSmsProvider } from './verimor-sms.provider';
import { SupabaseService } from '../common/supabase.client';
import { OrderEngineService } from '../order-engine/order-engine.service';
import { generateSessionLabel, isResetCommand, sessionWindowStart } from '../common/chat-session';
import { isDekontHint } from '../common/text-normalize';

/**
 * Verimor gelen SMS webhook'u.
 * Verimor PUSH gövdesi JSON DİZİ olarak gelir:
 * [{ message_id, type:"inbound", source_addr, destination_addr, content, ... }]
 * → AI Brain ile cevap üretir → Verimor SMS ile geri gönderir.
 */
@Injectable()
export class VerimorIncomingSms {
  private readonly logger = new Logger(VerimorIncomingSms.name);

  constructor(
    private readonly brain: AiBrainService,
    private readonly sms: VerimorSmsProvider,
    private readonly supabase: SupabaseService,
    private readonly orderEngine: OrderEngineService,
  ) {}

  async handle(body: unknown) {
    try {
      // Verimor bir dizi gönderir; ilk (veya tek) mesajı işle.
      const item: Record<string, unknown> = (Array.isArray(body) ? body[0] : body) || {};
      const rawPhone = String(item.source_addr || item.from || item.gsmno || item.number || item.msisdn || '');
      const message = String(item.content || item.message || item.msg || item.text || '');
      const tenantId = String(item.tenant_id || '00000000-0000-0000-0000-000000000001');

      if (!rawPhone) {
        this.logger.warn('Verimor SMS webhook: bos telefon');
        return { received: false, reason: 'empty payload' };
      }

      const phone = rawPhone.replace(/[+\s()]/g, '').replace(/^0/, '');
      this.logger.log(`Verimor SMS from ${phone}: ${message.substring(0, 80)}`);

      // Dekont tespiti
      const dekontHint = !message || isDekontHint(message);
      if (dekontHint) {
        const order = await this.orderEngine.findAwaitingDekontOrder(tenantId, phone);
        if (order) {
          const handled = await this.orderEngine.markDekontReceived(order.id, 'auto');
          if (handled) {
            const reply = 'Ödeme bildiriminiz alındı; esnafımız kontrol edecek. En kısa sürede kargoya veriyoruz.';
            await this.sms.sendSms(rawPhone, reply);
            return { received: true, replySent: true, dekontDetected: true };
          }
        }
      }

      if (!message) return { received: false, reason: 'empty message' };

      // Son pencere icindeki SMS oturumu (siparis sonrasi devam icin completed dahil)
      const sessionWindow = sessionWindowStart();
      const run = (windowColumn: 'updated_at' | 'created_at') =>
        this.supabase.db
          .from('conversation_sessions')
          .select('id, messages, status')
          .eq('tenant_id', tenantId)
          .eq('phone', phone)
          .eq('channel', 'sms')
          .or('status.eq.active,and(status.eq.completed,order_id.not.is.null)')
          .gte(windowColumn, sessionWindow)
          .order('created_at', { ascending: false })
          .limit(1);

      let { data: sessions, error: sessionErr } = await run('updated_at');
      if (sessionErr) ({ data: sessions } = await run('created_at'));

      let sessionId: string;
      let history: { role: string; content: string }[] = [];
      let isNewSession = false;

      if (sessions && sessions.length > 0) {
        sessionId = sessions[0].id as string;
        const stored = (sessions[0].messages as Record<string, unknown>[]) || [];
        history = stored.map((m) => ({ role: String(m.role || 'assistant'), content: String(m.content || '') }));
      } else {
        const { data: newSession } = await this.supabase.db
          .from('conversation_sessions')
          .insert({
            tenant_id: tenantId,
            channel: 'sms',
            channel_source: 'verimor',
            phone,
            status: 'active',
            messages: [],
            session_label: generateSessionLabel(),
            created_at: new Date().toISOString(),
          })
          .select('id')
          .single();
        sessionId = (newSession?.id as string) || '';
        isNewSession = true;
      }

      const resetCommand = isResetCommand(message);
      let welcomeBody = '';
      if (isNewSession && !resetCommand) {
        try {
          welcomeBody = await this.brain.buildTextWelcome(tenantId);
          await this.sms.sendSms(rawPhone, welcomeBody);
        } catch (e) {
          this.logger.warn(`SMS KVKK/karşılama gönderilemedi: ${(e as Error).message}`);
        }
      }

      history.push({ role: 'customer', content: message });

      const result = await this.brain.process({
        tenantId,
        phone,
        sessionId,
        messages: history.map((m) => ({
          role: m.role === 'customer' || m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
        })),
        channel: 'sms',
        channelSource: 'verimor',
      } as never);

      const effectiveSessionId = (result as { sessionId?: string }).sessionId || sessionId;
      const resetOnlyWelcome = !!(result as { resetHistory?: boolean }).resetHistory;

      // "Yeni oturum": yalnızca tek KVKK/karşılama gönder; AI'nın reset cevabını gönderme.
      if (resetOnlyWelcome) {
        if (!welcomeBody) {
          try {
            welcomeBody = await this.brain.buildTextWelcome(tenantId);
            await this.sms.sendSms(rawPhone, welcomeBody);
          } catch (e) {
            this.logger.warn(`SMS KVKK/karşılama gönderilemedi: ${(e as Error).message}`);
          }
        }
        const storedMessages = [
          { role: 'customer', content: message },
          { role: 'assistant', content: welcomeBody },
        ];
        await this.supabase.db
          .from('conversation_sessions')
          .update({ messages: storedMessages, updated_at: new Date().toISOString(), status: 'active' })
          .eq('id', effectiveSessionId);
        return { received: true, replySent: !!welcomeBody, sessionId: effectiveSessionId };
      }

      const aiReply = (result as { reply?: string }).reply || '';
      if (aiReply) {
        const storedMessages = [...history, { role: 'assistant', content: aiReply }];
        await this.supabase.db
          .from('conversation_sessions')
          .update({
            messages: storedMessages,
            updated_at: new Date().toISOString(),
            status:
              (result as { orderCreated?: boolean }).orderCreated ||
              (result as { sessionClosed?: boolean }).sessionClosed
                ? 'completed'
                : 'active',
            ...((result as { sessionClosed?: boolean }).sessionClosed
              ? { end_reason: 'goodbye', ended_at: new Date().toISOString() }
              : {}),
          })
          .eq('id', effectiveSessionId);
        await this.sms.sendSms(rawPhone, aiReply);
      } else if ((result as { sessionClosed?: boolean }).sessionClosed) {
        await this.supabase.db
          .from('conversation_sessions')
          .update({
            status: 'completed',
            end_reason: 'goodbye',
            ended_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', effectiveSessionId);
      }

      return { received: true, replySent: !!aiReply, sessionId: effectiveSessionId };
    } catch (e) {
      this.logger.error(`Verimor SMS isleme hatasi: ${(e as Error).message}`);
      return { received: false };
    }
  }
}
