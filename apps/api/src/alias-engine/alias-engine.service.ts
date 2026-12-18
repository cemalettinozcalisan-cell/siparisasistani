import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.client';
import { canonicalizeProductQuery, normalizeProductName } from '../common/product-name';

/**
 * Ürün adı alias motoru.
 * Yalnızca paneldeki gerçek ürün adları ve product_aliases tablosundaki açık
 * eşleşmeleri kullanır; kelime/parça tahmini veya güncelliğini yitirmiş sabit
 * "sucuk türü" eşleşmeleri yapmaz.
 */
@Injectable()
export class AliasEngineService {
  private readonly logger = new Logger(AliasEngineService.name);
  private readonly cacheTtlMs = 30_000;
  private cache: Map<string, { at: number; map: Map<string, string> }> = new Map();

  constructor(private readonly supabase: SupabaseService) {}

  async resolve(tenantId: string, rawProductName: string): Promise<{
    productName: string;
    matched: boolean;
    confidence: number;
  }> {
    const clean = canonicalizeProductQuery(rawProductName);
    if (!clean) return { productName: rawProductName, matched: false, confidence: 0 };

    const aliases = await this.getAliasMap(tenantId);
    const direct = aliases.get(clean);
    if (direct) {
      return { productName: direct, matched: true, confidence: 100 };
    }

    // "kangal sucuk / normal sucuk / kasap sucuk / acısız sucuk" gibi jenerik
    // ifadeler yalnızca tek bir non-SAP kangal sucuk ürünü varsa eşleşir.
    if (/^(kangal|normal|kasap|klasik|acisiz)(\s+sucuk)?$/.test(clean)) {
      const candidates = new Set<string>();
      for (const [key, productName] of aliases) {
        const keyNorm = normalizeProductName(key);
        const productNorm = normalizeProductName(productName);
        if (
          productNorm.includes('kangal') &&
          productNorm.includes('sucuk') &&
          !productNorm.includes('sap') &&
          (keyNorm.includes('kangal') || productNorm.includes('kangal'))
        ) {
          candidates.add(productName);
        }
      }
      if (candidates.size === 1) {
        return { productName: Array.from(candidates)[0], matched: true, confidence: 100 };
      }
    }

    return { productName: rawProductName, matched: false, confidence: 0 };
  }

  async getAliasMap(tenantId: string): Promise<Map<string, string>> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.at < this.cacheTtlMs) return cached.map;

    const map = new Map<string, string>();

    const { data: products } = await this.supabase.db
      .from('products')
      .select('id, product_name')
      .eq('tenant_id', tenantId)
      .eq('active', true)
      .is('deleted_at', null);

    const productById = new Map<string, string>();
    for (const p of (products || []) as Record<string, unknown>[]) {
      const name = String(p.product_name || '').trim();
      const key = normalizeProductName(name);
      const id = String(p.id || '').trim();
      if (!name || !key) continue;
      map.set(key, name);
      if (id) productById.set(id, name);
    }

    const { data: aliases } = await this.supabase.db
      .from('product_aliases')
      .select('alias, product_id')
      .eq('tenant_id', tenantId);

    for (const a of (aliases || []) as Record<string, unknown>[]) {
      const aliasKey = normalizeProductName(a.alias);
      const productName = productById.get(String(a.product_id || ''));
      if (aliasKey && productName) map.set(aliasKey, productName);
    }

    this.cache.set(tenantId, { at: Date.now(), map });
    return map;
  }

  invalidateCache(tenantId: string) {
    this.cache.delete(tenantId);
  }
}
