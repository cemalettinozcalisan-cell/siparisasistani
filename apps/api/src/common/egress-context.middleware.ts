import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { egressContext } from './egress-context';

@Injectable()
export class EgressContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction) {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    const requestId = String(req.headers['x-request-id'] || '');
    egressContext.run(
      { endpoint: path || 'unknown', method: req.method, requestId, scope: 'foreground' },
      () => next(),
    );
  }
}
