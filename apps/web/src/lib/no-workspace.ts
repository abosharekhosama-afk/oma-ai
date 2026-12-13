/**
 * Helpers for an account that has no workspace (tenant) yet.
 *
 * Such a user is signed in but every tenant-scoped endpoint answers 409/403 TENANT_REQUIRED.
 * The web app must treat that as an empty state, not an error: skip the requests, keep the
 * shell mounted and offer "create a workspace" instead.
 */

type MeLike =
  | {
      active_tenant_id?: string | null;
      memberships?: Array<{ tenant_id?: string }> | null;
    }
  | null
  | undefined;

/** True once /auth/me has loaded and the account owns / belongs to no workspace. */
export function hasNoWorkspace(me: MeLike): boolean {
  if (!me) return false;
  return !me.active_tenant_id && (me.memberships?.length ?? 0) === 0;
}

/**
 * GET endpoints that always answer TENANT_REQUIRED without an active tenant. When the session
 * has no active tenant the client answers these locally instead of sending them.
 */
const TENANT_SCOPED_GET_PREFIXES = [
  '/api/v1/notifications',
  '/api/v1/home/',
  '/api/v1/brands',
  '/api/v1/billing/',
  '/api/v1/workspace/',
  '/api/v1/tenants/current',
];

export function isTenantScopedGet(path: string): boolean {
  const [base = ''] = path.split('?');
  return TENANT_SCOPED_GET_PREFIXES.some((prefix) => base === prefix || base.startsWith(prefix));
}

/** True for the API error every tenant-scoped endpoint returns when no workspace is active. */
export function isTenantRequiredError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; status?: number; data?: { error?: { code?: string } } };
  return e.code === 'TENANT_REQUIRED' || e.data?.error?.code === 'TENANT_REQUIRED';
}

/** Pages a signed-in user without a workspace may still open (profile and help). */
const TENANT_FREE_PREFIXES = ['/app/account', '/app/help'];

export function isTenantFreePath(pathname: string): boolean {
  return TENANT_FREE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Where the route gate sends a user without a workspace who opened `pathname`. */
export function noWorkspaceRedirectTarget(pathname: string): string {
  if (pathname === '/app/workspaces/new' || pathname.startsWith('/app/workspaces/new/')) {
    return '/app/select-company?create=1';
  }
  return '/app/select-company';
}

/** `POST /api/v1/tenants` answers `{ tenant: { id } }`; older shapes used `data.id` or `id`. */
export function createdTenantId(res: unknown): string | null {
  if (!res || typeof res !== 'object') return null;
  const r = res as {
    tenant?: { id?: string };
    data?: { id?: string; tenant?: { id?: string } };
    id?: string;
  };
  return r.tenant?.id ?? r.data?.tenant?.id ?? r.data?.id ?? r.id ?? null;
}
