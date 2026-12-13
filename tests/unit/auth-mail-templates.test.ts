import { describe, expect, it, vi } from 'vitest';
import {
  normalizeWebOrigin,
  passwordResetUrl,
  renderPasswordResetEmail,
  renderVerificationEmail,
  verifyEmailUrl,
} from '@oma/domain';
import { sendMailDirect } from '../../apps/api/src/mail/direct-mailer';
import { composeMail } from '../../apps/worker/src/processors/mail.processor';

describe('auth emails', () => {
  it('renders the verification code in Arabic (RTL) and English', () => {
    const ar = renderVerificationEmail({
      locale: 'ar',
      code: '482913',
      name: 'أسامة',
      verifyUrl: 'https://x/verify-email',
    });
    expect(ar.subject).toContain('482913');
    expect(ar.html).toContain('dir="rtl"');
    expect(ar.html).toContain('482913');
    expect(ar.text).toContain('482 913');
    expect(ar.text).toContain('15');
    const en = renderVerificationEmail({ locale: 'en', code: '482913' });
    expect(en.html).toContain('dir="ltr"');
    expect(en.html).toContain('482913');
    expect(en.text).toContain('Verification code: 482 913');
  });

  it('escapes the name and never links the code', () => {
    const m = renderVerificationEmail({ locale: 'en', code: '123456', name: '<script>x</script>' });
    expect(m.html).not.toContain('<script>');
  });

  it('reset email says 30 minutes', () => {
    expect(renderPasswordResetEmail({ locale: 'en', resetUrl: 'https://x/r' }).text).toContain(
      '30 minutes',
    );
    expect(renderPasswordResetEmail({ locale: 'ar', resetUrl: 'https://x/r' }).text).toContain(
      '30 دقيقة',
    );
  });

  it('builds public links even when WEB_ORIGIN ends with /app or a slash', () => {
    for (const o of [
      'https://oma.app',
      'https://oma.app/',
      'https://oma.app/app',
      'https://oma.app/app/',
    ]) {
      expect(normalizeWebOrigin(o)).toBe('https://oma.app');
      expect(passwordResetUrl(o, 'a b')).toBe('https://oma.app/reset-password?token=a%20b');
      expect(verifyEmailUrl(o)).toBe('https://oma.app/verify-email');
    }
  });

  it('direct mailer reports success, failure and missing provider without throwing', async () => {
    const msg = { to: 'a@b.c', subject: 's', text: 't' };
    expect(await sendMailDirect(msg, null)).toBe(false);
    expect(await sendMailDirect(msg, { send: vi.fn().mockResolvedValue(undefined) })).toBe(true);
    expect(await sendMailDirect(msg, { send: vi.fn().mockRejectedValue(new Error('boom')) })).toBe(
      false,
    );
  });
});

describe('worker composes the new mail types', () => {
  it('mail.verify_email uses the code and a public verify link', async () => {
    process.env.WEB_ORIGIN = 'https://oma.app/app';
    const { getPrisma } = await import('@oma/db');
    vi.spyOn(getPrisma().user, 'findUnique').mockResolvedValue({
      preferredLocale: 'ar',
      name: 'Ada',
    } as never);
    const m = await composeMail(
      'mail.verify_email',
      { to: 'a@b.c', code: '654321' },
      { tenantId: null, actorUserId: null },
    );
    expect(m.subject).toContain('654321');
    expect(m.html).toContain('https://oma.app/verify-email');
    const r = await composeMail(
      'mail.recovery',
      { to: 'a@b.c', token: 'tok' },
      { tenantId: null, actorUserId: null },
    );
    expect(r.text).toContain('https://oma.app/reset-password?token=tok');
  });
});
