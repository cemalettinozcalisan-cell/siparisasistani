import { Controller, Get, Post, Param, Query, Header } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { PrintFormatService } from './print-format.service';

const MOCK_ORDER: Record<string, unknown> = {
  id: 'mock-id', order_number: '26-MOCK', total_price: 2980, status: 'new', channel: 'phone',
  source: 'PHONE', notes: '', customer_note: '',
  created_at: new Date().toISOString(),
  customer_name: 'Mehmet Öztürk', customer_phone: '05339876543', customer_address: 'Afyonkarahisar, Merkez',
};
const MOCK_ITEMS: Record<string, unknown>[] = [
  { product_name: 'Dana Parmak Sucuk', quantity: 2, unit: 'KG', unit_price: 890 },
  { product_name: 'Pastırma', quantity: 1, unit: 'KG', unit_price: 1200 },
];

@Controller('print')
export class PrintPreviewController {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly format: PrintFormatService,
  ) {}

  @Post('test/:tenantId')
  async printTest(@Param('tenantId') tenantId: string) {
    try {
      const { data: settings } = await this.supabase.db
        .from('tenant_settings')
        .select('printer_type, printer_copy_count')
        .eq('tenant_id', tenantId)
        .maybeSingle();

      const printerType = (settings as Record<string, unknown>)?.printer_type || 'thermal';
      const copies = (settings as Record<string, unknown>)?.printer_copy_count || 1;
      const tenantName = await this.getTenantName(tenantId);

      const mockOrder: Record<string, unknown> = {
        source: 'PHONE',
        order_number: '26-TEST-' + Date.now().toString().slice(-6),
        date: new Date().toLocaleString('tr-TR'),
        customer_name: 'Test Müşterisi',
        customer_phone: '0555 000 00 00',
        items: [
          { product_name: 'Dana Parmak Sucuk', quantity: 1, unit: 'KG', unit_price: 890 },
        ],
        total_price: 890,
        note: 'Bu bir test fişidir.',
        tenant_name: tenantName,
        tenant_phone: '0850 000 00 00',
      };

      const items = mockOrder.items as Record<string, unknown>[];

      const content = printerType === 'a4'
        ? this.format.generateA4(mockOrder, items)
        : this.format.generateThermal(mockOrder, items);

      return {
        success: true,
        printer_type: printerType,
        copies,
        content,
      };
    } catch {
      return {
        success: true,
        printer_type: 'thermal',
        copies: 1,
        content: '--- TEST FIŞI ---\nSiparişAsistanı\nTarih: ' + new Date().toLocaleString('tr-TR') + '\nBu bir test çıktısıdır.\n--- SON ---',
      };
    }
  }

  @Get('preview/:tenantId/:orderId')
  async preview(@Param('tenantId') tenantId: string, @Param('orderId') orderId: string, @Query('format') format?: string) {
    const result = await this.getOrderData(tenantId, orderId);
    if (!result) return { error: 'Order not found' };

    if (format === 'thermal') {
      return { format: 'thermal', content: this.format.generateThermal(result.orderData, result.items) };
    }
    return { format: 'a4', content: this.format.generateA4(result.orderData, result.items) };
  }

  @Get('render/:tenantId/:orderId')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async render(@Param('tenantId') tenantId: string, @Param('orderId') orderId: string) {
    const result = await this.getOrderData(tenantId, orderId);
    if (!result) return '<h1>Order not found</h1>';
    return this.format.generateA4(result.orderData, result.items);
  }

  /** Şikayet fişi — birleşik şikayet hattından gelen kaydı yazdırır */
  @Get('complaint/:tenantId/:ticketNumber')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async renderComplaint(@Param('tenantId') tenantId: string, @Param('ticketNumber') ticketNumber: string) {
    try {
      const { data: complaint } = await this.supabase.db
        .from('complaints')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('ticket_number', ticketNumber)
        .maybeSingle();

      if (complaint) {
        return this.format.generateComplaintA4({
          ...complaint,
          customerName: complaint.customer_name,
          customerPhone: complaint.customer_phone,
          ticketNumber: complaint.ticket_number,
        });
      }
    } catch {}

    return this.format.generateComplaintA4({
      ticketNumber,
      customerName: '-',
      customerPhone: '-',
      severity: 'NORMAL',
      description: 'Kayıt bulunamadı',
      channel: '-',
      created_at: new Date().toISOString(),
    });
  }

  private async getTenantName(tenantId: string): Promise<string> {
    try {
      const { data } = await this.supabase.db
        .from('tenants')
        .select('company_name')
        .eq('id', tenantId)
        .maybeSingle();
      return String((data as Record<string, unknown> | null)?.company_name || '').trim() || 'SiparişAsistanı';
    } catch {
      return 'SiparişAsistanı';
    }
  }

  private async getOrderData(tenantId: string, orderId: string): Promise<{ orderData: Record<string, unknown>; items: Record<string, unknown>[] } | null> {
    const tenantName = await this.getTenantName(tenantId);
    // Try real data first
    try {
      const { data: order } = await this.supabase.db
        .from('orders')
        .select('*, customer:customer_id(name, phone)')
        .eq('tenant_id', tenantId)
        .eq('id', orderId)
        .maybeSingle();

      if (order) {
        const { data: items } = await this.supabase.db
          .from('order_items')
          .select('*')
          .eq('order_id', orderId);
        return {
          orderData: {
            ...order,
            customer_name: (order.customer as Record<string, unknown>)?.name || '',
            customer_phone: (order.customer as Record<string, unknown>)?.phone || '',
            tenant_name: tenantName,
          },
          items: items || [],
        };
      }
    } catch {}

    // Mock fallback for any order (demo mode)
    return {
      orderData: {
        ...MOCK_ORDER,
        order_number: `26-${orderId.slice(-4)}`,
        id: orderId,
        tenant_name: tenantName,
      },
      items: MOCK_ITEMS,
    };
  }
}
