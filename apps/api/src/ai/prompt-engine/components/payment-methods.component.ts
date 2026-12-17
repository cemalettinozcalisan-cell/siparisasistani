import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../../../common/supabase.client';
import { normalizeWebsiteUrl } from '../../../common/website';
import { PromptContext } from '../prompt-engine.service';

@Injectable()
export class PaymentMethodsComponent {
  constructor(private readonly supabase: SupabaseService) {}

  async render(ctx: PromptContext): Promise<string> {
    const { data: settings } = await this.supabase.db
      .from('settings')
      .select('payment_paytr, payment_iyzico, payment_website, website_url')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    const { data: tenant } = await this.supabase.db
      .from('tenants')
      .select('iban')
      .eq('id', ctx.tenantId)
      .single();

    // Tenant ayarları web sitesi URL'si ve ödeme bayrağı için kanonik kaynaktır.
    const { data: tsSettings } = await this.supabase.db
      .from('tenant_settings')
      .select('payment_website, website_url, cash_on_delivery_enabled')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    const codSettings = tsSettings as { cash_on_delivery_enabled?: boolean } | null;
    const websiteEnabled = tsSettings
      ? tsSettings.payment_website === true
      : settings?.payment_website === true;
    const websiteUrl = normalizeWebsiteUrl(tsSettings?.website_url)
      || normalizeWebsiteUrl(settings?.website_url);

    const methods: string[] = [];

    if (tenant?.iban) {
      methods.push(`- IBAN (Havale/EFT): ${tenant.iban}`);
    }
    if (websiteEnabled) {
      methods.push(`- Web Sitesi (Kredi Kartı): ${websiteUrl || 'Adres tanımlı değil'}`);
    }
    if (settings?.payment_paytr) {
      methods.push('- Kredi Kartı (PayTR)');
    }
    if (settings?.payment_iyzico) {
      methods.push('- Kredi Kartı (Iyzico)');
    }
    if (codSettings?.cash_on_delivery_enabled) {
      methods.push('- Kapıda Ödeme (Nakit/Kredi Kartı)');
    }

    if (methods.length === 0) return '';

    const hasCOD = !!codSettings?.cash_on_delivery_enabled;
    return ['[ÖDEME YÖNTEMLERİ — SADECE BUNLAR MEVCUTTUR]',
      ...methods,
      '',
      hasCOD
        ? 'Kapıda ödeme mevcuttur, müşteri isterse teklif et.'
        : 'Kapıda ödeme YOKTUR. Müşteri "kapıda" veya "nakit" derse: "Maalesef kapıda ödeme seçeneğimiz yok. IBAN veya kredi kartı kullanabilirsiniz." de.',
    ].join('\n');
  }
}
