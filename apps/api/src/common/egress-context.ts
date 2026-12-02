import { AsyncLocalStorage } from 'async_hooks';

export interface EgressContext {
  endpoint: string;
  method?: string;
  tenantId?: string;
  job?: string;
  requestId?: string;
  scope?: 'foreground' | 'background';
}

export const egressContext = new AsyncLocalStorage<EgressContext>();

export function runEgressJob<T>(job: string, fn: () => T): T {
  return egressContext.run({ endpoint: `background:${job}`, job, scope: 'background' }, fn);
}
