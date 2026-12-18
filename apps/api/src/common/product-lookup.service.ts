import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from './supabase.client';
import { AliasEngineService } from '../alias-engine/alias-engine.service';
import { canonicalizeProductQuery, normalizeProductName, tokenSimilarity } from './product-name';

/**
 * Ürün adı → tek kanonik ürün satırı.
 * Katmanlı çözümleme: normalize tam ad → açık alias → benzersiz/yüksek güvenli
 * yazım toleransı. Belirsiz veya eşleşmeyen isimlerde null döner; rastgele/ucuz
 * ürün seçmez.
 */
@Injectable()
export class ProductLookupService {
  private readonly logger = new Logger(ProductLookupService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly aliasEngine: AliasEngineService,
  ) {}

  async listActive(tenantId: string): Promise<Record<string, unknown>[]> {
    const { data } = await this.supabase.db
      .from('products')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('active', true)
      .is('deleted_at', null)
      .order('product_name');

    const rows = (data || []) as Record<string, unknown>[];
    const byName = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const key = normalizeProductName(row.product_name);
      if (!key) continue;
      const current = byName.get(key);
      if (!current || Number(row.price || 0) < Number(current.price || 0)) {
        byName.set(key, row);
      }
    }
    return Array.from(byName.values()).sort((a, b) =>
      String(a.product_name || '').localeCompare(String(b.product_name || ''), 'tr'),
    );
  }

  async findByName(tenantId: string, name: string): Promise<Record<string, unknown> | null> {
    const clean = String(name || '').trim();
    if (!clean) return null;

    const normalized = canonicalizeProductQuery(clean);
    if (!normalized) return null;

    // "sucuk" tek başına belirsiz: çeşit sorulmalı, varsayılan ürün seçilmemeli.
    const hasType = /kangal|sap|acisiz|acili|normal|dana|parmak|kuzu|ceviz|isot|bahar|kasap|klasik/.test(normalized);
    if (normalized === 'sucuk' || (normalized.includes('sucuk') && !hasType)) return null;

    const products = await this.listActive(tenantId);
    if (!products.length) return null;

    const findExact = (query: string) => {
      const matches = products.filter((p) => normalizeProductName(p.product_name) === query);
      if (!matches.length) return null;
      return matches.sort((a, b) => Number(a.price || 0) - Number(b.price || 0))[0];
    };

    // 1) Normalize tam ürün adı
    const exact = findExact(normalized);
    if (exact) return exact;

    // 2) Panelde kayıtlı açık alias (rename sonrası eski ad dahil)
    try {
      const resolved = await this.aliasEngine.resolve(tenantId, normalized);
      if (resolved.matched && resolved.confidence >= 95) {
        const byAlias = findExact(normalizeProductName(resolved.productName));
        if (byAlias) return byAlias;
      }
    } catch {
      /* alias hatası ürün çözümünü engellemesin */
    }

    // 3) Kontrollü yazım toleransı: tüm sorgu kelimeleri eşleşmeli, tek güçlü aday olmalı.
    const queryTokens = this.tokens(normalized);
    if (!queryTokens.length) return null;

    const scored: { product: Record<string, unknown>; score: number }[] = [];
    for (const product of products) {
      const productNorm = normalizeProductName(product.product_name);
      const productTokens = this.tokens(productNorm);
      if (!productTokens.length) continue;
      // Müşteri açıkça "sap" demediyse SAP paketlerini adaylara karıştırma.
      if (!queryTokens.includes('sap') && productTokens.includes('sap')) continue;

      const tokenScores = queryTokens.map((qt) => {
        const best = Math.max(...productTokens.map((pt) => tokenSimilarity(qt, pt)));
        return best;
      });
      const weakest = Math.min(...tokenScores);
      if (weakest < 0.78) continue;
      const score = tokenScores.reduce((sum, value) => sum + value, 0) / tokenScores.length;
      if (score < 0.82) continue;
      scored.push({ product, score });
    }

    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) return null;
    if (scored.length > 1 && scored[0].score - scored[1].score < 0.08) {
      this.logger.log(`Ürün adı belirsiz, otomatik seçim yapılmadı: "${clean}"`);
      return null;
    }
    this.logger.log(
      `Ürün yazım toleransıyla eşleşti: "${clean}" → "${scored[0].product.product_name}" (${scored[0].score.toFixed(2)})`,
    );
    return scored[0].product;
  }

  private tokens(normalized: string): string[] {
    return normalized
      .split(/\s+/)
      .map((token) => {
        if (token === 'gram' || token === 'grams') return 'gr';
        if (token === 'kilo' || token === 'kilogram') return 'kg';
        return token;
      })
      .filter(Boolean);
  }
}
