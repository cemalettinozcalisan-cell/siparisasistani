import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../../common/supabase.client';
import {
  CargoCheckResult,
  CargoCredentials,
  CargoFirmBase,
  CargoShipmentRequest,
  CargoStatus,
} from '../cargo-provider.interface';

const MOCK_STATUSES: CargoStatus[] = [
  'pending',
  'in_transit',
  'at_branch',
  'out_for_delivery',
  'delivered',
];

const MOCK_DESCRIPTIONS: Record<CargoStatus, string> = {
  pending: 'Gönderi hazırlanıyor',
  in_transit: 'Kargoda',
  at_branch: 'Şubede',
  out_for_delivery: 'Dağıtımda',
  delivered: 'Teslim edildi',
  failed: 'Teslim edilemedi',
  unknown: 'Bilinmiyor',
};

@Injectable()
export class MockCargoProvider extends CargoFirmBase {
  readonly company = 'mock';
  readonly label = 'Test Kargo (Sandbox)';
  private readonly steps = new Map<string, number>();

  constructor(supabase: SupabaseService) {
    super(supabase);
  }

  override async getCredentials(_tenantId: string): Promise<CargoCredentials | null> {
    return { apiKey: 'mock', apiSecret: '', extra: {} };
  }

  override async isConfigured(_tenantId: string): Promise<boolean> {
    return true;
  }

  async createShipment(tenantId: string, req: CargoShipmentRequest): Promise<{ trackingNumber: string; raw?: unknown }> {
    const cleanOrder = String(req.orderNumber || req.orderId || Date.now())
      .replace(/[^A-Za-z0-9-]/g, '')
      .slice(-18) || 'TEST';
    const trackingNumber = `MOCK-${cleanOrder}-${String(Date.now()).slice(-5)}`;
    this.steps.set(trackingNumber, 0);
    return {
      trackingNumber,
      raw: {
        mock: true,
        tenantId,
        orderNumber: req.orderNumber,
        codAmount: req.codAmount,
        status: MOCK_STATUSES[0],
      },
    };
  }

  async checkStatus(_tenantId: string, trackingNumber: string): Promise<CargoCheckResult> {
    const current = this.steps.get(trackingNumber) ?? 0;
    const index = Math.min(Math.max(current, 0), MOCK_STATUSES.length - 1);
    const status = MOCK_STATUSES[index];
    this.steps.set(trackingNumber, Math.min(index + 1, MOCK_STATUSES.length - 1));
    return {
      status,
      description: MOCK_DESCRIPTIONS[status],
      raw: { mock: true, trackingNumber, step: index },
    };
  }
}
