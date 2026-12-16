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
      if (saleTypes.includes('PAKET')) {
        const avg = Number(p['avg_weight_gr']) || 0;
        if (avg > 0) line += ` [Paket: ${avg} gr]`;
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
    lines.push('- GR = gram ile satılır. Ürünün fiyatı 1 gram fiyatıdır; "200 gr" derse quantity=200, unit=GR kullan.');
    lines.push('- PAKET = paket bazında satılır. Ürünün fiyatı 1 paket fiyatıdır; paket gramajı ürünün [Paket: X gr] bilgisindedir. Müşteri "1 paket" derse quantity=1, unit=PAKET kullan.');
    lines.push('- PAKET üründe müşteri paket gramajını söylerse (ör. 200 gr paket için "200 gr") bunu 1 PAKET olarak anla; katları da paket adedine çevir. Gramaj pakete uymuyorsa uydurma, açıkla.');
    lines.push('- SAP = adet ile satılır, her bir sapın ağırlığı değişebilir. Müşteri "2 sap" derse adet olarak al.');
    lines.push('- ADET = tek tek satılır. Müşteri "5 tane" derse adet olarak al.');
    lines.push('- KOLI = koli bazında satılır.');
    lines.push('- TEPSI = tepsi bazında satılır. Müşteri "tepsi" derse tepsi olarak al.');
    lines.push('- PALET = palet bazında satılır. Müşteri "palet" derse palet olarak al.');
    lines.push('- TOPTAN/PERAKENDE AYRIMI: Yalnızca sipariş miktarı ile ürünün "min toptan" (wholesale_min_qty) değeri karşılaştırılır. Miktar min toptan değerine eşit veya büyükse toptan fiyat uygulanır; küçükse perakende fiyat uygulanır.');
    lines.push('- "koli", "tepsi", "palet", "sap", "toplu", "yük", "paket" gibi kelimeler tek başına toptan sebebi değildir. Büyük miktar veya bu kelimeler kullanıldı diye min toptan eşiği yok sayılmaz.');
    lines.push('- Min toptan değeri tanımlı değilse veya miktar eşiğin altındaysa toptan fiyat uygulanmaz; müşteri toptan fiyat soruyorsa yalnızca bilgi talebi akışını kullan.');
    lines.push('- Toptan fiyat uygulanıyorsa müşteriye toptan birim fiyatı net söyle ve onayını al.');
    lines.push('- Ürünün "Kural" (AI Kuralı) alanındaki esnaf tarafından doğrulanmış bilgileri (eş anlamlı ürün adları, içerik, bağırsak/katkı maddesi vb.) ürün sorularında kullan.');
    lines.push('- Değişken ağırlıklı ürünlerde (sap gibi) müşteriye kesin fiyat yerine "tartımdan sonra netleşir" de.');
    lines.push('- Müşteri kg fiyatı sorarsa ürünün kg fiyatını söyle. Sap fiyatı sorarsa "ağırlık değiştiği için kg üzerinden hesaplanır" de.');
    lines.push('- Ürün bilgisi verirken SADECE ürün adı + fiyat olarak paylaş. Link, URL, web adresi, görsel, QR veya sayfa bağlantısı KESİNLİKLE paylaşMA.');
    lines.push('- Her ürünün birden çok satış tipi olabilir. Müşterinin söylediği birime göre satış tipini belirle.');

    lines.push('- KG/GR/PAKET/ADET/KOLI/TEPSI/PALET: toplam KESIN; "yaklasik" deme.');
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
