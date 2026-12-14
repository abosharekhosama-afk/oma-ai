import { resolveLocale, t as translate } from '@oma/i18n';
import { isTenantScopedGet } from './no-workspace';

function getClientLocale() {
  if (typeof document === 'undefined') return resolveLocale(null);
  const raw = document.cookie
    .split('; ')
    .find((c) => c.startsWith('oma_locale='))
    ?.split('=')[1];
  return resolveLocale(raw ? decodeURIComponent(raw) : document.documentElement.lang || null);
}
let sessionInvalidNotified = false;

/**
 * True while the signed-in session has no active workspace (learned from /auth/me). Tenant-scoped
 * GETs are then answered locally with TENANT_REQUIRED instead of hitting the API for a 409 on
 * every page load. Any workspace/session write resets it.
 */
let noActiveTenant = false;

export function setNoActiveTenant(value: boolean) {
  noActiveTenant = value;
}

export function hasNoActiveTenant() {
  return noActiveTenant;
}

function tenantRequiredError(): Error & { status: number; code: string } {
  return Object.assign(new Error(friendlyApiMessage({ code: 'TENANT_REQUIRED' }, 409)), {
    status: 409,
    code: 'TENANT_REQUIRED',
    data: { error: { code: 'TENANT_REQUIRED', message_key: 'errors.tenant_required' } },
  });
}

export function resetSessionInvalidFlag() {
  sessionInvalidNotified = false;
}

type CacheEntry = { at: number; data: unknown; stale?: boolean };
type SharedGet = {
  promise: Promise<unknown>;
  controller: AbortController;
  subscribers: number;
};
const getCache = new Map<string, CacheEntry>();
const inflight = new Map<string, SharedGet>();
const DEFAULT_TTL_MS = 12_000;
/** Bumped by every invalidation so a GET that was already in flight cannot re-cache stale data. */
let cacheGeneration = 0;

/*
 * Stale-while-revalidate for stable, per-session data (current user, workspace, brand list,
 * plan, settings). Once older than the 12s TTL these are still returned instantly (up to
 * MAX_STALE_MS) while one background request refreshes them; subscribers (useApiData) get
 * the fresh value. They are also kept in sessionStorage so a full reload paints the shell
 * from cache. Writes drop the affected group; logout, login and a workspace switch drop all.
 */
type StableGroup = 'session' | 'workspace' | 'brands' | 'plan';
const MAX_STALE_MS = 30 * 60_000;
const PERSIST_KEY = 'oma:swr:v1';

function stableGroup(path: string): StableGroup | null {
  const [base] = path.split('?');
  if (
    base === '/api/v1/auth/me' ||
    base === '/api/v1/me/profile' ||
    base === '/api/v1/me/preferences'
  ) {
    return 'session';
  }
  if (
    base === '/api/v1/tenants/current' ||
    base === '/api/v1/tenants/current/members' ||
    base === '/api/v1/workspace/settings'
  ) {
    return 'workspace';
  }
  if (base === '/api/v1/brands' || base === '/api/v1/home/brands') return 'brands';
  if (base === '/api/v1/billing/subscription' || base === '/api/v1/billing/plans') return 'plan';
  return null;
}

/** Which cached groups a write to `path` makes wrong. `'all'` = session/workspace changed. */
function groupsChangedBy(path: string): StableGroup[] | 'all' {
  const [base] = path.split('?');
  if (
    base.startsWith('/api/v1/auth/') ||
    base === '/api/v1/tenants/active' ||
    base === '/api/v1/tenants'
  ) {
    return 'all';
  }
  if (base.startsWith('/api/v1/me/')) return ['session'];
  if (base.startsWith('/api/v1/brands')) return ['brands'];
  if (base.startsWith('/api/v1/billing')) return ['plan', 'workspace'];
  if (
    base.startsWith('/api/v1/workspace') ||
    base.startsWith('/api/v1/tenants/') ||
    base.startsWith('/api/v1/memberships')
  ) {
    return ['workspace', 'session'];
  }
  return [];
}

const listeners = new Map<string, Set<() => void>>();

function notify(path: string) {
  for (const cb of listeners.get(path) ?? []) cb();
}

