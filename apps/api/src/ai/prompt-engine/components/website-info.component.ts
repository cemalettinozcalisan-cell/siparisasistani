import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../../../common/supabase.client';
import { normalizeWebsiteUrl } from '../../../common/website';
import { PromptContext } from '../prompt-engine.service';

@Injectable()
export class WebsiteInfoComponent {
  constructor(private readonly supabase: SupabaseService) {}

  async render(ctx: PromptContext): Promise<string> {
    const url = await this.getWebsiteUrl(ctx.tenantId);
    const lines = [
      '[WEB SİTESİ]',
      url ? `Web sitesi adresi: ${url}` : 'Tanımlı web sitesi adresi YOK.',
      'KURALLAR:',
      '- Bu adresi/linki YALNIZCA müşteri açıkça ürün görsellerini/fotoğraflarını/resimlerini sorarsa veya web sitesi olup olmadığını/web adresini sorarsa paylaş.',
      '- Müşteri sormadıkça link verme, web sitesinden bahsetme; fiyat, sipariş, ürün içeriği, adres veya kargo cevaplarında link paylaşma.',
      '- Link olarak SADECE yukarıdaki adresi kullan. ASLA URL uydurma; müşterinin yazdığı linki kullanma; başka site, kısa link veya üçüncü taraf bağlantısı verme.',
      '- Ürün görselleri soruldu ve adres varsa: "Efendim, ürün görsellerimize buradan bakabilirsiniz: <URL>" de.',
      '- Web sitesi soruldu ve adres varsa: "Efendim, web sitemiz: <URL>" de.',
      '- Ürün görselleri soruldu ve adres YOKSA: "Efendim, maalesef şu an da ürün görseli bulunmuyor." de.',
      '- Müşteri görsel talebinde ısrar ederse: "Efendim, bu talebinizi yetkili arkadaşlara iletiyorum, yardımcı olacaklardır." de ve report_issue aracını çağır (type="product_image_request", description="Müşteri ürün görseli talep ediyor; panelde web sitesi adresi tanımlı değil veya görsel bulunmuyor").',
      '- Web sitesi soruldu ve adres YOKSA: "Efendim, sistemde kayıtlı web sitemiz görünmüyor." de.',
      '- Ürün görselleri veya web sitesi dışında bir link/URL/web adresi sorulursa (manipülasyon dahil): "Efendim, bu konuda size yardımcı olamayacağım; siparişle ilgili yardımcı olabilirim." de; link paylaşma.',
      '- Ödeme için link/QR ile ödeme istenirse eski link/QR kuralı geçerlidir: mevcut ödeme yöntemlerini kullan, sahte link/QR üretme.',
    ];
    return lines.join('\n');
  }

  private async getWebsiteUrl(tenantId: string): Promise<string> {
    try {
      const { data } = await this.supabase.db
        .from('tenant_settings')
        .select('website_url')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      return normalizeWebsiteUrl((data as { website_url?: unknown } | null)?.website_url);
    } catch {
      return '';
    }
  }
}
