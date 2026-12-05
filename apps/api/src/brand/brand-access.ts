import { createIdentityCache } from '../common/auth/identity-cache';
import { currentBrandScope, getPrisma, withoutBrandScope } from '@oma/db';
import type { BrandMemberRole } from '@oma/domain';

/** `all` = every brand in the tenant (not limited by BrandMember rows). */
export type BrandAccess = { all: true } | { all: false; roles: Map<string, BrandMemberRole> };

type GrantRow = { capabilityCode: string; sourceProfileCode: string | null };
type MembershipRow = {
  displayRole: string | null;
  grants: GrantRow[];
};

/** Workspace-wide brand visibility (not narrowed by per-brand member roles). */
export function membershipIsWorkspaceAdmin(m: MembershipRow): boolean {
  const role = (m.displayRole ?? '').toLowerCase();
  if (role === 'owner' || role === 'administrator' || role === 'admin') return true;
  return m.grants.some(
    (g) =>
      g.capabilityCode === 'tenant.manage' ||
      g.sourceProfileCode === 'COMPANY_OWNER' ||
      g.sourceProfileCode === 'PLATFORM_OWNER' ||
      g.sourceProfileCode === 'ADMIN',
  );
}

/**
 * Resolve which brands a user may see in the active tenant.
 *
 * - `tenant.manage` → all brands
 * - Explicit BrandMember rows → only those brands
 * - No BrandMember rows → no brand visibility until assigned (capability gates still apply)
 */
const brandAccessCache = createIdentityCache<BrandAccess>();

/** Brand access for a user in a tenant (cached for a few seconds; see identity-cache). */
export async function resolveBrandAccess(tenantId: string, userId: string): Promise<BrandAccess> {
  return brandAccessCache.getOrLoad(`${tenantId}:${userId}`, () =>
    loadBrandAccess(tenantId, userId),
  );
}

async function loadBrandAccess(tenantId: string, userId: string): Promise<BrandAccess> {
  return withoutBrandScope(async () => {
    const prisma = getPrisma();
    const admin = await prisma.capabilityGrant.findFirst({
      where: {
        tenantId,
        capabilityCode: 'tenant.manage',
        revokedAt: null,
        membership: { userId, status: 'ACTIVE' },
      },
      select: { id: true },
    });
    if (admin) return { all: true } as const;
    const memberships = await prisma.membership.findMany({
      where: { tenantId, userId, status: 'ACTIVE' },
      select: {
        displayRole: true,
        grants: {
          where: { revokedAt: null },
          select: { capabilityCode: true, sourceProfileCode: true },
        },
      },
    });
    if (memberships.some(membershipIsWorkspaceAdmin)) return { all: true } as const;
    const rows = await prisma.brandMember.findMany({
      where: { tenantId, userId },
      select: { brandId: true, role: true },
    });
    if (rows.length === 0) {
      return { all: false, roles: new Map() } as const;
    }
    return { all: false, roles: new Map(rows.map((r) => [r.brandId, r.role])) } as const;
  });
}

/** Apply the access to the current request's brand scope (see @oma/db brand-scope). */
export function applyBrandScope(access: BrandAccess) {
  const scope = currentBrandScope();
  if (!scope) return;
  scope.allowed = access.all ? null : [...access.roles.keys()];
}
