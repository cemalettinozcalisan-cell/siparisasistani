import { Injectable, Logger } from '@nestjs/common';
import { ProductLookupService } from '../../../common/product-lookup.service';
import { PromptContext } from '../prompt-engine.service';

@Injectable()
export class ProductCatalogComponent {
  private readonly logger = new Logger(ProductCatalogComponent.name);
  private cache: Map<string, { at: number; rows: unknown[] }> = new Map();
  private readonly cacheTtlMs = 60_000;

  constructor(private readonly productLookup: ProductLookupService) {}

  async render(ctx: PromptContext): Promise<string> {
    const cached = this.cache.get(ctx.tenantId);
    const products = cached && Date.now() - cached.at < this.cacheTtlMs
      ? cached.rows
      : await this.loadProducts(ctx.tenantId);

    if (!products || products.length === 0) return '';

    const lines: string[] = ['[ÜRÜN KATALOĞU - SADECE BU ÜRÜNLERİ KULLAN]'];

    for (const p of products as Record<string, unknown>[]) {
      const name = p['product_name'] || '';
      const price = Number(p['price'] || 0).toLocaleString('tr-TR');
      const wholesalePrice = p['wholesale_price'] ? Number(p['wholesale_price']).toLocaleString('tr-TR') : null;
      const wholesaleMin = Number(p['wholesale_min_qty'] || 0);
      const minOrder = Number(p['min_order_qty'] || 0);
      const raw = p['sale_types'];
      const saleTypes: string[] = typeof raw === 'string' ? JSON.parse(raw) : (Array.isArray(raw) ? raw : ['KG']);
      const unit = p['unit'] || 'KG';
      const category = p['category'] || '';
      const variableWeight = p['variable_weight'];
      const aiRules = p['ai_rules'] as string || '';
      const ingredients = String(p['ingredients'] || '').trim();
      const storageNote = String(p['storage_note'] || '').trim();

      const typeStr = saleTypes.join(' / ');
      let line = `- ${name}: ${price} TL / ${typeStr}`;
      if (wholesalePrice) line += ` [Toptan: ${wholesalePrice} TL/${unit}${wholesaleMin > 0 ? ` - min ${wholesaleMin} ${saleTypes[0]}` : ''}]`;
      if (minOrder > 0) line += ` [Min. Sipariş: ${minOrder} ${saleTypes[0]}]`;
      if (category) line += ` (${category})`;

      if (saleTypes.includes('SAP')) {
        const avg = Number(p['avg_weight_gr']) || 0;
        const minW = Number(p['min_weight_gr']) || 0;
        const maxW = Number(p['max_weight_gr']) || 0;
        if (avg || minW || maxW) {
          line += ` [Değişken ağırlıklı ürün: sap başına ~${avg || '?'}gr (${minW || '?'}-${maxW || '?'}gr arası)]`;
        }
      }

      if (ingredients) line += ` | İçerik: ${ingredients}`;
      if (storageNote) line += ` | Saklama: ${storageNote}`;
      if (aiRules) {
        line += ` | Kural: ${aiRules}`;
      }

      lines.push(line);
    }

    lines.push('');
    lines.push('SATIŞ KURALLARI:');
    lines.push('- KG = kilogram ile satılır. Müşteri "2 kilo" derse KG olarak al.');
    lines.push('- SAP = adet ile satılır, her bir sapın ağırlığı değişebilir. Müşteri "2 sap" derse adet olarak al.');
    lines.push('- ADET = tek tek satılır. Müşteri "5 tane" derse adet olarak al.');
    lines.push('- KOLI = koli bazında satılır.');
    lines.push('- TEPSI = tepsi bazında satılır. Müşteri "tepsi" derse tepsi olarak al.');
    lines.push('- PALET = palet bazında satılır. Müşteri "palet" derse palet olarak al.');
    lines.push('- TOPLAM ALGISI: Müşteri "10 tepsi", "30 koli", "2 palet" gibi büyük miktarlar söylüyorsa TOPTAN sipariş olarak değerlendir. source="WHOLESALE" kullan.');
    lines.push('- Müşteri perakende miktarlarda (1-5 kg, 1-2 adet gibi) source="PERAKENDE" kullan.');
    lines.push('- Toptan müşterilerde özel fiyat varsa onu kullan, yoksa normal fiyatı kullan.');
    lines.push('- Toptan fiyat (wholesale_price) SADECE miktar, ürünün "min toptan" değerine eşit veya büyükse uygulanır. Min değer girilmemişse büyük miktarlarda (ör. 10+ kg) uygula.');
    lines.push('- Toptan siparişte müşteriye toptan birim fiyatı net söyle, onayını al, sonra siparişi oluştur (source="WHOLESALE").');
    lines.push('- Değişken ağırlıklı ürünlerde (sap gibi) müşteriye kesin fiyat yerine "tartımdan sonra netleşir" de.');
    lines.push('- Müşteri kg fiyatı sorarsa ürünün kg fiyatını söyle. Sap fiyatı sorarsa "ağırlık değiştiği için kg üzerinden hesaplanır" de.');
    lines.push('- Ürün bilgisi verirken SADECE ürün adı + fiyat olarak paylaş. Link, URL, web adresi, görsel, QR veya sayfa bağlantısı KESİNLİKLE paylaşMA.');
    lines.push('- Her ürünün birden çok satış tipi olabilir. Müşterinin söylediği birime göre satış tipini belirle.');

    lines.push('- KG/ADET/KOLI/TEPSI/PALET: toplam KESIN; "yaklasik" deme.');
    lines.push('- SAP: panelde avg/min/max gramaj varsa ortalama/tahmini fiyat; yoksa tutar soyleme, kesin tutar tartimdan sonra.');
    return lines.join('\n');
  }

  async findProduct(tenantId: string, productName: string) {
    const products = await this.productLookup.listActive(tenantId);
    const query = String(productName || '').trim().toLocaleLowerCase('tr-TR');
    if (!query) return products.slice(0, 5);
    return products
      .filter((p) =>
        String((p as Record<string, unknown>).product_name || '')
          .toLocaleLowerCase('tr-TR')
          .includes(query),
      )
      .slice(0, 5);
  }

  private async loadProducts(tenantId: string) {
    const data = await this.productLookup.listActive(tenantId);
    if (data) this.cache.set(tenantId, { at: Date.now(), rows: data });
    return data;
  }
}
