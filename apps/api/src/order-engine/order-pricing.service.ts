import { Injectable } from '@nestjs/common';
import { ProductLookupService } from '../common/product-lookup.service';
import { SupabaseService } from '../common/supabase.client';
import { normalizeProductUnit, parseSaleTypes } from '../common/product-name';

export interface OrderPricingProduct {
  product_name: string;
  quantity: number;
  unit?: string;
}

export interface OrderPricingLine {
  product_name: string;
  quantity: number;
  unit: string;
  unit_price: number;
  total: number;
  weight_kg: number;
  pricing: 'exact' | 'estimated' | 'pending';
}

export interface OrderPricingQuote {
  items: OrderPricingLine[];
  subtotal: number;
  total_weight_kg: number;
  total_quantity: number;
  shipping: number;
  total: number;
  free_shipping: boolean;
}

/**
 * Sipariş fiyatı ve kargo için tek doğruluk kaynağı.
 * AI'nın kendi kargo/toplam hesabı yerine bu servis kullanılır.
 */
@Injectable()
export class OrderPricingService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly productLookup: ProductLookupService,
  ) {}

  async quote(tenantId: string, products: OrderPricingProduct[]): Promise<OrderPricingQuote> {
    const items: OrderPricingLine[] = [];
    let subtotal = 0;
    let totalWeightKg = 0;
    let totalQuantity = 0;

    for (const p of products || []) {
      const product = await this.productLookup.findByName(tenantId, p.product_name);
      const line = this.calculateLinePrice(product, p);
      subtotal += line.total;
      totalWeightKg += line.weight_kg;
      totalQuantity += this.countableQuantity(p);

      items.push({
        product_name: String(product?.product_name || p.product_name),
        quantity: Number(p.quantity) || 0,
        unit: normalizeProductUnit(p.unit),
        unit_price: line.unit_price,
        total: line.total,
        weight_kg: line.weight_kg,
        pricing: line.pricing,
      });
    }

    subtotal = this.round(subtotal);
    totalWeightKg = this.round(totalWeightKg);

    const settings = await this.getShippingSettings(tenantId);
    const freeShipping = this.isFreeShipping(settings, subtotal, totalWeightKg, totalQuantity);
    const shipping = freeShipping ? 0 : Number(settings.cargo_default_price || 0) || 0;

    return {
      items,
      subtotal,
      total_weight_kg: totalWeightKg,
      total_quantity: totalQuantity,
      shipping: this.round(shipping),
      total: this.round(subtotal + shipping),
      free_shipping: freeShipping,
    };
  }

  private calculateLinePrice(
    product: Record<string, unknown> | null,
    p: OrderPricingProduct,
  ): { unit_price: number; total: number; weight_kg: number; pricing: 'exact' | 'estimated' | 'pending' } {
    if (!product) {
      return { unit_price: 0, total: 0, weight_kg: 0, pricing: 'pending' };
    }
    const unit = normalizeProductUnit(p.unit);
    const saleTypes = parseSaleTypes(product?.sale_types);
    if (saleTypes.length && !saleTypes.includes(unit)) {
      return { unit_price: 0, total: 0, weight_kg: 0, pricing: 'pending' };
    }
    const price = this.resolveUnitPrice(
      product as
        | {
            price?: number | string | null;
            wholesale_price?: number | string | null;
            wholesale_min_qty?: number | string | null;
          }
        | null,
      Number(p.quantity) || 0,
    );
    const quantity = Number(p.quantity) || 0;

    if (unit === 'PAKET') {
      const avg = Number(product?.avg_weight_gr) || 0;
      if (!avg || !price) {
        return { unit_price: 0, total: 0, weight_kg: 0, pricing: 'pending' };
      }
      return {
        unit_price: price,
        total: this.round(price * quantity),
        weight_kg: this.roundWeight((avg / 1000) * quantity),
        pricing: 'exact',
      };
    }

    if (unit !== 'SAP') {
      return {
        unit_price: price,
        total: this.round(price * quantity),
        weight_kg: this.weightFromUnit(product, unit, quantity),
        pricing: 'exact',
      };
    }

    const avg = Number(product?.avg_weight_gr) || 0;
    const min = Number(product?.min_weight_gr) || 0;
    const max = Number(product?.max_weight_gr) || 0;
    const grams = avg > 0 ? avg : min > 0 && max > 0 ? (min + max) / 2 : min || max;
    if (!grams || !price) {
      return { unit_price: 0, total: 0, weight_kg: 0, pricing: 'pending' };
    }

    const unitPrice = Math.round(price * (grams / 1000) * 100) / 100;
    return {
      unit_price: unitPrice,
      total: this.round(unitPrice * quantity),
      weight_kg: this.roundWeight((grams / 1000) * quantity),
      pricing: 'estimated',
    };
  }

  private resolveUnitPrice(
    product: {
      price?: number | string | null;
      wholesale_price?: number | string | null;
      wholesale_min_qty?: number | string | null;
    } | null,
    qty: number,
  ): number {
    if (!product) return 0;
    const base = Number(product.price) || 0;
    const wholesale = Number(product.wholesale_price) || 0;
    const minQty = Number(product.wholesale_min_qty) || 0;
    if (wholesale > 0 && minQty > 0 && qty >= minQty) return wholesale;
    return base;
  }

  private weightFromUnit(product: Record<string, unknown> | null, unit: string, quantity: number): number {
    if (unit === 'KG' || unit === 'KILO' || unit === 'KILOGRAM') return this.roundWeight(quantity);
    if (unit === 'GR' || unit === 'GRAM') return this.roundWeight(quantity / 1000);
    if (unit === 'PAKET' || unit === 'ADET' || unit === 'TANE') {
      const avg = Number(product?.avg_weight_gr) || 0;
      return avg > 0 ? this.roundWeight((avg / 1000) * quantity) : 0;
    }
    if (unit === 'SAP') {
      const avg = Number(product?.avg_weight_gr) || 0;
      const min = Number(product?.min_weight_gr) || 0;
      const max = Number(product?.max_weight_gr) || 0;
      const grams = avg > 0 ? avg : min > 0 && max > 0 ? (min + max) / 2 : min || max;
      return grams > 0 ? this.roundWeight((grams / 1000) * quantity) : 0;
    }
    return 0;
  }

  private countableQuantity(p: OrderPricingProduct): number {
    return /^(ADET|TANE|PAKET|KOLI|TEPSI|PALET)$/i.test(String(p.unit || ''))
      ? Number(p.quantity) || 0
      : 0;
  }

  private roundWeight(value: number): number {
    return Math.round((Number(value) || 0) * 1000) / 1000;
  }

  private isFreeShipping(
    settings: Record<string, unknown>,
    subtotal: number,
    totalWeightKg: number,
    totalQuantity: number,
  ): boolean {
    if (!settings.cargo_free_enabled) return false;
    const type = String(settings.cargo_free_type || 'amount');
    if (type === 'weight') {
      return Number(settings.cargo_free_weight || 0) > 0 && totalWeightKg >= Number(settings.cargo_free_weight);
    }
    if (type === 'quantity') {
      return Number(settings.cargo_free_quantity || 0) > 0 && totalQuantity >= Number(settings.cargo_free_quantity);
    }
    const threshold = Number(settings.cargo_free_threshold || settings.free_shipping_min || 0);
    return threshold > 0 && subtotal >= threshold;
  }

  private async getShippingSettings(tenantId: string): Promise<Record<string, unknown>> {
    const { data } = await this.supabase.db
      .from('tenant_settings')
      .select(
        'cargo_default_price, cargo_free_enabled, cargo_free_type, cargo_free_weight, cargo_free_quantity, cargo_free_threshold, free_shipping_min',
      )
      .eq('tenant_id', tenantId)
      .maybeSingle();
    return (data || {}) as Record<string, unknown>;
  }

  private round(value: number): number {
    return Math.round((Number(value) || 0) * 100) / 100;
  }
}
