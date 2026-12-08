import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { InstagramService } from './instagram.service';

@Injectable()
export class InstagramPollingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InstagramPollingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private watermark = Math.floor(Date.now() / 1000) - 900;
  private readonly seen = new Set<string>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly instagram: InstagramService,
  ) {}

  onModuleInit() {
    if (String(process.env.INSTAGRAM_POLLING_ENABLED || 'false').toLowerCase() !== 'true') return;
    this.timer = setInterval(() => void this.poll(), 10_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll() {
    if (this.running) return;
    this.running = true;
    try {
      const tenantId = String(process.env.DEFAULT_TENANT_ID || '').trim();
      if (!tenantId) return;

      const { data: igKey } = await this.supabase.db
        .from('api_keys')
        .select('api_key, api_secret, extra_config')
        .eq('tenant_id', tenantId)
        .eq('provider', 'meta_instagram')
        .maybeSingle();
      const extra = (igKey?.extra_config as Record<string, unknown> | null) || {};
      const igId = String(extra.ig_id || igKey?.api_secret || '').trim();
      const pageId = String(extra.page_id || '').trim();
      if (!igId || !pageId) return;

      const { data: waKey } = await this.supabase.db
        .from('api_keys')
        .select('api_key')
        .eq('tenant_id', tenantId)
        .eq('provider', 'meta_whatsapp')
        .eq('active', true)
        .maybeSingle();
      const token = String(waKey?.api_key || '').trim();
      if (!token) return;

      const headers = { Authorization: `Bearer ${token}` };
      const conversations = await this.getJson(
        `https://graph.facebook.com/v23.0/${encodeURIComponent(igId)}/conversations?fields=id,participants&limit=25`,
        headers,
      );
      for (const conversation of (conversations?.data || []) as Record<string, unknown>[]) {
        const conversationId = String(conversation.id || '');
        if (!conversationId) continue;
        const messages = await this.getJson(
          `https://graph.facebook.com/v23.0/${encodeURIComponent(conversationId)}/messages?fields=id,message,from,created_time&limit=25`,
          headers,
        );
        for (const message of (messages?.data || []) as Record<string, unknown>[]) {
          const messageId = String(message.id || '');
          const text = String(message.message || '').trim();
          const from = (message.from as Record<string, unknown> | undefined) || {};
          const senderId = String(from.id || '').trim();
          const createdAt = String(message.created_time || '');
          const timestamp = Math.floor(Date.parse(createdAt) / 1000);
          if (!messageId || !text || !senderId || senderId === igId || !Number.isFinite(timestamp)) continue;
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
                    message: { mid: messageId, text },
                  },
                ],
              },
            ],
          });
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
    if (!response.ok) return null;
    return (await response.json().catch(() => null)) as Record<string, unknown> | null;
  }
}
