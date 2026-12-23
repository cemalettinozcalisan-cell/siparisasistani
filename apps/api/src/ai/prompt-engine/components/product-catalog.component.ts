import { Injectable, Logger } from '@nestjs/common';
import { ProductLookupService } from '../../../common/product-lookup.service';
import { normalizeProductName } from '../../../common/product-name';
import { formatSapGramOptions, isSapProductRow } from '../../../common/sucuk-price-list';
import { PromptContext } from '../prompt-engine.service';

@Injectable()
export class ProductCatalogComponent {
  private readonly logger = new Logger(ProductCatalogComponent.name);
  private cache: Map<string, { at: number; rows: unknown[] }> = new Map();
  private readonly cacheTtlMs = 15_000;

  constructor(private readonly productLookup: ProductLookupService) {}

  async render(ctx: PromptContext): Promise<string> {
    const cached = this.cache.get(ctx.tenantId);
    const products = cached && Date.now() - cached.at < this.cacheTtlMs
      ? cached.rows
      : await this.loadProducts(ctx.tenantId);

    if (!products || products.length === 0) return '';

    const lines: string[] = ['[ÜRÜN KATALOĞU - SADECE BU ÜRÜNLERİ KULLAN]'];
    const sapLines: string[] = [];
    const kangalKgName = (products as Record<string, unknown>[])
      .map((p) => String(p['product_name'] || '').trim())
      .find((name) => {
        const key = normalizeProductName(name);
        return key.includes('kangal') && key.includes('sucuk') && !key.includes('sap') && !key.includes('parmak');
      }) || '';
    const kangalKgLabel = kangalKgName || 'kilogram olarak satılan kangal sucuk';
    const sapGramOptions = formatSapGramOptions(products as Record<string, unknown>[]);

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

      const isSapProduct = isSapProductRow(p);
      if (isSapProduct) {
        const gram = Number(p['avg_weight_gr']) || 0;
        const sapSaleUnit = saleTypes.includes('PAKET') ? 'PAKET' : saleTypes.includes('SAP') ? 'SAP' : unit;
        sapLines.push(`- ${name}: ${price} TL / ${sapSaleUnit}${gram > 0 ? ` (${gram} gr${saleTypes.includes('PAKET') ? ' paket = 1 sap' : ''})` : ''}`);
      }
    }

    lines.push('');
    if (sapLines.length) {
      lines.push('[SAP SUCUK SEÇENEKLERİ - PANELDE AKTİF]');
      lines.push(...sapLines);
      lines.push('SAP KURALLARI:');
      lines.push('- Müşteri sucuk için "adet", "tane", "sap", "bağ" veya "kangal" derse Dana Kangal KG ürününe yönlendirme; paneldeki SAP sucuk gramaj seçeneklerini sun, gramaj sor ve seçimi PAKET olarak ekle.');
      lines.push('- Bu bölümdeki ürünler panelde SAP sucuk olarak tanımlı aktif seçeneklerdir. Müşteri açıkça "sap" veya "sap sucuk" demedikçe/sormadıkça bu seçeneklerden bahsetme, önerme.');
      lines.push(`- Müşteri sap sucuk sorarsa SEÇENEKLERİ kibar bir dille say; sap sucukların gramajının değişkenlik gösterebileceğini, isterse KG olarak (${kangalKgLabel}) satın alabileceğini söyle.`);
      lines.push(`- Müşteri sap sucukta ısrar ederse hangi gramajdan istediğini sor${sapGramOptions ? ` (paneldeki seçenekler: ${sapGramOptions})` : ''}. Gramaj söylemeden "4 sap" derse kendiliğinden bir gramaj SEÇME; hangi gramaj olduğunu sor. Seçilen ürünü paneldeki adıyla ve PAKET olarak siparişe al (1 sap = 1 paket).`);
      lines.push(`- "Sap sucuk" ${kangalKgLabel} ile aynı değildir; müşteriyi ${kangalKgLabel} ürününe yönlendirme.`);
    } else {
      lines.push('[SAP SUCUK SEÇENEKLERİ]');
      lines.push('Panelde aktif SAP sucuk ürünü TANIMLI DEĞİL.');
      lines.push('- Müşteri sap sucuk sorarsa/isterse sipariş oluşturma; "Efendim, sap sucukların ağırlığı değişebileceği için net tutar ancak tartımdan sonra belirlenir; bu nedenle kilogram olarak alırsanız net tutarı söyleyebilirim." de.');
      lines.push('- Müşteri sap sucukta ısrar ederse "Efendim, sistemde sap olarak seçenek görünmüyor; talebinizi aldım, yetkili arkadaşlara iletiyorum, size en kısa zamanda dönüş yapacaklardır." de ve report_issue aracını çağır (type="sap_request", description="Müşteri SAP sucuk talep ediyor; panelde SAP ürünü tanımlı değil"). Siparişi SAP olarak OLUŞTURMA.');
    }

