/**
 * Multiple workspaces per account (OMA-029).
 *
 * The data model always allowed it (Membership is many-to-many, Session
 * carries activeTenantId, switching is membership-validated server-side);
 * the blocker was a product policy that rejected creating a second
 * workspace. Agencies managing several clients need separate tenants, so
 * creation is now allowed up to a sanity cap on *owned* workspaces.
 * Being invited into other people's workspaces never counts against it.
 */
export const MAX_OWNED_WORKSPACES = 10;

export function canCreateWorkspace(input: {
  ownedWorkspaceCount: number;
  hasPlatformTenantCreate?: boolean;
  maxOwned?: number;
}): boolean {
  if (input.hasPlatformTenantCreate) return true;
  const max = input.maxOwned ?? MAX_OWNED_WORKSPACES;
  return input.ownedWorkspaceCount < max;
}