/** Subscribe to cache updates for one GET path (used by `useApiData`). */
export function subscribeApi(path: string, cb: () => void): () => void {
  let set = listeners.get(path);
  if (!set) {
    set = new Set();
    listeners.set(path, set);
  }
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size === 0) listeners.delete(path);
  };
}

/** Last cached value for a GET path, fresh or stale (undefined when nothing is cached). */
export function peekApi<T>(path: string): T | undefined {
  loadPersisted();
  const hit = getCache.get(path);
  if (!hit || Date.now() - hit.at >= MAX_STALE_MS) return undefined;
  return hit.data as T;
}

let persistedLoaded = false;
function loadPersisted() {
  if (persistedLoaded || typeof window === 'undefined') return;
  persistedLoaded = true;
  try {
    const raw = window.sessionStorage.getItem(PERSIST_KEY);
    if (!raw) return;
    const rows = JSON.parse(raw) as Array<[string, number, unknown]>;
    for (const [path, at, data] of rows) {
      if (!getCache.has(path) && stableGroup(path) && Date.now() - at < MAX_STALE_MS) {
        getCache.set(path, { at, data, stale: true });
      }
    }
  } catch {
    /* ignore */
  }
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
function schedulePersist() {
  if (typeof window === 'undefined') return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      const rows: Array<[string, number, unknown]> = [];
      for (const [path, entry] of getCache) {
        if (stableGroup(path)) rows.push([path, entry.at, entry.data]);
      }
      if (rows.length) window.sessionStorage.setItem(PERSIST_KEY, JSON.stringify(rows));
      else window.sessionStorage.removeItem(PERSIST_KEY);
    } catch {
      /* quota / private mode */
    }
  }, 250);
}

function setCached(path: string, data: unknown) {
  getCache.set(path, { at: Date.now(), data });
  if (stableGroup(path)) schedulePersist();
  notify(path);
}

function deleteCached(path: string) {
  if (!getCache.delete(path)) return;
  if (stableGroup(path)) schedulePersist();
}

/** Drop cached GETs (call after mutations that change list data). */
export function invalidateApiCache(pathPrefix?: string) {
  cacheGeneration += 1;
  loadPersisted();
  if (!pathPrefix) {
    getCache.clear();
    inflight.clear();
    schedulePersist();
    return;
  }
  for (const key of [...getCache.keys()]) {
    if (key.startsWith(pathPrefix) || key.includes(pathPrefix)) deleteCached(key);
  }
  for (const key of [...inflight.keys()]) {
    if (key.startsWith(pathPrefix) || key.includes(pathPrefix)) inflight.delete(key);
  }
}

