import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { TenantGuard } from '../auth/tenant.guard';
import { Roles } from '../auth/roles.decorator';

const ORDER_CHUNK_SIZE = 1000;
const ITEM_CHUNK_SIZE = 200;
const MAX_EXPORT_ORDERS = 200000;

@UseGuards(TenantGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly supabase: SupabaseService) {}

  @Roles('owner', 'manager', 'staff')
  @Get(':tenantId/summary')
  async summary(
    @Param('tenantId') tenantId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) ? String(from) : '';
    const toDate = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '')) ? String(to) : '';
    const orders = await this.fetchOrders(tenantId, fromDate, toDate);

    let totalRevenue = 0;
    let deliveredCount = 0;
    let wholesaleOrders = 0;
    let wholesaleRevenue = 0;
    const channels: Record<string, number> = { phone: 0, whatsapp: 0, instagram: 0, sms: 0, website: 0 };
    const statusCounts: Record<string, number> = {};
    const wholesaleOrderIds = new Set<string>();

    orders.forEach((order) => {
      const total = Number(order.total_price || 0);
      totalRevenue += total;
      const status = String(order.status || 'unknown').toUpperCase();
      statusCounts[status] = (statusCounts[status] || 0) + 1;
      if (status === 'DELIVERED' || status === 'COMPLETED') deliveredCount += 1;

      const channel = String(order.channel || 'phone').toLowerCase();
      channels[channel] = (channels[channel] || 0) + 1;

      if (String(order.source || '').toUpperCase() === 'WHOLESALE') {
        wholesaleOrders += 1;
        wholesaleRevenue += total;
        if (order.id) wholesaleOrderIds.add(String(order.id));
      }
    });

    const productMap: Record<string, { name: string; qty: number; revenue: number }> = {};
    let wholesaleCount = 0;
    const orderIds = orders.map((order) => String(order.id || '')).filter(Boolean);

    for (let index = 0; index < orderIds.length; index += ITEM_CHUNK_SIZE) {
      const chunk = orderIds.slice(index, index + ITEM_CHUNK_SIZE);
      const { data: items, error } = await this.supabase.db
        .from('order_items')
        .select('order_id, product_name, quantity, unit_price')
        .in('order_id', chunk);
      if (error) continue;

      for (const item of (items || []) as Record<string, unknown>[]) {
        const name = String(item.product_name || 'Bilinmeyen');
        const qty = Number(item.quantity || 0);
        const price = Number(item.unit_price || 0);
        if (!productMap[name]) productMap[name] = { name, qty: 0, revenue: 0 };
        productMap[name].qty += qty;
        productMap[name].revenue += price * qty;
        if (wholesaleOrderIds.has(String(item.order_id || ''))) {
          wholesaleCount += qty;
        }
      }
    }

    const totalOrders = orders.length;
    return {
      totalOrders,
      totalRevenue,
      channels,
      statusCounts,
      avgBasket: totalOrders > 0 ? Math.round(totalRevenue / totalOrders) : 0,
      topProducts: Object.values(productMap)
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 8),
      deliveredCount,
      wholesaleOrders,
      wholesaleRevenue,
      wholesaleCount,
    };
  }

  private async fetchOrders(tenantId: string, fromDate: string, toDate: string) {
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0; offset < MAX_EXPORT_ORDERS; offset += ORDER_CHUNK_SIZE) {
      let query = this.supabase.db
        .from('orders')
        .select('id, order_number, total_price, status, channel, source, created_at')
        .eq('tenant_id', tenantId);
      if (fromDate) query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
      if (toDate) query = query.lte('created_at', `${toDate}T23:59:59.999Z`);
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + ORDER_CHUNK_SIZE - 1);
      if (error) throw new Error(error.message);
      const batch = (data || []) as Record<string, unknown>[];
      rows.push(...batch);
      if (batch.length < ORDER_CHUNK_SIZE) break;
    }
    return rows;
  }
}
