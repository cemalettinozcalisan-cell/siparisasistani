import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import * as crypto from 'crypto';
import { SupabaseService } from '../common/supabase.client';
import { AiBrainService } from '../ai/brain/ai-brain.service';
import { WebhookDedupService } from '../webhook/webhook-dedup.service';
import { ChannelHealthService } from '../channel-health/channel-health.service';
import { OutboundService } from '../messages/outbound.service';
import { OutboundSendResult } from '../messages/outbound-channel.interface';
import { generateSessionLabel, instagramSessionWindowStart, isResetCommand } from '../common/chat-session';

@Injectable()
export class InstagramService implements OnApplicationShutdown {
  private readonly logger = new Logger(InstagramService.name);
  private readonly processingQueues = new Map<string, Promise<unknown>>();
  private readonly batchDebounceMs = Math.max(400, Number(process.env.INSTAGRAM_BATCH_MS || 1500) || 1500);
  private readonly batchMaxWaitMs = Math.max(this.batchDebounceMs, Number(process.env.INSTAGRAM_BATCH_MAX_MS || 4500) || 4500);
  private readonly incomingBatches = new Map<string, {
    tenantId: string;
    entryId: string;
    events: Array<{
      event: Record<string, unknown>;
      messageId: string;
      text: string;
      isTextOnly: boolean;
      hasAttachment: boolean;
    }>;
    firstAt: number;
    timer: ReturnType<typeof setTimeout> | null;
  }>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly brain: AiBrainService,
    private readonly dedup: WebhookDedupService,
    private readonly channelHealth: ChannelHealthService,
    private readonly outbound: OutboundService,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    // Normal kapanışta bekleyen debounce mesajlarını kaybetmeden işle.
    const keys = Array.from(this.incomingBatches.keys());
    if (!keys.length) return;
    this.logger.log(`Instagram kapanış: ${keys.length} bekleyen batch işleniyor`);
    await Promise.allSettled(keys.map((key) => this.flushWebhookBatch(key)));
    await Promise.allSettled(Array.from(this.processingQueues.values()));
  }

  private async getTenantConfig(tenantId: string): Promise<{
    token: string;
    igId: string;
    pageId: string;
    pageToken: string;
    verifyToken: string;
    appSecret: string;
  }> {
    const { data } = await this.supabase.db
      .from('api_keys')
      .select('api_key, api_secret, extra_config')
      .eq('tenant_id', tenantId)
      .eq('provider', 'meta_instagram')
      .maybeSingle();

    const extra = (data?.extra_config as Record<string, unknown> | null) || {};
    return {
      token: String(data?.api_key || ''),
      igId: String(extra.ig_id || data?.api_secret || '').trim(),
      pageId: String(extra.page_id || '').trim(),
      pageToken: String(extra.page_token || '').trim(),
      verifyToken: String(extra.verify_token || '').trim(),
      appSecret: String(extra.app_secret || '').trim(),
    };
  }

  /** Meta GET webhook doğrulaması: hub.challenge yalnızca tenant'ın verify token'ı ile döner. */
  async verifyWebhook(tenantId: string, mode: string, token: string, challenge: string): Promise<{ ok: boolean; challenge: string }> {
    const cfg = await this.getTenantConfig(tenantId);
    if (!cfg.verifyToken || mode !== 'subscribe' || token !== cfg.verifyToken) {
      this.logger.warn(`Instagram webhook verification failed for tenant ${tenantId}`);
      return { ok: false, challenge: '' };
    }
    return { ok: true, challenge };
  }

  /** Meta POST webhook imzası: X-Hub-Signature-256, tenant'ın app secret'ı ile doğrulanır. */
  async verifySignature(tenantId: string, rawBody: Buffer | string | undefined, signature: string | undefined): Promise<boolean> {
    if (!rawBody || !signature) return false;
    const cfg = await this.getTenantConfig(tenantId);
    if (!cfg.appSecret) return false;
    const expected = `sha256=${crypto.createHmac('sha256', cfg.appSecret).update(rawBody).digest('hex')}`;
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async handleWebhook(tenantId: string, body: Record<string, unknown>) {
    const events = this.extractWebhookEvents(body);
    for (const item of events) {
      const duplicate = await this.dedup.claim(tenantId, 'instagram', item.messageId);
      if (duplicate) {
        this.logger.log(`Instagram duplicate message ${item.messageId} ignored`);
        continue;
      }
      this.enqueueWebhookEvent(tenantId, item);
    }
    return { status: 'ok' };
  }

  private extractWebhookEvents(body: Record<string, unknown>): Array<{
    entryId: string;
    senderId: string;
    event: Record<string, unknown>;
    messageId: string;
    text: string;
    isTextOnly: boolean;
    hasAttachment: boolean;
  }> {
    const out: Array<{
      entryId: string;
      senderId: string;
      event: Record<string, unknown>;
      messageId: string;
      text: string;
      isTextOnly: boolean;
      hasAttachment: boolean;
    }> = [];
    const entries = (body.entry as Record<string, unknown>[]) || [];
    for (const entry of entries) {
      const entryId = String(entry.id || '').trim();
      const messaging = (entry.messaging as Record<string, unknown>[]) || [];
      for (const event of messaging) {
        const sender = event.sender as Record<string, unknown> | undefined;
        const message = event.message as Record<string, unknown> | undefined;
        const postback = event.postback as Record<string, unknown> | undefined;
        if (!sender || (!message && !postback)) continue;
        if (message && message.is_echo) continue;

        const attachments = Array.isArray(message?.attachments)
          ? (message.attachments as Record<string, unknown>[])
          : [];
        const quickReply = message?.quick_reply as Record<string, unknown> | undefined;
        const text = String(
          message?.text ||
          quickReply?.payload ||
          postback?.title ||
          postback?.payload ||
          '',
        ).trim();
        if (!text && attachments.length === 0) continue;

        const senderId = String(sender.id || '').trim();
        if (!senderId) continue;
        const messageId = String(
          message?.mid ||
          postback?.mid ||
          `${senderId}:${event.timestamp || ''}`,
        );
        out.push({
          entryId,
          senderId,
          event,
          messageId,
          text,
          isTextOnly: attachments.length === 0 && !!message && !postback && !!text,
          hasAttachment: attachments.length > 0,
        });
      }
    }
    return out;
  }

  private enqueueWebhookEvent(
    tenantId: string,
    item: {
      entryId: string;
      senderId: string;
      event: Record<string, unknown>;
      messageId: string;
      text: string;
      isTextOnly: boolean;
      hasAttachment: boolean;
    },
  ) {
    const key = `${tenantId}:${item.entryId}:${item.senderId}`;
    let batch = this.incomingBatches.get(key);
    if (!batch) {
      batch = {
        tenantId,
        entryId: item.entryId,
        events: [],
        firstAt: Date.now(),
        timer: null,
      };
      this.incomingBatches.set(key, batch);
    }
    batch.events.push({
      event: item.event,
      messageId: item.messageId,
      text: item.text,
      isTextOnly: item.isTextOnly,
      hasAttachment: item.hasAttachment,
    });

    if (batch.timer) clearTimeout(batch.timer);
    const elapsed = Date.now() - batch.firstAt;
    const delay = Math.max(0, Math.min(this.batchDebounceMs, this.batchMaxWaitMs - elapsed));
    batch.timer = setTimeout(() => {
      void this.flushWebhookBatch(key);
    }, delay);
  }

  private async flushWebhookBatch(key: string) {
    const batch = this.incomingBatches.get(key);
    if (!batch) return;
    this.incomingBatches.delete(key);
    if (batch.timer) clearTimeout(batch.timer);

    const previous = this.processingQueues.get(key) || Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      try {
        const events = batch.events;
        const groups: Array<typeof events> = [];
        let pendingTexts: typeof events = [];
        const pushPendingTexts = () => {
          if (pendingTexts.length) {
            groups.push(pendingTexts);
            pendingTexts = [];
          }
        };
        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          if (ev.isTextOnly) {
            pendingTexts.push(ev);
            continue;
          }
          if (ev.hasAttachment) {
            const group = [...pendingTexts];
            pendingTexts = [];
            group.push(ev);
            let j = i + 1;
            while (j < events.length && events[j].isTextOnly) {
              group.push(events[j]);
              j++;
            }
            groups.push(group);
            i = j - 1;
          } else {
            pushPendingTexts();
            groups.push([ev]);
          }
        }
        pushPendingTexts();

        const messaging: Record<string, unknown>[] = groups.map((group) => {
          const media = group.find((e) => e.hasAttachment);
          if (media) {
            const cloned: Record<string, unknown> = { ...media.event };
            const mediaMessage = (cloned.message as Record<string, unknown>) || {};
            const combinedTexts = [
              ...group.filter((e) => e.isTextOnly).map((e) => e.text),
              String(mediaMessage.text || '').trim(),
            ].filter(Boolean);
            cloned.message = {
              ...mediaMessage,
              ...(combinedTexts.length ? { text: combinedTexts.join('\n') } : {}),
              mid: `batch-${group.map((e) => e.messageId).join('|')}`,
            };
            return cloned;
          }
          if (group.length > 1 && group.every((e) => e.isTextOnly)) {
            const first = group[0].event;
            const last = group[group.length - 1].event;
            const firstMessage = (first.message as Record<string, unknown>) || {};
            return {
              ...first,
              timestamp: last.timestamp || first.timestamp,
              message: {
                ...firstMessage,
                text: group.map((e) => e.text).filter(Boolean).join('\n'),
                mid: `batch-${group.map((e) => e.messageId).join('|')}`,
              },
            };
          }
          const single = group[0];
          const cloned: Record<string, unknown> = { ...single.event };
          const syntheticMid = `batch-${single.messageId}`;
          if (cloned.message && typeof cloned.message === 'object') {
            cloned.message = { ...(cloned.message as Record<string, unknown>), mid: syntheticMid };
          } else if (cloned.postback && typeof cloned.postback === 'object') {
            cloned.postback = { ...(cloned.postback as Record<string, unknown>), mid: syntheticMid };
          }
          return cloned;
        });

        await this.handleWebhookInternal(batch.tenantId, {
          entry: [{ id: batch.entryId, messaging }],
        });
      } catch (e) {
        this.logger.error(`Instagram batch processing failed: ${(e as Error).message}`);
      }
    });
    const tracked = run.catch(() => undefined);
    this.processingQueues.set(key, tracked);
    try {
      await run;
    } finally {
      if (this.processingQueues.get(key) === tracked) this.processingQueues.delete(key);
    }
  }

  private async handleWebhookInternal(tenantId: string, body: Record<string, unknown>) {
    this.logger.log(`Instagram webhook received for tenant ${tenantId}`);
    const cfg = await this.getTenantConfig(tenantId);
    const entries = body.entry as Record<string, unknown>[] || [];
    for (const entry of entries) {
      // Tenant izolasyonu: yalnızca bu tenant'a kayıtlı Instagram hesabının event'i işlenir.
      const entryId = String(entry.id || '').trim();
      const expectedIds = [cfg.igId, cfg.pageId].filter(Boolean);
      if (!expectedIds.length || !expectedIds.includes(entryId)) {
        this.logger.warn(
          `Instagram webhook tenant mismatch: tenant=${tenantId} entry=${entryId || '-'} expected=${expectedIds.join('|') || '-'}`,
        );
        continue;
      }
      const messaging = entry.messaging as Record<string, unknown>[] || [];
      for (const event of messaging) {
        const sender = event.sender as Record<string, unknown>;
        const message = event.message as Record<string, unknown> | undefined;
        const postback = event.postback as Record<string, unknown> | undefined;
        if (!sender || (!message && !postback)) continue;
        // Sayfanın kendi gönderdiği mesajlar (echo) müşteri mesajı değildir.
        if (message && (message as Record<string, unknown>).is_echo) continue;

        const attachments = Array.isArray((message as Record<string, unknown> | undefined)?.attachments)
          ? ((message as Record<string, unknown>).attachments as Record<string, unknown>[])
          : [];
        const firstAttachment = attachments[0] || {};
        const attachmentType = String(
          firstAttachment.type ||
          (firstAttachment.payload as Record<string, unknown> | undefined)?.type ||
          '',
        );
        const attachmentUrl = String((firstAttachment.payload as Record<string, unknown> | undefined)?.url || '');
        const quickReply = (message as Record<string, unknown> | undefined)?.quick_reply as Record<string, unknown> | undefined;
        const text = String(
          (message as Record<string, unknown> | undefined)?.text ||
          quickReply?.payload ||
          postback?.title ||
          postback?.payload ||
          '',
        ).trim();
        if (!text && attachments.length === 0) continue;

        // Idempotency: Meta aynı mesajı retry ederse çift işleme engelle
        const messageId = String(
          (message as Record<string, unknown> | undefined)?.mid ||
          postback?.mid ||
          `${sender.id}:${event.timestamp || ''}`,
        );
        if (messageId) {
          const isDuplicate = await this.dedup.claim(tenantId, 'instagram', messageId);
          if (isDuplicate) {
            this.logger.log(`Instagram duplicate message ${messageId} ignored`);
            continue;
          }
        }

        const igUserId = String(sender.id);
        const username = String((sender as any).name || igUserId);
        const inboundBody = `${text || '[GÖRSEL]'}${attachmentUrl ? ` (${attachmentUrl})` : ''}`;

        // Find or create conversation
        const conv = await this.findOrCreateConversation(tenantId, igUserId, username);

        void this.outbound.sendInstagramSenderAction(tenantId, igUserId, 'typing_on').catch(() => undefined);

        // Save incoming message
        await this.saveMessage(conv.id, tenantId, 'incoming', inboundBody);

        // Faz 3.3: Route to AI Brain for response
        try {
          // Get existing conversation session for context
          const run = (windowColumn: 'updated_at' | 'created_at') =>
            this.supabase.db
              .from('conversation_sessions')
              .select('id, messages, order_id')
              .eq('tenant_id', tenantId)
              .eq('phone', igUserId)
              .eq('channel', 'instagram')
              .or('status.eq.active,and(status.eq.completed,order_id.not.is.null)')
              .gte(windowColumn, instagramSessionWindowStart())
              .order('created_at', { ascending: false })
              .limit(1);

          let { data: session, error: sessionErr } = await run('updated_at');
          if (sessionErr) ({ data: session } = await run('created_at'));

          let sessionId: string;
          let history: { role: string; content: string }[] = [];
          const isNewSession = !(session && session.length > 0);

          if (session && session.length > 0) {
            sessionId = session[0].id as string;
            history = typeof session[0].messages === 'string'
              ? JSON.parse(session[0].messages)
              : (session[0].messages as { role: string; content: string }[]) || [];
          } else {
            const { data: newSession } = await this.supabase.db
              .from('conversation_sessions')
              .insert({
                tenant_id: tenantId,
                channel: 'instagram',
                channel_source: 'instagram',
                phone: igUserId,
                status: 'active',
                messages: [],
                session_label: generateSessionLabel(),
                created_at: new Date().toISOString(),
              })
              .select('id')
              .single();

            sessionId = (newSession?.id as string) || '';
          }

          const resetCommand = isResetCommand(text);
          // Görsel attachment'ı, bekleyen IBAN siparişi varsa dekont olarak işle.
          let effectiveText = text || (attachments.length > 0 ? '[GÖRSEL]' : '');
          const sessionOrderId = String(((session?.[0] as Record<string, unknown> | undefined)?.order_id) || '').trim();
          if (sessionOrderId && attachments.length > 0 && (attachmentType === 'image' || !attachmentType)) {
            try {
              const { data: orderRow } = await this.supabase.db
                .from('orders')
                .select('payment_status')
                .eq('id', sessionOrderId)
                .maybeSingle();
              if (String((orderRow as Record<string, unknown> | null)?.payment_status || '') === 'awaiting_dekont') {
                const explicitNonPayment = /(ürün|urun|foto|resim|katalog|fiyat|gramaj|ambalaj|beden)/i.test(text) &&
                  !/(dekont|ödeme|odeme|havale|eft|iban)/i.test(text);
                if (!explicitNonPayment) effectiveText = 'dekont gönderdim';
              }
            } catch { /* yoksay */ }
          }
          let welcomeBody = '';
          if (isNewSession && !resetCommand) {
            try {
              welcomeBody = await this.brain.buildTextWelcome(tenantId);
              await this.sendMessage(conv.id, tenantId, welcomeBody, igUserId);
            } catch (e) {
              this.logger.warn(`Instagram KVKK/karşılama gönderilemedi: ${(e as Error).message}`);
            }
          }

          if (welcomeBody) history.push({ role: 'assistant', content: welcomeBody });
          history.push({ role: 'customer', content: effectiveText });

          const result = await this.brain.process({
            tenantId,
            // Instagram'da oturum kimliği IGSID'dir; gerçek telefon sipariş sırasında ayrıca toplanır.
            phone: '',
            channelUserId: igUserId,
            sessionId,
            incomingAttachment: attachments.length > 0,
            messages: history.map((m) => ({
              role: m.role === 'customer' || m.role === 'user' ? 'user' : 'assistant',
              content: m.content,
            })),
            channel: 'instagram' as any,
            channelSource: 'instagram',
          });

          const effectiveSessionId = result.sessionId || sessionId;
          const resetOnlyWelcome = !!result.resetHistory;

          if (resetOnlyWelcome) {
            if (!welcomeBody) {
              try {
                welcomeBody = await this.brain.buildTextWelcome(tenantId);
                await this.sendMessage(conv.id, tenantId, welcomeBody);
              } catch (e) {
                this.logger.warn(`Instagram KVKK/karşılama gönderilemedi: ${(e as Error).message}`);
              }
            }
            const storedMessages = [
              { role: 'customer', content: text },
              { role: 'assistant', content: welcomeBody },
            ];
            await this.supabase.db
              .from('conversation_sessions')
              .update({ messages: storedMessages, updated_at: new Date().toISOString(), status: 'active' })
              .eq('id', effectiveSessionId);
            this.logger.log(`Instagram yeni oturum: sadece KVKK/karsilama gonderildi (${username})`);
            continue;
          }

          let aiReply = result.reply || '';
          if (
            welcomeBody &&
            isNewSession &&
            !resetCommand &&
            /(ho[sş]\s*geldiniz|hos\s*geldiniz|ad[iı]n[iı]z[iı]\s*ve\s*soyad[iı]n[iı]z[iı])/i.test(aiReply)
          ) {
            aiReply = '';
          }
          if (aiReply) {
            const storedMessages = [...history, { role: 'assistant', content: aiReply }];

            await this.supabase.db
              .from('conversation_sessions')
              .update({
                messages: storedMessages,
                updated_at: new Date().toISOString(),
                status: result.orderCreated || result.sessionClosed || !!sessionOrderId ? 'completed' : 'active',
                ...(result.sessionClosed
                  ? { end_reason: 'goodbye', ended_at: new Date().toISOString() }
                  : {}),
              })
              .eq('id', effectiveSessionId);

            await this.sendMessage(conv.id, tenantId, aiReply, igUserId);

            this.logger.log(`Instagram DM reply sent to ${username}: ${aiReply.substring(0, 80)}`);
            await this.channelHealth.record(tenantId, 'instagram', true);
          } else if (welcomeBody && isNewSession && !resetCommand) {
            await this.supabase.db
              .from('conversation_sessions')
              .update({ messages: history, updated_at: new Date().toISOString(), status: 'active' })
              .eq('id', effectiveSessionId);
          }
        } catch (e) {
          this.logger.error(`Instagram DM brain processing failed: ${(e as Error).message}`);
          await this.channelHealth.record(tenantId, 'instagram', false, { error: (e as Error).message, errorCode: 'INSTAGRAM_PROCESS' });
        } finally {
          void this.outbound.sendInstagramSenderAction(tenantId, igUserId, 'typing_off').catch(() => undefined);
        }
      }
    }
    return { status: 'ok' };
  }

  private async findOrCreateConversation(tenantId: string, igUserId: string, username: string) {
    const { data: existing } = await this.supabase.db
      .from('instagram_conversations')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('instagram_user_id', igUserId)
      .eq('status', 'active')
      .maybeSingle();

    if (existing) return existing;

    const { data: created } = await this.supabase.db
      .from('instagram_conversations')
      .insert({ tenant_id: tenantId, instagram_user_id: igUserId, username })
      .select('id')
      .single();

    return created || { id: igUserId };
  }

  private async saveMessage(conversationId: string, tenantId: string, direction: string, body: string) {
    await this.supabase.db.from('instagram_messages').insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      direction,
      body,
    });
  }

  async sendMessage(conversationId: string, tenantId: string, text: string, to?: string): Promise<OutboundSendResult> {
    let igUserId = String(to || '').trim();
    if (!igUserId) {
      const { data } = await this.supabase.db
        .from('instagram_conversations')
        .select('instagram_user_id')
        .eq('tenant_id', tenantId)
        .eq('id', conversationId)
        .maybeSingle();
      igUserId = String((data as Record<string, unknown> | null)?.instagram_user_id || '').trim();
    }

    // Tek kayıt: mesajı burada kaydet, çağıran taraflar tekrar kaydetmesin.
    await this.saveMessage(conversationId, tenantId, 'outgoing', text);

    if (!igUserId) {
      this.logger.warn(`Instagram DM hedef IGSID bulunamadı: conv=${conversationId}`);
      return { success: false, provider: 'meta_instagram', error: 'INSTAGRAM_RECIPIENT_MISSING' };
    }

    const result = await this.outbound.send({
      tenantId,
      channel: 'instagram',
      to: igUserId,
      body: text,
    });
    if (result.success) {
      this.logger.log(`Instagram DM out: conv=${conversationId}, to=${igUserId}, text=${text.substring(0, 80)}`);
    } else {
      this.logger.warn(`Instagram DM gönderilemedi: conv=${conversationId}, error=${result.error}`);
    }
    return result;
  }
}