/** Forget every cached response (logout, login, workspace switch). */
export function clearApiCache() {
  invalidateApiCache();
  try {
    if (typeof window !== 'undefined') window.sessionStorage.removeItem(PERSIST_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * After a successful write: drop every short-lived GET and the stable groups the write changes
 * (a brand write drops brands, a billing write drops plan + workspace, ...). Stable data the
 * write cannot change (session, brands after a post edit, ...) is left alone, so unrelated
 * writes never refetch the sidebar. Dropped keys that a mounted component is watching are
 * refetched right away so the UI updates without a reload.
 */
function afterMutation(path: string) {
  const changed = groupsChangedBy(path);
  if (changed === 'all') {
    noActiveTenant = false;
    clearApiCache();
    return;
  }
  cacheGeneration += 1;
  inflight.clear();
  loadPersisted();
  const watched: string[] = [];
  for (const key of [...getCache.keys()]) {
    const group = stableGroup(key);
    if (group && !changed.includes(group)) continue;
    deleteCached(key);
    if (group && listeners.has(key)) watched.push(key);
  }
  for (const key of watched) revalidate(key);
}

function revalidate(path: string) {
  const entry = startSharedGet(path, {});
  entry.subscribers = Number.POSITIVE_INFINITY;
}

function startSharedGet(path: string, init: RequestInit): SharedGet {
  const existing = inflight.get(path);
  if (existing) return existing;
  const controller = new AbortController();
  const generation = cacheGeneration;
  const entry: SharedGet = { controller, subscribers: 0, promise: Promise.resolve() };
  entry.promise = request(path, 'GET', init, controller.signal)
    .then((data) => {
      if (generation === cacheGeneration && !controller.signal.aborted) setCached(path, data);
      return data;
    })
    .finally(() => {
      if (inflight.get(path) === entry) inflight.delete(path);
    });
  // Nobody may be listening once every subscriber aborted; keep that rejection quiet.
  entry.promise.catch(() => undefined);
  inflight.set(path, entry);
  return entry;
}

/** Error thrown when a request was cancelled on purpose (superseded, route change, unmount). */
export type ApiAbortError = Error & { name: 'AbortError'; code: 'ABORTED'; aborted: true };

function abortError(): ApiAbortError {
  return Object.assign(new Error('Request cancelled'), {
    name: 'AbortError' as const,
    code: 'ABORTED' as const,
    aborted: true as const,
  });
}

/**
 * True for a request that was cancelled on purpose. Callers must ignore these: a cancelled
 * request is never an error the user should see.
 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; aborted?: boolean };
  return e.aborted === true || e.name === 'AbortError' || e.code === 'ABORTED';
}

let ambientSignal: AbortSignal | undefined;

/**
 * Run `fn` so that every `api()` call it starts synchronously uses `signal` (unless the call
 * passes its own). Lets a component cancel requests made through the typed `lib/*-api` helpers
 * without threading a signal through each helper.
 */
export function runWithSignal<T>(signal: AbortSignal, fn: () => T): T {
  const previous = ambientSignal;
  ambientSignal = signal;
  try {
    return fn();
  } finally {
    ambientSignal = previous;
  }
}

/** Rejects with an abort error as soon as `signal` aborts; resolves/rejects with `promise` otherwise. */
function withSignal<T>(promise: Promise<T>, signal: AbortSignal, onAbort: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      onAbort();
      reject(abortError());
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', abort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', abort);
        reject(e);
      },
    );
  });
}

const CODE_KEYS: Record<string, string> = {
  NETWORK: 'errors.network',
  PERMISSION_DENIED: 'errors.permission_denied',
  UNAUTHENTICATED: 'errors.unauthenticated',
  TENANT_REQUIRED: 'errors.tenant_required',
  NOT_FOUND: 'errors.not_found',
  CONFLICT_STATE: 'errors.conflict_state',
  CONFLICT_VERSION: 'errors.conflict_version',
  VALIDATION_FAILED: 'errors.validation_failed',
  RATE_LIMITED: 'errors.rate_limited',
  EMAIL_NOT_VERIFIED: 'errors.email_not_verified',
  SCHEDULE_BLOCKED: 'error.schedule_blocked',
  CONTENT_REJECTED: 'error.content_rejected',
  CONTENT_LOCKED: 'error.content_locked',
  BRAND_ARCHIVED: 'errors.brand_archived',
  CAMPAIGN_ARCHIVED: 'error.campaign_archived',
  PLAN_LIMIT_REACHED: 'errors.plan_limit_reached',
  PLAN_FEATURE_REQUIRED: 'errors.plan_feature_required',
  PLAN_INACTIVE: 'errors.plan_inactive',
  ADDON_REQUIRED: 'errors.addon_required',
  PAYMENT_REQUIRED: 'errors.payment_required',
  PROVIDER_NOT_CONFIGURED: 'errors.provider_not_configured',
  URL_SSRF_DENIED: 'errors.url_ssrf_denied',
  URL_SCHEME_DENIED: 'errors.url_scheme_denied',
  WEBSITE_UNREACHABLE: 'errors.website_unreachable',
  WEBSITE_NON_HTML: 'errors.website_non_html',
  WEBSITE_ROBOTS_DISALLOWED: 'errors.website_robots_disallowed',
  WEBSITE_TOO_MANY_REDIRECTS: 'errors.website_too_many_redirects',
  WEBSITE_TLS_ERROR: 'errors.website_tls_error',
  WEBSITE_BOT_BLOCKED: 'errors.website_bot_blocked',
  WEBSITE_RATE_LIMITED: 'errors.website_rate_limited',
  WEBSITE_TIMEOUT: 'errors.website_timeout',
  WEBSITE_DNS_ERROR: 'errors.website_dns_error',
  WEBSITE_HTTP_ERROR: 'errors.website_http_error',
};

