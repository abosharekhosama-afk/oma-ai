import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  capabilitiesForBrandRole,
  DomainError,
  hasCapability,
  matchRequirements,
  resolveEffectiveCapabilities,
  SYSTEM_PROFILES,
} from '@oma/domain';

export { matchRequirements, resolveEffectiveCapabilities };
import { getPrisma, tenantWhere, withoutBrandScope } from '@oma/db';
import { REQUIRE_CAPABILITIES_KEY } from '../decorators/require-capabilities.decorator';
import {
  membershipIsWorkspaceAdmin,
  resolveBrandAccess,
  type BrandAccess,
} from '../../brand/brand-access';
import type { Request } from 'express';
import { createIdentityCache } from '../auth/identity-cache';

function loadMembershipGrants(tenantId: string, userId: string) {
  return getPrisma().membership.findMany({
    where: tenantWhere(tenantId, { userId, status: 'ACTIVE' }),
    include: { grants: { where: { revokedAt: null } } },
    orderBy: { createdAt: 'asc' },
  });
}

const membershipGrantsCache =
  createIdentityCache<Awaited<ReturnType<typeof loadMembershipGrants>>>();

@Injectable()
export class CapabilitiesGuard implements CanActivate {
  // Explicit token: type-only injection silently yields undefined when the
  // runtime does not emit decorator metadata (tsx/esbuild), which made
  // @RequireCapabilities-only routes fall through to the route table and
  // 403 by default — even for the workspace owner.
  constructor(@Optional() @Inject(Reflector) private readonly reflector?: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const declared = this.reflector?.getAllAndOverride<string[] | undefined>(
      REQUIRE_CAPABILITIES_KEY,
      [context.getHandler(), context.getClass()],
    );
    const required = declared ?? matchRequirements(req.method, req.path);
    // Deny by default: a route behind this guard with no mapping is a configuration bug,
    // never an open door. Use @RequireCapabilities() (empty) for "any active member".
    if (!required) {
      throw new DomainError(
        'PERMISSION_DENIED',
        'Route has no capability mapping',
        403,
        'errors.permission_denied',
      );
    }
    if (!req.oma?.userId)
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    if (!req.oma.tenantId)
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );

    // A user may hold more than one ACTIVE membership row in a tenant, so the
    // effective capability set is the union across those rows.
    const tenantId = req.oma.tenantId;
    const userId = req.oma.userId;
    // Cached for a few seconds per tenant+user (see identity-cache).
    const memberships = await membershipGrantsCache.getOrLoad(`${tenantId}:${userId}`, () =>
      loadMembershipGrants(tenantId, userId),
    );
    const primary = memberships[0];
    if (!primary)
      throw new DomainError(
        'PERMISSION_DENIED',
        'No active membership',
        403,
        'errors.permission_denied',
      );
    let caps = resolveEffectiveCapabilities(memberships);
    const workspaceAdmin = hasCapability(caps, 'tenant.manage');
    // Per-brand access: when the request targets one brand, non-admins must be a member of it
    // and their brand role narrows their workspace capabilities.
    const access = req.brandAccess ?? (await resolveBrandAccess(req.oma.tenantId, req.oma.userId));
    if (!access.all && !workspaceAdmin) {
      const brandId = await targetBrandId(req, req.oma.tenantId);
      if (brandId) {
        const role = access.roles.get(brandId);
        // 404, not 403: do not reveal that a brand the user cannot see exists.
        if (!role) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
        caps = capabilitiesForBrandRole(caps, role);
      }
    }
    if (
      !caps.includes('billing.manage') &&
      memberships.some((m) => {
        const role = (m.displayRole ?? '').toLowerCase();
        if (role === 'owner') return true;
        return m.grants.some(
          (g) =>
            g.sourceProfileCode === 'COMPANY_OWNER' || g.sourceProfileCode === 'PLATFORM_OWNER',
        );
      })
    ) {
      caps.push('billing.manage');
    }
    req.oma.capabilities = caps;
    req.oma.membershipId = primary.id;
    req.oma.membershipKind = (primary as { membershipKind?: string }).membershipKind ?? 'team';
    const anyOf =
      required.includes('billing.manage') && required.includes('platform.support.access');
    if (required.length > 0 && !hasCapability(caps, required, anyOf ? 'any' : 'all')) {
      throw new DomainError(
        'PERMISSION_DENIED',
        'Missing capability',
        403,
        'errors.permission_denied',
      );
    }
    return true;
  }
}

const ENTITY_ROUTES: Array<[RegExp, (id: string, tenantId: string) => Promise<string | null>]> = [
  [
    /^\/api\/v1\/content\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().contentItem.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/campaigns\/([^/]+)/,
    async (id, tenantId) =>
      (await getPrisma().campaign.findFirst({ where: { id, tenantId }, select: { brandId: true } }))
        ?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/tasks\/([^/]+)/,
    async (id, tenantId) =>
      (await getPrisma().workTask.findFirst({ where: { id, tenantId }, select: { brandId: true } }))
        ?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/requests\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().workRequest.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/deliverables\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().workDeliverable.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/media\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().mediaAsset.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
  [
    /^\/api\/v1\/social-pages\/([^/]+)/,
    async (id, tenantId) =>
      (
        await getPrisma().socialPage.findFirst({
          where: { id, tenantId },
          select: { brandId: true },
        })
      )?.brandId ?? null,
  ],
];

/** The single brand a request targets (path, entity, query or body), if any. */
export async function targetBrandId(req: Request, tenantId: string): Promise<string | null> {
  const m = /^\/api\/v1\/brands\/([^/]+)/.exec(req.path);
  if (m) return decodeURIComponent(m[1]!);
  for (const [re, lookup] of ENTITY_ROUTES) {
    const e = re.exec(req.path);
    // Unscoped lookup so a brand the user cannot see resolves (and then 404s) instead of
    // falling through to "no brand".
    if (e) return withoutBrandScope(() => lookup(decodeURIComponent(e[1]!), tenantId));
  }
  const q = req.query?.brandId ?? req.query?.brand_id;
  if (typeof q === 'string' && q.trim()) return q.trim();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const b = body.brandId ?? body.brand_id;
  return typeof b === 'string' && b.trim() ? b.trim() : null;
}

export type { BrandAccess };
