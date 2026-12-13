import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { DomainError, hashSessionToken, type SystemRole } from '@oma/domain';
import { createIdentityCache } from '../auth/identity-cache';
import { getPrisma } from '@oma/db';
import type { Request, Response } from 'express';
import { ensureCsrfCookie, setSessionCookie } from '../../identity/session-cookie';
import { applyBrandScope, resolveBrandAccess } from '../../brand/brand-access';
import { isEmailVerificationEnforced } from '../../identity/email-verification.service';

type CachedSession = {
  id: string;
  userId: string;
  activeTenantId: string | null;
  revokedAt: Date | null;
  expiresAt: Date;
  lastSeenAt: Date;
  user: { status: string; systemRole: SystemRole; emailVerifiedAt: Date | null };
};

/** Unverified users may only reach the auth routes (me, csrf, logout, verify-email, ...). */
function isAuthRoute(req: Request): boolean {
  const url = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
  return url.startsWith('/api/v1/auth/');
}

const sessionCache = createIdentityCache<CachedSession>();

@Injectable()
export class AuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const cookieName = process.env.SESSION_COOKIE_NAME ?? 'oma_session';
    const token = req.cookies?.[cookieName];
    if (!token)
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    const prisma = getPrisma();
    const tokenHash = hashSessionToken(token);
    // Session + user + active-tenant membership are cached for a few seconds per token
    // (cleared by any mutating request), so a page that fires 10 requests at once does not
    // repeat the same 2–3 lookups 10 times.
    let session = sessionCache.get(tokenHash);
    if (!session) {
      const row = await prisma.session.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          userId: true,
          activeTenantId: true,
          revokedAt: true,
          expiresAt: true,
          lastSeenAt: true,
          user: { select: { status: true, systemRole: true, emailVerifiedAt: true } },
        },
      });
      if (row && row.activeTenantId) {
        const membership = await prisma.membership.findFirst({
          where: { tenantId: row.activeTenantId, userId: row.userId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!membership) {
          await prisma.session.updateMany({
            where: { userId: row.userId, activeTenantId: row.activeTenantId, revokedAt: null },
            data: { activeTenantId: null },
          });
          row.activeTenantId = null;
        }
      }
      session = row ?? undefined;
      if (session && !session.revokedAt && session.user.status === 'ACTIVE') {
        sessionCache.set(tokenHash, session);
      }
    }
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt < new Date() ||
      session.user.status !== 'ACTIVE'
    ) {
      sessionCache.delete(tokenHash);
      throw new DomainError('UNAUTHENTICATED', 'Session invalid', 401, 'errors.unauthenticated');
    }
    // Email verification gate: new accounts must enter the emailed code before using the app.
    // Off when EMAIL_VERIFICATION_REQUIRED=false or no mail provider is configured. Platform
    // operators (non-USER roles) are never blocked.
    if (
      !session.user.emailVerifiedAt &&
      session.user.systemRole === 'USER' &&
      !isAuthRoute(req) &&
      isEmailVerificationEnforced()
    ) {
      throw new DomainError(
        'EMAIL_NOT_VERIFIED',
        'Verify your email address to continue',
        403,
        'errors.email_not_verified',
      );
    }
    const activeTenantId = session.activeTenantId;
    // Throttle the lastSeenAt write: at most once per minute per session (was every request).
    if (Date.now() - session.lastSeenAt.getTime() > 60_000) {
      const lastSeenAt = new Date();
      await prisma.session.update({ where: { id: session.id }, data: { lastSeenAt } });
      session.lastSeenAt = lastSeenAt;
    }
    const res = context.switchToHttp().getResponse<Response>();
    // Sliding session: once less than half the TTL is left, extend it and refresh the cookie so
    // active users are never logged out mid-work.
    const ttlMs = Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000;
    let expiresAt = session.expiresAt;
    if (res && typeof res.cookie === 'function' && expiresAt.getTime() - Date.now() < ttlMs / 2) {
      expiresAt = new Date(Date.now() + ttlMs);
      await prisma.session.update({ where: { id: session.id }, data: { expiresAt } });
      session.expiresAt = expiresAt;
      setSessionCookie(res, token);
    }
    // Repair a missing CSRF cookie (older browsers kept the session cookie but dropped this one).
    if (res && typeof res.cookie === 'function') ensureCsrfCookie(req, res);
    (req as Request & { sessionExpiresAt?: Date }).sessionExpiresAt = expiresAt;
    req.oma = {
      ...(req.oma ?? { correlationId: '', requestId: '', capabilities: [] }),
      userId: session.userId,
      tenantId: activeTenantId ?? undefined,
      systemRole: session.user.systemRole,
      capabilities: [],
    };
    (req as Request & { sessionId?: string }).sessionId = session.id;
    if (activeTenantId) {
      // Per-brand access: non-admins only ever see the brands they are members of.
      const access = await resolveBrandAccess(activeTenantId, session.userId);
      req.brandAccess = access;
      applyBrandScope(access);
    }
    return true;
  }
}