const PLAN_GATE_CODES = new Set([
  'PLAN_FEATURE_REQUIRED',
  'PLAN_INACTIVE',
  'PLAN_LIMIT_REACHED',
  'ADDON_REQUIRED',
  'PAYMENT_REQUIRED',
]);

/**
 * True when an api() failure is a billing gate (402): the surface should render its upgrade
 * CTA instead of a generic error + retry, which can never succeed until the plan changes.
 * The code check covers errors whose status was lost on the way to the component.
 */
export function isPlanGateError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; code?: string; data?: { error?: { code?: string } } };
  if (e.status === 402) return true;
  const code = e.code ?? e.data?.error?.code;
  return Boolean(code && PLAN_GATE_CODES.has(code));
}

/** Localized, user-facing message for an API error (prefers the server's message_key). */
export function friendlyApiMessage(
  error: { code?: string; message_key?: string } | undefined | null,
  status: number,
): string {
  const locale = getClientLocale();
  const lookup = (key?: string) => {
    if (!key) return null;
    const v = translate(locale, key);
    return v && v !== key ? v : null;
  };
  return (
    lookup(error?.message_key) ??
    lookup(error?.code ? CODE_KEYS[error.code] : undefined) ??
    lookup(
      status === 403
        ? 'errors.permission_denied'
        : status === 404
          ? 'errors.not_found'
          : status === 429
            ? 'errors.rate_limited'
            : status === 401
              ? 'errors.unauthenticated'
              : status >= 500
                ? 'errors.internal'
                : 'errors.http',
    ) ??
    'Error'
  );
}

function readCsrfCookie() {
  if (typeof document === 'undefined') return undefined;
  const raw = document.cookie
    .split('; ')
    .find((c) => c.startsWith('oma_csrf='))
    ?.split('=')[1];
  return raw ? decodeURIComponent(raw) : undefined;
}

let csrfRefresh: Promise<string | undefined> | null = null;

/** Ask the API for a fresh CSRF token (it re-issues the cookie for a valid session). */
export function refreshCsrfToken(): Promise<string | undefined> {
  csrfRefresh ??= fetch('/api/v1/auth/csrf', { credentials: 'include', cache: 'no-store' })
    .then(async (r) =>
      r.ok ? ((await r.json()) as { csrf_token?: string }).csrf_token : undefined,
    )
    .catch(() => undefined)
    .then((token) => readCsrfCookie() ?? token)
    .finally(() => {
      csrfRefresh = null;
    });
  return csrfRefresh;
}

/** Current CSRF token, fetching one first when the cookie is missing. */
export async function ensureCsrfToken(): Promise<string | undefined> {
  return readCsrfCookie() ?? (await refreshCsrfToken());
}

