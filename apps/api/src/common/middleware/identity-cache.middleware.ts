import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { identityCacheGuardForRequest } from '../auth/identity-cache';

/** Any mutating request may change sessions, memberships or grants: drop cached identity. */
@Injectable()
export class IdentityCacheMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    identityCacheGuardForRequest(req.method, (cb) => res.on('finish', cb));
    next();
  }
}
