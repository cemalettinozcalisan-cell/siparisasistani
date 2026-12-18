import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AiOrderInput } from '@siparis/types';
import { validateTrLocation } from '../../../geo/tr-geo';

const OrderSchema = z.object({
  customer: z.object({
    name: z.string()
      .min(2, 'Müşteri adı en az 2 karakter olmalı')
      .refine(
        (name) => name
          .trim()
          .split(/\s+/)
          .filter((part) => part && !/^(bey|han[ıi]m|efendim)$/i.test(part))
          .length >= 2,
        'Müşteri adı ve soyadı birlikte gerekli',
      ),
    phone: z.string().min(10, 'Geçersiz telefon numarası'),
    address: z.string().nullish(),
    city: z.string().nullish(),
    district: z.string().nullish(),
    company_name: z.string().nullish(),
    tax_office: z.string().nullish(),
    identity_number: z.string().nullish()
      .refine(v => !v || /^\d{10,11}$/.test(v), 'TCKN 11 haneli, VKN 10 haneli olmalıdır'),
  }).refine(
    (c) => !c.address || !!(c.district && c.district.trim().length >= 2),
    { message: 'Adres için İLÇE zorunlu; müşteriden ilçe bilgisini isteyin', path: ['district'] },
  ).superRefine((c, ctx) => {
    if (!c.address || !c.district?.trim()) return;
    const geo = validateTrLocation(c.city, c.district);
    if (!geo.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['district'],
        message: geo.error || 'Geçersiz il/ilçe',
      });
    }
  }),
  products: z
    .array(
      z.object({
        product_name: z.string().min(1, 'Ürün adı gerekli'),
        quantity: z.number().positive('Miktar pozitif olmalı'),
        unit: z.string().min(1, 'Birim gerekli'),
      }),
    )
    .min(1, 'En az bir ürün gerekli'),
  payment: z.enum(['iban', 'website', 'paytr', 'iyzico', 'cash_on_delivery', 'kapida_kart']),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Sipariş onaylanmamış' }),
  }),
  confidence: z.number().min(0).max(100),
  channel: z.enum(['phone', 'whatsapp', 'sms', 'instagram', 'web']),
});

export type ValidationResult =
  | { valid: true; data: AiOrderInput }
  | { valid: false; errors: string[] };

@Injectable()
export class OrderValidatorService {
  validate(input: unknown): ValidationResult {
    const result = OrderSchema.safeParse(input);

    if (result.success) {
      return { valid: true, data: result.data as AiOrderInput };
    }

    return {
      valid: false,
      errors: result.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`),
    };
  }

  validatePartial(input: Record<string, unknown>): string[] {
    const partial = OrderSchema.partial();
    const result = partial.safeParse(input);

    if (result.success) return [];

    return result.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`);
  }
}
