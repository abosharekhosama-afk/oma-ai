import { DomainError } from '@oma/domain';

/** SSRF guard for admin-supplied IdP URLs: public HTTPS only (localhost http allowed for dev). */
export function assertPublicHttpsUrl(raw: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DomainError('VALIDATION_FAILED', `Invalid ${field}`, 400, 'errors.sso_invalid_url', [
      { field },
    ]);
  }
  const host = url.hostname.toLowerCase();
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^127\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '::1';
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && host === 'localhost')) ||
    privateHost
  ) {
    throw new DomainError(
      'VALIDATION_FAILED',
      `${field} must be a public HTTPS URL`,
      400,
      'errors.sso_invalid_url',
      [{ field }],
    );
  }
  return url;
}

export async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}
