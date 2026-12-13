import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** Policy for the 6-digit email verification code (pure helpers, unit-tested). */
export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_MS = 15 * 60_000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CODE_RESEND_COOLDOWN_MS = 60_000;
export const EMAIL_CODE_HOURLY_CAP = 5;
/** Password-reset links stay valid for 30 minutes and work once. */
export const PASSWORD_RESET_TTL_MS = 30 * 60_000;

/** Cryptographically random numeric code, zero-padded (e.g. "004217"). */
export function generateEmailCode(): string {
  return String(randomInt(0, 10 ** EMAIL_CODE_LENGTH)).padStart(EMAIL_CODE_LENGTH, '0');
}

/** Keep digits only (users paste "123 456" or "123-456"); null when it is not a 6-digit code. */
export function normalizeEmailCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

function pepper(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.EMAIL_CODE_SECRET?.trim() ||
    env.SESSION_SECRET?.trim() ||
    env.DATABASE_URL?.trim() ||
    'oma-email-code'
  );
}

/** Keyed hash (HMAC-SHA256) bound to the user, so a leaked table cannot be brute-forced offline without the secret. */
export function hashEmailCode(
  userId: string,
  code: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return createHmac('sha256', pepper(env)).update(`${userId}:${code}`).digest('hex');
}

export function emailCodeMatches(
  storedHash: string,
  userId: string,
  code: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const a = Buffer.from(storedHash, 'hex');
  const b = Buffer.from(hashEmailCode(userId, code, env), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function emailCodeExpired(expiresAt: Date, now = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export type ResendDecision =
  { ok: true } | { ok: false; reason: 'cooldown' | 'hourly_cap'; retryAfterSeconds: number };

/** Decide whether another code may be sent, given when earlier codes were created. */
export function evaluateResend(createdAts: Date[], now = new Date()): ResendDecision {
  const times = createdAts.map((d) => d.getTime()).sort((a, b) => b - a);
  const latest = times[0];
  if (latest !== undefined && now.getTime() - latest < EMAIL_CODE_RESEND_COOLDOWN_MS) {
    return {
      ok: false,
      reason: 'cooldown',
      retryAfterSeconds: Math.ceil(
        (EMAIL_CODE_RESEND_COOLDOWN_MS - (now.getTime() - latest)) / 1000,
      ),
    };
  }
  const hourAgo = now.getTime() - 3_600_000;
  const inHour = times.filter((t) => t > hourAgo);
  if (inHour.length >= EMAIL_CODE_HOURLY_CAP) {
    const oldest = inHour[inHour.length - 1]!;
    return {
      ok: false,
      reason: 'hourly_cap',
      retryAfterSeconds: Math.max(1, Math.ceil((oldest + 3_600_000 - now.getTime()) / 1000)),
    };
  }
  return { ok: true };
}

/**
 * Is email verification enforced? Controlled by EMAIL_VERIFICATION_REQUIRED (default on), but it is
 * only ever enforced when a real email provider is configured: otherwise nobody could receive the
 * code and every new account would be locked out.
 */
export function emailVerificationEnforced(
  env: NodeJS.ProcessEnv,
  mailDeliveryConfigured: boolean,
): boolean {
  const flag = env.EMAIL_VERIFICATION_REQUIRED?.trim().toLowerCase();
  if (flag && ['false', '0', 'no', 'off'].includes(flag)) return false;
  return mailDeliveryConfigured;
}
