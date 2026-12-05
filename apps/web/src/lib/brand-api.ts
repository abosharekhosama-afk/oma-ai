import { api, friendlyApiMessage, isAbortError } from './api';

export function newIdempotencyKey(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}

export async function apiMutate<T>(
  path: string,
  init: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.idempotencyKey) headers.set('Idempotency-Key', init.idempotencyKey);
  const { idempotencyKey: _key, ...rest } = init;
  return api<T>(path, { ...rest, headers });
}

export function getApiError(err: unknown): {
  message: string;
  status?: number;
  code?: string;
  details?: unknown[];
} {
  // A request cancelled on purpose (superseded / unmounted) is not an error: an empty message
  // keeps `setError(getApiError(err).message)` call sites from showing anything.
  if (isAbortError(err)) return { message: '', code: 'ABORTED' };
  if (err instanceof Error) {
    const e = err as Error & {
      status?: number;
      data?: { error?: { code?: string; message?: string; details?: unknown } };
    };
    const details = e.data?.error?.details;
    return {
      message: e.message,
      status: e.status,
      code: e.data?.error?.code,
      details: Array.isArray(details) ? details : undefined,
    };
  }
  return { message: friendlyApiMessage(null, 500) };
}

export function isPermissionDenied(err: unknown): boolean {
  const { status, code } = getApiError(err);
  return status === 403 || code === 'PERMISSION_DENIED';
}

/** Brand routes return 404 (not 403) when the member has no brand membership. */
export function isNotFound(err: unknown): boolean {
  const { status, code } = getApiError(err);
  return status === 404 || code === 'NOT_FOUND';
}

/** The session carries no active company yet, so the user must pick one. */
export function isTenantRequired(err: unknown): boolean {
  return getApiError(err).code === 'TENANT_REQUIRED';
}
