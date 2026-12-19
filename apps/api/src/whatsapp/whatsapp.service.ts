import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../common/supabase.client';
import { AiBrainService } from '../ai/brain/ai-brain.service';
import { WebhookDedupService } from '../webhook/webhook-dedup.service';
import { ChannelHealthService } from '../channel-health/channel-health.service';
import { WhatsAppConversationsService } from './conversations/conversations.service';
import { MetaWhatsappProvider } from '../messages/providers/meta-whatsapp.provider';
import { generateSessionLabel, isResetCommand, whatsappSessionWindowStart } from '../common/chat-session';
import { normalizeTrPhone } from '../common/phone';
import { foldTr } from '../common/text-normalize';

interface WaMessage {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
  document?: { id?: string; caption?: string; mime_type?: string; filename?: string };
}

interface SessionHistoryItem {
  role: string;
  content: string;
}

@Injectable()
export class WhatsappService implements OnApplicationShutdown {
  private readonly logger = new Logger(WhatsappService.name);
  private readonly batchDebounceMs = Math.max(400, Number(process.env.WHATSAPP_BATCH_MS || 1500) || 1500);
  private readonly batchMaxWaitMs = Math.max(this.batchDebounceMs, Number(process.env.WHATSAPP_BATCH_MAX_MS || 4500) || 4500);
  private readonly incomingBatches = new Map<string, {
    tenantId: string;
    phone: string;
    profileName: string;
    messages: WaMessage[];
    firstAt: number;
    timer: ReturnType<typeof setTimeout> | null;
  }>();
  private readonly conversationQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly config: ConfigService,
    private readonly supabase: SupabaseService,
    private readonly brain: AiBrainService,
    private readonly dedup: WebhookDedupService,
    private readonly channelHealth: ChannelHealthService,
    private readonly conversations: WhatsAppConversationsService,
    private readonly whatsapp: MetaWhatsappProvider,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    // Normal kapanışta bekleyen debounce mesajlarını kaybetmeden işle.
    const keys = Array.from(this.incomingBatches.keys());
    if (!keys.length) return;
    this.logger.log(`WhatsApp kapanış: ${keys.length} bekleyen batch işleniyor`);
    await Promise.allSettled(keys.map((key) => this.flushBatch(key)));
    await Promise.allSettled(Array.from(this.conversationQueues.values()));
  }

  get verifyToken(): string {
    return this.config.get<string>('WHATSAPP_VERIFY_TOKEN') || 'siparis2026';
  }

  verifyWebhook(mode?: string, token?: string, challenge?: string): { ok: boolean; challenge?: string } {
    if (mode === 'subscribe' && token && token === this.verifyToken) {
      return { ok: true, challenge };
    }
    return { ok: false };
  }

  async handleWebhook(body: Record<string, unknown>): Promise<{ status: string }> {
    const entries = (body?.entry as Record<string, unknown>[]) || [];
    for (const entry of entries) {
      const changes = (entry?.changes as Record<string, unknown>[]) || [];
      for (const change of changes) {
        const value = (change?.value as Record<string, unknown>) || {};
        const messages = (value?.messages as WaMessage[]) || [];
        if (!messages.length) continue;

        const metadata = (value?.metadata as Record<string, unknown>) || {};
        const phoneNumberId = String(metadata.phone_number_id || '');
        const tenantId = await this.resolveTenantId(phoneNumberId);
        if (!tenantId) {
          this.logger.warn(`WhatsApp: tenant bulunamadi (phone_number_id=${phoneNumberId})`);
          continue;
        }

        const contacts = (value?.contacts as Record<string, unknown>[]) || [];
        const profile = (contacts[0]?.profile as Record<string, unknown>) || {};
        const profileName = String(profile.name || '');

        for (const msg of messages) {
          try {
            await this.enqueueMessage(tenantId, msg, profileName);
          } catch (e) {
            const err = e as Error;
            this.logger.error(`WhatsApp mesaj isleme hatasi: ${err.message}`);
            await this.channelHealth.record(tenantId, 'whatsapp', false, {
              error: err.message,
              errorCode: 'WA_PROCESS',
            });
          }
        }
      }
    }
    return { status: 'ok' };
  }

  private async resolveTenantId(phoneNumberId: string): Promise<string | null> {
    if (phoneNumberId) {
      const { data } = await this.supabase.db
        .from('api_keys')
        .select('tenant_id')
        .eq('provider', 'meta_whatsapp')
        .eq('api_secret', phoneNumberId)
        .eq('active', true)
        .maybeSingle();
      if (data?.tenant_id) return data.tenant_id as string;
    }
    return this.config.get<string>('DEFAULT_TENANT_ID') || null;
  }

  private async enqueueMessage(tenantId: string, msg: WaMessage, profileName: string) {
    if (!msg?.from) return;

    const messageId = String(msg.id || '');
    if (messageId) {
      const duplicate = await this.dedup.claim(tenantId, 'whatsapp', messageId);
      if (duplicate) {
        this.logger.log(`WhatsApp duplicate ${messageId} atlandi`);
        return;
      }
    }

    const phone = this.normalizePhone(String(msg.from));
    const key = `${tenantId}:${phone}`;
    let batch = this.incomingBatches.get(key);
    if (!batch) {
      batch = {
        tenantId,
        phone,
        profileName,
        messages: [],
        firstAt: Date.now(),
        timer: null,
      };
      this.incomingBatches.set(key, batch);
    }
    if (profileName) batch.profileName = profileName;
    batch.messages.push(msg);

    if (batch.timer) clearTimeout(batch.timer);
    const elapsed = Date.now() - batch.firstAt;
    const delay = Math.max(0, Math.min(this.batchDebounceMs, this.batchMaxWaitMs - elapsed));
    batch.timer = setTimeout(() => {
      void this.flushBatch(key);
    }, delay);
  }

  private async flushBatch(key: string) {
    const batch = this.incomingBatches.get(key);
    if (!batch) return;
    this.incomingBatches.delete(key);
    if (batch.timer) clearTimeout(batch.timer);

    const { tenantId, phone, profileName, messages } = batch;
    await this.runSerialized(key, async () => {
      try {
        const convId = await this.conversations.findOrCreate(tenantId, phone);
        let textBatch: WaMessage[] = [];
        const flushText = async () => {
          if (!textBatch.length) return;
          const pending = textBatch;
          textBatch = [];
          await this.processTextBatch(tenantId, phone, convId, pending, profileName);
        };

        for (let i = 0; i < messages.length; i++) {
          const msg = messages[i];
          if (msg.type === 'text') {
            textBatch.push(msg);
            continue;
          }
          if (msg.type === 'image' || msg.type === 'document') {
            const leadingTexts = textBatch
              .map((m) => String(m.text?.body || '').trim())
              .filter(Boolean);
            textBatch = [];
            // Medyadan hemen sonra gelen kısa metinleri aynı kullanıcı turuna kat.
            while (i + 1 < messages.length && messages[i + 1].type === 'text') {
              const nextText = String(messages[i + 1].text?.body || '').trim();
              if (nextText) leadingTexts.push(nextText);
              i++;
            }
            await this.processMedia(tenantId, msg, profileName, convId, phone, leadingTexts);
            continue;
          }
          await flushText();
          this.logger.log(`WhatsApp desteklenmeyen mesaj tipi: ${msg.type}`);
        }
        await flushText();
      } catch (e) {
        const err = e as Error;
        this.logger.error(`WhatsApp batch isleme hatasi: ${err.message}`);
        await this.channelHealth.record(tenantId, 'whatsapp', false, {
          error: err.message,
          errorCode: 'WA_PROCESS',
        });
      }
    });
  }

  private async runSerialized(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.conversationQueues.get(key) || Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tracked = run.catch(() => undefined);
    this.conversationQueues.set(key, tracked);
    try {
      await run;
    } finally {
      if (this.conversationQueues.get(key) === tracked) this.conversationQueues.delete(key);
    }
  }

  private async processTextBatch(
    tenantId: string,
    phone: string,
    convId: string,
    msgs: WaMessage[],
    profileName: string,
  ) {
    const texts = msgs
      .map((m) => String(m.text?.body || '').trim())
      .filter(Boolean);
    if (!texts.length) return;

    const text = texts.join('\n');
    const lastMessageId = String(msgs[msgs.length - 1]?.id || '');

    const { sessionId, history, hasOrder } = await this.loadSession(tenantId, phone);
    if (!this.isClosingWithoutReply(text, history)) {
      void this.whatsapp.markReadAndTyping(tenantId, lastMessageId).catch(() => undefined);
    }

    for (const part of texts) {
      await this.conversations.addMessage({
        tenantId,
        conversationId: convId,
        direction: 'incoming',
        body: part,
      });
    }

    const resetCommand = texts.some((part) => isResetCommand(part));
    const isNewSession = history.length === 0;
    let welcomeBody = '';

    if (isNewSession && !resetCommand) {
      welcomeBody = await this.sendWelcome(tenantId, phone, convId, sessionId);
    }

    history.push({ role: 'customer', content: text });

    const result = await this.brain.process({
      tenantId,
      channel: 'whatsapp',
      channelSource: 'whatsapp',
      phone,
      sessionId,
      messages: history.map((m) => ({
        role: m.role === 'customer' || m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
      })),
    });

    const effectiveSessionId = result.sessionId || sessionId;
    const resetOnlyWelcome = !!result.resetHistory;

    if (resetOnlyWelcome) {
      if (!welcomeBody) {
        welcomeBody = await this.sendWelcome(tenantId, phone, convId, effectiveSessionId);
      }
      const storedMessages = [
        { role: 'customer', content: text },
        { role: 'assistant', content: welcomeBody },
      ];
      if (effectiveSessionId) {
        await this.supabase.db
          .from('conversation_sessions')
          .update({
            messages: storedMessages,
            updated_at: new Date().toISOString(),
            status: 'active',
          })
          .eq('id', effectiveSessionId);
      }
      this.logger.log(`WhatsApp yeni oturum: sadece KVKK/karsilama gonderildi (${phone})`);
      return;
    }

    const aiReply = (result.reply || '').trim();
    if (!aiReply) {
      if (effectiveSessionId && result.sessionClosed) {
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
      return;
    }

    const storedMessages = [...history, { role: 'assistant', content: aiReply }];
    if (effectiveSessionId) {
      await this.supabase.db
        .from('conversation_sessions')
        .update({
          messages: storedMessages,
          updated_at: new Date().toISOString(),
          status: result.orderCreated || result.sessionClosed || hasOrder ? 'completed' : 'active',
          ...(result.sessionClosed
            ? { end_reason: 'goodbye', ended_at: new Date().toISOString() }
            : {}),
        })
        .eq('id', effectiveSessionId);
    }

    const outgoingId = await this.conversations.addMessage({
      tenantId,
      conversationId: convId,
      direction: 'outgoing',
      body: aiReply,
      status: 'sending',
    });

    await this.deliver(tenantId, phone, aiReply, outgoingId);

    this.logger.log(`WhatsApp cevap gonderildi (${profileName || phone}): ${aiReply.substring(0, 80)}`);
  }

  private async sendWelcome(
    tenantId: string,
    phone: string,
    conversationId: string,
    sessionId?: string,
  ): Promise<string> {
    try {
      const body = await this.brain.buildTextWelcome(tenantId);
      const outgoingId = await this.conversations.addMessage({
        tenantId,
        conversationId,
        direction: 'outgoing',
        body,
        status: 'sending',
      });
      await this.deliver(tenantId, phone, body, outgoingId);
      if (sessionId) {
        await this.supabase.db.from('ai_audit_logs').insert({
          tenant_id: tenantId,
          session_id: sessionId,
          conversation_id: conversationId,
          model: 'system',
          provider: 'system',
          user_message: '[SISTEM KARSILAMA]',
          raw_response: JSON.stringify({ reply: body, reminder: 'text_welcome' }),
          parsed_json: { reply: body, reminder: 'text_welcome' },
          confidence: 100,
          latency_ms: 0,
          success: true,
        });
      }
      this.logger.log(`WhatsApp KVKK/karşılama gönderildi (${phone})`);
      return body;
    } catch (e) {
      this.logger.warn(`WhatsApp KVKK/karşılama gönderilemedi: ${(e as Error).message}`);
      return '';
    }
  }

  private async processMedia(
    tenantId: string,
    msg: WaMessage,
    profileName: string,
    convId: string,
    phone: string,
    leadingTexts: string[] = [],
  ) {
    const media = msg.image || msg.document;
    const mediaId = String(media?.id || '');
    const caption = String(media?.caption || '').trim();
    let mediaUrl: string | undefined;
    if (mediaId) {
      try {
        mediaUrl = await this.saveMedia(tenantId, mediaId, String(msg.id || ''), media?.mime_type);
      } catch (e) {
        this.logger.warn(`WhatsApp medya indirilemedi: ${(e as Error).message}`);
      }
    }

    for (const part of leadingTexts) {
      await this.conversations.addMessage({
        tenantId,
        conversationId: convId,
        direction: 'incoming',
        body: part,
      });
    }
    await this.conversations.addMessage({
      tenantId,
      conversationId: convId,
      direction: 'incoming',
      body: caption || '[Görsel/Dekont]',
      mediaUrl,
    });

    const { sessionId, history, hasOrder } = await this.loadSession(tenantId, phone);
    const mediaContent = [...leadingTexts, caption].filter(Boolean).join('\n') || '[GÖRSEL]';
    history.push({ role: 'customer', content: mediaContent });

    // OCR yok: görsel, ödeme bekleyen IBAN siparişi varsa dekont kabul edilir;
    // aksi halde genel görsel kabul cevabı döner.
    const result = await this.brain.process({
      tenantId,
      channel: 'whatsapp',
      channelSource: 'whatsapp',
      phone,
      sessionId,
      messages: history.map((m) => ({
        role: m.role === 'customer' || m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
      })),
      incomingAttachment: true,
    });

    const effectiveSessionId = result.sessionId || sessionId;
    const reply = (result.reply || '').trim()
      || 'Görselinizi aldım efendim. Şu an görsel içeriğini inceleyemiyorum; siparişinizle ilgili nasıl yardımcı olabilirim?';
    const storedMessages = [...history, { role: 'assistant', content: reply }];
    if (effectiveSessionId) {
      await this.supabase.db
        .from('conversation_sessions')
        .update({
          messages: storedMessages,
          updated_at: new Date().toISOString(),
          status: result.orderCreated || result.sessionClosed || hasOrder ? 'completed' : 'active',
          ...(result.sessionClosed
            ? { end_reason: 'goodbye', ended_at: new Date().toISOString() }
            : {}),
        })
        .eq('id', effectiveSessionId);
    }

    const outgoingId = await this.conversations.addMessage({
      tenantId,
      conversationId: convId,
      direction: 'outgoing',
      body: reply,
      status: 'sending',
    });
    await this.deliver(tenantId, phone, reply, outgoingId);
    this.logger.log(`WhatsApp medya alindi (${profileName || phone})`);
  }

  private async saveMedia(
    tenantId: string,
    mediaId: string,
    messageId: string,
    mimeType?: string,
  ): Promise<string | undefined> {
    const creds = await this.whatsapp.getCredentials(tenantId);
    if (!creds) return undefined;

    const metaRes = await fetch(`https://graph.facebook.com/v19.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    if (!metaRes.ok) throw new Error(`media meta HTTP ${metaRes.status}`);
    const meta = (await metaRes.json()) as { url?: string; mime_type?: string };
    if (!meta.url) throw new Error('media url yok');

    const binRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${creds.token}` } });
    if (!binRes.ok) throw new Error(`media download HTTP ${binRes.status}`);
    const buffer = Buffer.from(await binRes.arrayBuffer());

    const contentType = mimeType || meta.mime_type || 'image/jpeg';
    const ext = (contentType.split('/')[1] || 'bin').split(';')[0];
    const path = `${tenantId}/${messageId || Date.now()}.${ext}`;

    const bucketCheck = await this.supabase.db.storage.getBucket('whatsapp-media');
    if (bucketCheck.error) {
      await this.supabase.db.storage.createBucket('whatsapp-media', { public: true });
    }
    const { error } = await this.supabase.db.storage
      .from('whatsapp-media')
      .upload(path, buffer, { contentType, upsert: true });
    if (error) throw new Error(error.message);

    const { data } = this.supabase.db.storage.from('whatsapp-media').getPublicUrl(path);
    return data?.publicUrl;
  }

  private async deliver(tenantId: string, phone: string, body: string, outgoingId?: string) {
    try {
      const result = await this.whatsapp.send({ tenantId, channel: 'whatsapp', to: phone, body });
      if (result.success) {
        if (outgoingId) {
          await this.supabase.db
            .from('whatsapp_messages')
            .update({ status: 'sent', sent_at: new Date().toISOString(), error_message: null })
            .eq('id', outgoingId);
        }
        await this.channelHealth.record(tenantId, 'whatsapp', true);
        return;
      }

      this.logger.warn(`WhatsApp aninda gonderim basarisiz (kuyruga birakildi): ${result.error}`);
      if (outgoingId) {
        await this.supabase.db
          .from('whatsapp_messages')
          .update({ status: 'queued', error_message: result.error || null })
          .eq('id', outgoingId);
      }
      await this.channelHealth.record(tenantId, 'whatsapp', false, {
        error: result.error || undefined,
        errorCode: 'WA_SEND',
      });
    } catch (e) {
      const err = e as Error;
      this.logger.warn(`WhatsApp gonderim hatasi (kuyruga birakildi): ${err.message}`);
      if (outgoingId) {
        await this.supabase.db
          .from('whatsapp_messages')
          .update({ status: 'queued', error_message: err.message })
          .eq('id', outgoingId);
      }
    }
  }

  private isClosingWithoutReply(text: string, history: SessionHistoryItem[]): boolean {
    const folded = foldTr(String(text || '')).replace(/\s+/g, ' ').trim();
    const hasQuestion = /\?|(ne\s*zaman|nasil|nas\u0131l|ne\s*kadar|nerede|hangi|miyim|misin|m\u0131s\u0131n|musun|m\u00fcs\u00fcn)|\b(mi|mu|m\u00fc)\b/i.test(folded);
    const hasBirthdayInfo = /(do[g\u011f]um|birthday)/i.test(folded);
    const farewell = /(^|\s)(tesekkur|tesekkurler|sagol|sagolun|iyi\s*gunler|gorusuruz|hosca\s*kal|kendinize\s*iyi\s*bak|kolay\s*gelsin)\b/i.test(folded);
    if (!farewell || hasQuestion || hasBirthdayInfo) return false;

    const lastAssistant = [...history]
      .reverse()
      .find((message) => message.role === 'assistant')?.content || '';
    return /(rica\s*ederim|iyi\s*gunler|gorusuruz|hosca\s*kal|kendinize\s*iyi\s*bak)/i.test(
      foldTr(lastAssistant),
    );
  }

  private async loadSession(
    tenantId: string,
    phone: string,
  ): Promise<{ sessionId: string; history: SessionHistoryItem[]; hasOrder: boolean }> {
    const run = (windowColumn: 'updated_at' | 'created_at') =>
      this.supabase.db
        .from('conversation_sessions')
        .select('id, messages, order_id')
        .eq('tenant_id', tenantId)
        .eq('phone', phone)
        .eq('channel', 'whatsapp')
        .or('status.eq.active,and(status.eq.completed,order_id.not.is.null)')
        .gte(windowColumn, whatsappSessionWindowStart())
        .order('created_at', { ascending: false })
        .limit(1);

    let { data, error } = await run('updated_at');
    if (error) ({ data } = await run('created_at'));

    if (data && data.length > 0) {
      const row = data[0] as Record<string, unknown>;
      let history: SessionHistoryItem[] = [];
      try {
        const raw = typeof row.messages === 'string' ? JSON.parse(row.messages) : row.messages;
        if (Array.isArray(raw)) history = raw as SessionHistoryItem[];
      } catch {
        history = [];
      }
      return { sessionId: String(row.id || ''), history, hasOrder: !!row.order_id };
    }

    const { data: created } = await this.supabase.db
      .from('conversation_sessions')
      .insert({
        tenant_id: tenantId,
        channel: 'whatsapp',
        channel_source: 'whatsapp',
        phone,
        status: 'active',
        messages: [],
        session_label: generateSessionLabel(),
        created_at: new Date().toISOString(),
      })
      .select('id')
      .single();

    return { sessionId: String((created as Record<string, unknown>)?.id || ''), history: [], hasOrder: false };
  }

  private normalizePhone(value: string): string {
    return normalizeTrPhone(value);
  }
}