/**
 * `api()` options on top of `fetch`:
 * - `signal`: cancel this caller's request (superseded filter, route change, unmount). Aborts
 *   reject with an error that {@link isAbortError} recognises; they never raise the offline
 *   banner. Identical GETs share one network request, which is only cancelled once every caller
 *   that is waiting on it has aborted.
 * - `cache: 'no-store'` (or `'reload'`): skip the short GET cache, e.g. for polling.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const isGet = method === 'GET';
  const cacheKey = path;
  const { signal: ownSignal, ...fetchInit } = init;
  const callerSignal = ownSignal ?? ambientSignal;
  const cacheMode = init.cache;
  const bypassCache = cacheMode === 'no-store' || cacheMode === 'reload';

  if (callerSignal?.aborted) throw abortError();

  // No workspace yet: tenant-scoped reads can only answer TENANT_REQUIRED, so do not send them.
  if (isGet && noActiveTenant && isTenantScopedGet(path)) throw tenantRequiredError();

  if (isGet) {
    if (!bypassCache) {
      loadPersisted();
      const hit = getCache.get(cacheKey);
      if (hit) {
        const age = Date.now() - hit.at;
        if (!hit.stale && age < DEFAULT_TTL_MS) return hit.data as T;
        if (stableGroup(cacheKey) && age < MAX_STALE_MS) {
          // Stale-while-revalidate: answer now, refresh once in the background.
          revalidate(cacheKey);
          return hit.data as T;
        }
      }
    }
    const shared = startSharedGet(cacheKey, fetchInit);
    const current = shared;
    current.subscribers += 1;
    if (!callerSignal) {
      // A caller without a signal can never cancel, so the shared request must finish.
      current.subscribers = Number.POSITIVE_INFINITY;
      return current.promise as Promise<T>;
    }
    return withSignal(current.promise as Promise<T>, callerSignal, () => {
      current.subscribers -= 1;
      if (current.subscribers <= 0) {
        current.controller.abort();
        if (inflight.get(cacheKey) === current) inflight.delete(cacheKey);
      }
    });
  }

  const data = await request<T>(path, method, fetchInit, callerSignal ?? undefined);
  afterMutation(path);
  return data;
}

async function request<T>(
  path: string,
  method: string,
  init: RequestInit,
  signal: AbortSignal | undefined,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  const send = async (token: string | undefined) => {
    if (token && method !== 'GET') headers.set('x-csrf-token', token);
    try {
      return await fetch(path, { ...init, method, headers, credentials: 'include', signal });
    } catch (cause) {
      if (signal?.aborted || isAbortError(cause)) throw abortError();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('oma:network-failure'));
      }
      // Network/offline: surface a typed error (status 0) so UIs can show an offline state + retry.
      throw Object.assign(new Error(friendlyApiMessage({ code: 'NETWORK' }, 0)), {
        status: 0,
        code: 'NETWORK',
        cause,
      });
    }
  };
  const isAuthEntry = path.includes('/api/v1/auth/login') || path.includes('/api/v1/auth/register');
  let res = await send(
    method !== 'GET' && !isAuthEntry ? await ensureCsrfToken() : readCsrfCookie(),
  );
  if (res.status === 403 && method !== 'GET') {
    // A stale/missing CSRF cookie is repaired transparently: fetch a fresh token and retry once.
    const peek = (await res
      .clone()
      .json()
      .catch(() => ({}))) as { error?: { message_key?: string } };
    if (peek?.error?.message_key === 'errors.csrf') {
      const fresh = await refreshCsrfToken();
      if (fresh) res = await send(fresh);
    }
  }
  const data = await res.json().catch(() => {
    if (signal?.aborted) throw abortError();
    return {};
  });
  if (signal?.aborted) throw abortError();
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined') {
      // The session is gone: never paint another user's or an expired session's cached data.
      if (!path.includes('/api/v1/auth/login')) clearApiCache();
      const isAuthPath =
        path.includes('/api/v1/auth/login') ||
        path.includes('/api/v1/auth/register') ||
        path.includes('/api/v1/auth/logout') ||
        path.includes('/api/v1/auth/recovery');
      if (!isAuthPath && !sessionInvalidNotified) {
        sessionInvalidNotified = true;
        window.dispatchEvent(
          new CustomEvent('oma:session-invalid', {
            detail: { message: data?.error?.message ?? 'Session invalid' },
          }),
        );
      }
    }
    if (
      res.status === 403 &&
      data?.error?.code === 'EMAIL_NOT_VERIFIED' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/verify-email')
    ) {
      // New account that has not entered its emailed code yet.
      window.location.assign(`/verify-email?next=${encodeURIComponent(window.location.pathname)}`);
    }
    // Never surface raw server text/codes to users: map to a localized, plain-language message.
    throw Object.assign(new Error(friendlyApiMessage(data?.error, res.status)), {
      data,
      status: res.status,
      code: data?.error?.code,
    });
  }
  if (method === 'GET' && path.split('?')[0] === '/api/v1/auth/me') {
    const activeTenant = (data as { active_tenant_id?: string | null }).active_tenant_id;
    // Only an explicit null means "no workspace"; a response without the field says nothing.
    if (activeTenant === null) noActiveTenant = true;
    else if (typeof activeTenant === 'string') noActiveTenant = false;
  }
  return data as T;
}