    lines.push('');
    lines.push('SATIŞ KURALLARI:');
    lines.push('- KG = kilogram ile satılır. Müşteri "2 kilo" derse KG olarak al.');
    lines.push('- GR = gram ile satılır. Ürünün fiyatı 1 gram fiyatıdır; "200 gr" derse quantity=200, unit=GR kullan.');
    lines.push('- PAKET = paket bazında satılır. Ürünün fiyatı 1 paket fiyatıdır; paket gramajı ürünün [Paket: X gr] bilgisindedir. Müşteri "1 paket" derse quantity=1, unit=PAKET kullan.');
    lines.push('- PAKET üründe müşteri paket gramajını söylerse (ör. 200 gr paket için "200 gr") bunu 1 PAKET olarak anla; katları da paket adedine çevir. Gramaj pakete uymuyorsa uydurma, açıkla.');
    lines.push(`- SAP sucuk seçenekleri panelde ayrı ürünlerdir (genellikle "Sap Sucuk" kategorisinde veya adında "Sap" geçer). Bu ürünler PAKET olarak tanımlıysa PAKET kuralı geçerlidir (1 sap = 1 paket) ve toplam KESİNDİR. Yalnızca sale_types içinde SAP olan ürünlerde değişken ağırlık/SAP kuralı uygulanır. Müşteri sap sucuk isterse [SAP SUCUK SEÇENEKLERİ] bölümünü kullan; "sap sucuk" ${kangalKgLabel} ile aynı değildir.`);
    lines.push('- ADET = tek tek satılır. Müşteri "5 tane" derse adet olarak al.');
    lines.push('- KOLI = koli bazında satılır.');
    lines.push('- TEPSI = tepsi bazında satılır. Müşteri "tepsi" derse tepsi olarak al.');
    lines.push('- PALET = palet bazında satılır. Müşteri "palet" derse palet olarak al.');
    lines.push('- TOPTAN/PERAKENDE AYRIMI: Yalnızca sipariş miktarı ile ürünün "min toptan" (wholesale_min_qty) değeri karşılaştırılır. Miktar min toptan değerine eşit veya büyükse toptan fiyat uygulanır; küçükse perakende fiyat uygulanır.');
    lines.push('- TOPTAN ÖRNEK: Ürünün min toptan değeri 20 KG ise 4 KG alımda toptan fiyat UYGULANMAZ; 4 KG için perakende fiyat söylenir. Miktar min toptan değerinin altındayken toptan fiyatı ASLA söyleme.');
    lines.push('- "koli", "tepsi", "palet", "sap", "toplu", "yük", "paket" gibi kelimeler tek başına toptan sebebi değildir. Büyük miktar veya bu kelimeler kullanıldı diye min toptan eşiği yok sayılmaz.');
    lines.push('- Min toptan değeri tanımlı değilse veya miktar eşiğin altındaysa toptan fiyat uygulanmaz; müşteri toptan fiyat soruyorsa yalnızca bilgi talebi akışını kullan.');
    lines.push('- Toptan fiyat uygulanıyorsa müşteriye toptan birim fiyatı net söyle ve onayını al.');
    lines.push('- Ürünün "Kural" (AI Kuralı) alanındaki esnaf tarafından doğrulanmış bilgileri (eş anlamlı ürün adları, içerik, bağırsak/katkı maddesi vb.) ürün sorularında kullan.');
    lines.push('- Değişken ağırlıklı ürünlerde (sale_types içinde SAP olan ve avg/min/max tanımlı ürünlerde) müşteriye kesin fiyat yerine "tartımdan sonra netleşir" de.');
    lines.push('- Müşteri kg fiyatı sorarsa ürünün kg fiyatını söyle. SAP satış tipi tanımlı ürünlerde fiyat sorulursa "ağırlık değiştiği için kg üzerinden hesaplanır" de; PAKET olarak tanımlı sap sucuk seçeneklerinde ise paket fiyatı KESİNDİR.');
    lines.push('- Ürün bilgisi verirken yalnızca ürün adı + fiyat ver. Normal ürün/fiyat/sipariş cevaplarında link, URL, web adresi, görsel, QR veya sayfa bağlantısı paylaşma. İSTİSNA: Müşteri açıkça ürün görselleri/fotoğrafları veya web sitesi olup olmadığını sorarsa [WEB SİTESİ] bölümündeki kurallara uy. Ödeme amaçlı link/QR isteğinde mevcut ödeme akışını kullan.');
    lines.push('- Her ürünün birden çok satış tipi olabilir. Müşterinin söylediği birime göre satış tipini belirle.');

    lines.push('- KG/GR/PAKET/ADET/KOLI/TEPSI/PALET: toplam KESIN; "yaklasik" deme.');
    lines.push('- Yalnızca sale_types içinde SAP olan ürünlerde: panelde avg/min/max gramaj varsa ortalama/tahmini fiyat; yoksa tutar soyleme, kesin tutar tartimdan sonra. PAKET olarak tanımlı sap sucuk seçenekleri bu kapsamda değildir; onlar KESİN PAKET fiyatıdır.');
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
