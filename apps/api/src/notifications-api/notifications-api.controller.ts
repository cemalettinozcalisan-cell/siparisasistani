import { Controller, Get, Put, Param, Query, Logger } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { parsePagination, pageMeta } from '../common/pagination';

const NOTIFICATION_TYPES = ['new_order', 'human_request', 'callback', 'cargo', 'payment', 'warning', 'channel_health'];

@Controller('notifications-api')
export class NotificationsApiController {
  private readonly logger = new Logger(NotificationsApiController.name);
  constructor(private readonly supabase: SupabaseService) {}

  @Get(':tenantId')
  async list(
    @Param('tenantId') tenantId: string,
    @Query('limit') limit?: string,
    @Query('paged') paged?: string,
    @Query('page') page?: string,
    @Query('type') type?: string,
  ) {
    try {
      if (paged === '1' || paged === 'true') {
        return await this.listPaged(tenantId, page, limit, type);
      }
      const { data } = await this.supabase.db
        .from('notifications')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(parseInt(limit || '50'));
      return data || [];
    } catch (e) {
      this.logger.warn('Notifications list query failed');
      return paged === '1' || paged === 'true'
        ? { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0, counts: {}, unreadCount: 0 }
        : [];
    }
  }

  private async listPaged(tenantId: string, pageRaw?: string, limitRaw?: string, type?: string) {
    const { page, pageSize, from, to } = parsePagination(pageRaw, limitRaw, 10, 100);
    const listQuery = this.supabase.db
      .from('notifications')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId);
    const filteredQuery = type && type !== 'all' ? listQuery.eq('type', type) : listQuery;
    const allCountQuery = this.supabase.db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId);
    const unreadCountQuery = this.supabase.db
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('status', 'unread');
    const typeCountQueries = NOTIFICATION_TYPES.map((notifType) =>
      this.supabase.db
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('type', notifType),
    );

    const [listResult, allCountResult, unreadResult, ...typeResults] = await Promise.all([
      filteredQuery.order('created_at', { ascending: false }).range(from, to),
      allCountQuery,
      unreadCountQuery,
      ...typeCountQueries,
    ]);

    if (listResult.error) {
      this.logger.warn(`Paged notifications query failed: ${listResult.error.message}`);
      return {
        items: [],
        ...pageMeta(0, page, pageSize),
        counts: { all: allCountResult.count || 0 },
        unreadCount: unreadResult.count || 0,
      };
    }

    const counts: Record<string, number> = { all: allCountResult.count || 0 };
    NOTIFICATION_TYPES.forEach((notifType, index) => {
      counts[notifType] = typeResults[index]?.count || 0;
    });

    return {
      items: listResult.data || [],
      ...pageMeta(listResult.count || 0, page, pageSize),
      counts,
      unreadCount: unreadResult.count || 0,
    };
  }

  @Get(':tenantId/unread-count')
  async unreadCount(@Param('tenantId') tenantId: string) {
    try {
      const { count } = await this.supabase.db
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('status', 'unread');
      return { count: count || 0 };
    } catch (e) {
      return { count: 0 };
    }
  }

  @Put(':tenantId/read/:id')
  async markRead(@Param('tenantId') tenantId: string, @Param('id') id: string) {
    try {
      await this.supabase.db
        .from('notifications')
        .update({ status: 'read' })
        .eq('tenant_id', tenantId)
        .eq('id', id);
    } catch (e) { this.logger.error('Failed to mark notification as read', e); }
    return { success: true };
  }

  @Put(':tenantId/read-all')
  async markAllRead(@Param('tenantId') tenantId: string) {
    try {
      await this.supabase.db
        .from('notifications')
        .update({ status: 'read' })
        .eq('tenant_id', tenantId)
        .eq('status', 'unread');
    } catch (e) { this.logger.error('Failed to mark notification as read', e); }
    return { success: true };
  }
}
