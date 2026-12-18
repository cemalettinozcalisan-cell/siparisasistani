import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { InstagramService } from './instagram.service';

@Injectable()
export class InstagramPollingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InstagramPollingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private nextPollAt = 0;
  private watermark = Math.floor(Date.now() / 1000) - 600;
  private readonly seen = new Set<string>();
  private readonly conversationUpdatedAt = new Map<string, string>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly instagram: InstagramService,
  ) {}

  onModuleInit() {
    if (String(process.env.INSTAGRAM_POLLING_ENABLED || 'false').toLowerCase() !== 'true') return;
    this.timer = setInterval(() => void this.poll(), 10_000);
    setTimeout(() => void this.poll(), 3_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll() {
    if (this.running || Date.now() < this.nextPollAt) return;
    this.running = true;
    try {
      if (!this.supabase?.db) return;
      const tenantId = String(process.env.DEFAULT_TENANT_ID || '').trim();
      if (!tenantId) return;

      const { data: recentWebhook } = await this.supabase.db
        .from('webhook_events')
        .select('id')
        .eq('provider', 'instagram')
        .gte('created_at', new Date(Date.now() - 10_000).toISOString())
        .limit(1);
      if (recentWebhook?.length) return;

      const { data: igKey } = await this.supabase.db
        .from('api_keys')
        .select('api_key, api_secret, extra_config')
        .eq('tenant_id', tenantId)
        .eq('provider', 'meta_instagram')
        .maybeSingle();
      const extra = (igKey?.extra_config as Record<string, unknown> | null) || {};
      const igId = String(extra.ig_id || igKey?.api_secret || '').trim();
      const pageId = String(extra.page_id || '').trim();
      const token = String(extra.page_token || '').trim();
      if (!igId || !pageId || !token) return;

      const headers = { Authorization: `Bearer ${token}` };
      const storedConversationId = String(extra.page_conversation_id || '').trim();
      let candidates: Record<string, unknown>[] = [];
      if (storedConversationId) {
        candidates = [{ id: storedConversationId, updated_time: '' }];
      } else {
        const conversations = await this.getJson(
          `https://graph.facebook.com/v23.0/${encodeURIComponent(pageId)}/conversations?fields=id,participants,updated_time&limit=25`,
          headers,
        );
        candidates = (conversations?.data || []) as Record<string, unknown>[];
      }
      for (const conversation of candidates) {
        if (!conversation || typeof conversation !== 'object') continue;
        const conversationId = String(conversation.id || '');
        const updatedTime = String(conversation.updated_time || '');
        if (!conversationId) continue;
        if (updatedTime && this.conversationUpdatedAt.get(conversationId) === updatedTime) continue;
        const messages = await this.getJson(
          `https://graph.facebook.com/v23.0/${encodeURIComponent(conversationId)}/messages?fields=id,message,from,created_time,attachments&limit=25`,
          headers,
        );
        if (!messages) continue;
        this.conversationUpdatedAt.set(conversationId, updatedTime);
        for (const message of (messages.data || []) as Record<string, unknown>[]) {
          if (!message || typeof message !== 'object') continue;
          const messageId = String(message.id || '');
          const text = String(message.message || '').trim();
          const rawAttachments = message.attachments as unknown;
          const attachmentList = Array.isArray(rawAttachments)
            ? rawAttachments
            : Array.isArray((rawAttachments as { data?: unknown } | undefined)?.data)
              ? ((rawAttachments as { data: unknown[] }).data)
              : [];
          const attachments = attachmentList.filter((a): a is Record<string, unknown> => !!a && typeof a === 'object');
          const from = (message.from as Record<string, unknown> | undefined) || {};
          const senderId = String(from.id || '').trim();
          const createdAt = String(message.created_time || '');
          const timestamp = Math.floor(Date.parse(createdAt) / 1000);
          if (!messageId || (!text && attachments.length === 0) || !senderId || senderId === igId || !Number.isFinite(timestamp)) continue;
          if (timestamp <= this.watermark || this.seen.has(messageId)) continue;

          this.seen.add(messageId);
          this.watermark = Math.max(this.watermark, timestamp);
          await this.instagram.handleWebhook(tenantId, {
            object: 'instagram',
            entry: [
              {
                id: pageId,
                time: Math.floor(Date.now() / 1000),
                messaging: [
                  {
                    sender: { id: senderId, name: String(from.username || senderId) },
                    recipient: { id: igId },
                    timestamp,
                    message: {
                      mid: messageId,
                      text,
                      ...(attachments.length ? { attachments } : {}),
                    },
                  },
                ],
              },
            ],
          });
          this.logger.log(`Instagram polling processed ${messageId}`);
        }
      }
    } catch (error) {
      this.logger.warn(`Instagram polling failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async getJson(url: string, headers: Record<string, string>): Promise<Record<string, unknown> | null> {
    const response = await fetch(url, { headers });
    if (response.status === 403 || response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after') || 0);
      const backoffMs = retryAfter > 0 ? retryAfter * 1000 : 300_000;
      this.nextPollAt = Date.now() + backoffMs;
      this.logger.warn(`Instagram polling rate limited (${response.status}); backoff ${Math.round(backoffMs / 1000)}s`);
      return null;
    }
    if (!response.ok) {
      const backoffMs = response.status >= 500 ? 60_000 : 30_000;
      this.nextPollAt = Date.now() + backoffMs;
      this.logger.warn(`Instagram polling request failed: HTTP ${response.status}; backoff ${Math.round(backoffMs / 1000)}s`);
      return null;
    }
    return (await response.json().catch(() => null)) as Record<string, unknown> | null;
  }
}
