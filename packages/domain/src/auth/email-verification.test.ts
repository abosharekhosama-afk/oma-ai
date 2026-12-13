import { describe, expect, it } from 'vitest';
import {
  EMAIL_CODE_HOURLY_CAP,
  EMAIL_CODE_TTL_MS,
  emailCodeExpired,
  emailCodeMatches,
  emailVerificationEnforced,
  evaluateResend,
  generateEmailCode,
  hashEmailCode,
  normalizeEmailCode,
} from './email-verification';

const env = { EMAIL_CODE_SECRET: 'test-secret' } as NodeJS.ProcessEnv;

describe('email verification code', () => {
  it('generates 6 digit zero-padded codes', () => {
    for (let i = 0; i < 200; i++) expect(generateEmailCode()).toMatch(/^\d{6}$/);
  });

  it('normalizes pasted codes and rejects malformed input', () => {
    expect(normalizeEmailCode('123 456')).toBe('123456');
    expect(normalizeEmailCode('123-456')).toBe('123456');
    expect(normalizeEmailCode('12345')).toBeNull();
    expect(normalizeEmailCode('abcdef')).toBeNull();
    expect(normalizeEmailCode(123456)).toBeNull();
  });

  it('stores only a keyed hash that is bound to the user', () => {
    const h = hashEmailCode('u1', '123456', env);
    expect(h).not.toContain('123456');
    expect(emailCodeMatches(h, 'u1', '123456', env)).toBe(true);
    expect(emailCodeMatches(h, 'u1', '123457', env)).toBe(false);
    expect(emailCodeMatches(h, 'u2', '123456', env)).toBe(false);
    expect(emailCodeMatches(h, 'u1', '123456', { EMAIL_CODE_SECRET: 'other' })).toBe(false);
  });

  it('expires after 15 minutes', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    expect(EMAIL_CODE_TTL_MS).toBe(15 * 60_000);
    expect(emailCodeExpired(new Date(now.getTime() + 1000), now)).toBe(false);
    expect(emailCodeExpired(new Date(now.getTime()), now)).toBe(true);
  });
});

describe('resend limits', () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000);

  it('allows the first send', () => {
    expect(evaluateResend([], now)).toEqual({ ok: true });
  });

  it('enforces a 60 second cooldown', () => {
    const d = evaluateResend([ago(20)], now);
    expect(d).toMatchObject({ ok: false, reason: 'cooldown', retryAfterSeconds: 40 });
    expect(evaluateResend([ago(61)], now)).toEqual({ ok: true });
  });

  it('enforces the hourly cap', () => {
    const many = Array.from({ length: EMAIL_CODE_HOURLY_CAP }, (_, i) => ago(120 + i * 600));
    const d = evaluateResend(many, now);
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.reason).toBe('hourly_cap');
    // codes older than an hour no longer count
    expect(
      evaluateResend(
        Array.from({ length: 9 }, () => ago(7200)),
        now,
      ),
    ).toEqual({ ok: true });
  });
});

describe('verification gate', () => {
  it('is off without a mail provider, even when required', () => {
    expect(emailVerificationEnforced({}, false)).toBe(false);
    expect(emailVerificationEnforced({ EMAIL_VERIFICATION_REQUIRED: 'true' }, false)).toBe(false);
  });
  it('defaults to on when a provider is configured and can be switched off', () => {
    expect(emailVerificationEnforced({}, true)).toBe(true);
    expect(emailVerificationEnforced({ EMAIL_VERIFICATION_REQUIRED: 'true' }, true)).toBe(true);
    expect(emailVerificationEnforced({ EMAIL_VERIFICATION_REQUIRED: 'false' }, true)).toBe(false);
    expect(emailVerificationEnforced({ EMAIL_VERIFICATION_REQUIRED: '0' }, true)).toBe(false);
  });
});
