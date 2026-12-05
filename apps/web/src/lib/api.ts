import { resolveLocale, t as translate } from '@oma/i18n';

function getClientLocale() {
  if (typeof document === 'undefined') return resolveLocale(null);
  const raw = document.cookie
    .split('; ')
    .find((c) => c.startsWith('oma_locale='))
    ?.split('=')[1];
  return resolveLocale(raw ? decodeURIComponent(raw) : document.documentElement.lang || null);
}
let sessionInvalidNotified = false;

export function resetSessionInvalidFlag() {
  sessionInvalidNotified = false;
}

type CacheEntry = { at: number; data: unknown };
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

/** Drop cached GETs (call after mutations that change list data). */
export function invalidateApiCache(pathPrefix?: string) {
  cacheGeneration += 1;
  if (!pathPrefix) {
    getCache.clear();
    inflight.clear();
    return;
  }
  for (const key of [...getCache.keys()]) {
    if (key.startsWith(pathPrefix) || key.includes(pathPrefix)) getCache.delete(key);
  }
  for (const key of [...inflight.keys()]) {
    if (key.startsWith(pathPrefix) || key.includes(pathPrefix)) inflight.delete(key);
  }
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
};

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

  if (isGet) {
    if (!bypassCache) {
      const hit = getCache.get(cacheKey);
      if (hit && Date.now() - hit.at < DEFAULT_TTL_MS) {
        return hit.data as T;
      }
    }
    let shared = inflight.get(cacheKey);
    if (!shared) {
      const controller = new AbortController();
      const generation = cacheGeneration;
      const entry: SharedGet = {
        controller,
        subscribers: 0,
        promise: Promise.resolve(),
      };
      entry.promise = request<T>(path, method, fetchInit, controller.signal)
        .then((data) => {
          if (generation === cacheGeneration && !controller.signal.aborted) {
            getCache.set(cacheKey, { at: Date.now(), data });
          }
          return data;
        })
        .finally(() => {
          if (inflight.get(cacheKey) === entry) inflight.delete(cacheKey);
        });
      // Nobody may be listening once every subscriber aborted; keep that rejection quiet.
      entry.promise.catch(() => undefined);
      inflight.set(cacheKey, entry);
      shared = entry;
    }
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
  // Mutations invalidate related caches broadly
  invalidateApiCache('/api/v1/');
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
    // Never surface raw server text/codes to users: map to a localized, plain-language message.
    throw Object.assign(new Error(friendlyApiMessage(data?.error, res.status)), {
      data,
      status: res.status,
      code: data?.error?.code,
    });
  }
  return data as T;
}
