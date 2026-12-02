import { Logger } from '@nestjs/common';
import { appendFile } from 'fs';
import { resolve } from 'path';
import { SupabaseClient } from '@supabase/supabase-js';
import { egressContext } from './egress-context';

interface QueryMeta {
  operation: string;
}

export class SupabaseEgressInstrumentation {
  private readonly logger = new Logger(SupabaseEgressInstrumentation.name);
  private readonly enabled = process.env.SUPABASE_EGRESS_METRICS !== 'false';
  private readonly logFile = resolve(
    process.cwd(),
    process.env.SUPABASE_EGRESS_LOG || 'supabase-egress.log',
  );

  wrap(client: SupabaseClient): SupabaseClient {
    if (!this.enabled) return client;
    return new Proxy(client, {
      get: (target, prop, receiver) => {
        if (prop === 'from') {
          return (table: string) => this.wrapQuery(table, target.from(table), { operation: 'select' });
        }
        if (prop === 'rpc') {
          return (fn: string, args?: unknown) =>
            this.wrapQuery(`rpc:${fn}`, (target as any).rpc(fn, args), { operation: 'rpc' });
        }
        if (prop === 'storage') {
          return this.wrapStorage((target as any).storage);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  private wrapStorage(storage: any): any {
    if (!storage) return storage;
    return new Proxy(storage, {
      get: (target, prop) => {
        if (prop === 'from') {
          return (bucket: string) => this.wrapStorageBucket(bucket, target.from(bucket));
        }
        return Reflect.get(target, prop);
      },
    });
  }

  private wrapStorageBucket(bucket: string, builder: any): any {
    return new Proxy(builder, {
      get: (target, prop) => {
        const value = Reflect.get(target, prop);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const next = value.apply(target, args);
          if (next && typeof next === 'object' && typeof next.then === 'function') {
            return this.wrapQuery(`storage:${bucket}`, next, { operation: String(prop) });
          }
          return next;
        };
      },
    });
  }

  private wrapQuery(table: string, builder: any, meta: QueryMeta): any {
    let recorded = false;
    return new Proxy(builder, {
      get: (target, prop) => {
        if (prop === 'then') {
          return (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) => {
            const started = Date.now();
            return Promise.resolve(target).then(
              (result) => {
                if (!recorded) {
                  recorded = true;
                  this.record(table, meta.operation, result, Date.now() - started);
                }
                return onFulfilled ? onFulfilled(result) : result;
              },
              (error) => {
                if (!recorded) {
                  recorded = true;
                  this.record(table, meta.operation, null, Date.now() - started, error);
                }
                if (onRejected) return onRejected(error);
                throw error;
              },
            );
          };
        }

        const value = Reflect.get(target, prop);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const name = String(prop);
          if (['select', 'insert', 'update', 'upsert', 'delete'].includes(name)) {
            meta.operation = name;
          }
          const next = value.apply(target, args);
          if (next && typeof next === 'object' && typeof next.then === 'function') {
            return this.wrapQuery(table, next, meta);
          }
          return next;
        };
      },
    });
  }

  private measurePayload(payload: any): { rows: number; bytes: number } {
    if (payload == null) return { rows: 0, bytes: 0 };
    if (typeof Blob !== 'undefined' && payload instanceof Blob) {
      return { rows: 1, bytes: payload.size };
    }
    if (typeof ArrayBuffer !== 'undefined' && payload instanceof ArrayBuffer) {
      return { rows: 1, bytes: payload.byteLength };
    }
    if (ArrayBuffer.isView(payload)) {
      return { rows: 1, bytes: payload.byteLength };
    }
    const rows = Array.isArray(payload) ? payload.length : 1;
    let bytes = 0;
    try {
      bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    } catch {
      bytes = 0;
    }
    return { rows, bytes };
  }

  private record(
    table: string,
    operation: string,
    result: any,
    durationMs: number,
    error?: unknown,
  ): void {
    try {
      const data = result?.data;
      const payload = data === undefined ? null : data;
      const measured = this.measurePayload(payload);
      const context = egressContext.getStore();
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        endpoint: context?.endpoint || 'background',
        method: context?.method || '',
        scope: context?.scope || 'background',
        job: context?.job || '',
        tenant: context?.tenantId || '',
        requestId: context?.requestId || '',
        table,
        operation,
        rows: measured.rows,
        bytes: measured.bytes,
        ms: durationMs,
        ok: !error && !result?.error,
        error: error instanceof Error ? error.message : result?.error?.message || undefined,
      });
      appendFile(this.logFile, `${line}\n`, (err) => {
        if (err) this.logger.warn(`Egress metric yazilamadi: ${err.message}`);
      });
    } catch (err) {
      this.logger.warn(`Egress metric olusturulamadi: ${(err as Error).message}`);
    }
  }
}
