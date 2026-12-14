import { DomainError } from '../errors';
import type { SocialNetworkCode } from './adapter';
import { isCustomerOfferedSocialNetwork } from './product-offerings';

/**
 * Optional manual social handle per channel (OMA-018). A handle is display /
 * planning metadata only — it never implies a connected account and is never
 * used to publish. Stored as a JSON map on the brand: { network: handle }.
 */
export type ManualSocialHandles = Partial<Record<SocialNetworkCode, string>>;

export const MANUAL_HANDLE_MAX = 100;

/** Normalize user input: trim, drop a leading @, empty clears the handle. */
export function normalizeManualHandle(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    throw new DomainError('VALIDATION_FAILED', 'Handle must be text', 400, 'error.handle_invalid');
  }
  const handle = raw.trim().replace(/^@+/, '').trim();
  if (!handle) return null;
  if (handle.length > MANUAL_HANDLE_MAX || /[\s<>"'`\\]/.test(handle)) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Handle must be a single name without spaces (max 100 characters)',
      400,
      'error.handle_invalid',
    );
  }
  return handle;
}

/** Parse the stored JSON map, dropping unknown/disabled networks and junk. */
export function parseManualHandles(json: string | null | undefined): ManualSocialHandles {
  if (!json) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ManualSocialHandles = {};
  for (const [network, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCustomerOfferedSocialNetwork(network)) continue;
    try {
      const handle = normalizeManualHandle(value);
      if (handle) out[network] = handle;
    } catch {
      /* skip invalid stored values */
    }
  }
  return out;
}

/** Return the next stored JSON after setting/clearing one channel's handle. */
export function withManualHandle(
  currentJson: string | null | undefined,
  network: string,
  rawHandle: unknown,
): { handles: ManualSocialHandles; json: string | null } {
  if (!isCustomerOfferedSocialNetwork(network)) {
    throw new DomainError('NOT_FOUND', 'Network not offered', 404, 'errors.not_found');
  }
  const handles = parseManualHandles(currentJson);
  const handle = normalizeManualHandle(rawHandle);
  if (handle) handles[network] = handle;
  else delete handles[network];
  return { handles, json: Object.keys(handles).length ? JSON.stringify(handles) : null };
}
