'use client';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, clearApiCache } from '../../../lib/api';
import { safeReturnPath } from '../../../lib/account-api';
import {
  changeVerificationEmail,
  confirmVerificationCode,
  getVerificationStatus,
  sendVerificationCode,
  type VerificationStatus,
} from '../../../lib/email-verification-api';
import { useLocale, useT } from '../../../lib/use-locale';
import { PlxLogo } from '../../../components/ui/plx-icons';
import '../auth-planable.css';

export default function VerifyEmailPage() {
  const t = useT();
  const locale = useLocale();
  const [status, setStatus] = useState<VerificationStatus | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [changing, setChanging] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const autoSent = useRef(false);

  const nextPath = useCallback(() => {
    if (typeof window === 'undefined') return '/app';
    return safeReturnPath(new URLSearchParams(window.location.search).get('next'));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await getVerificationStatus();
      setStatus(s);
      if (s.resend_available_at) {
        setCooldown(
          Math.max(0, Math.ceil((Date.parse(s.resend_available_at) - Date.now()) / 1000)),
        );
      } else {
        setCooldown(0);
      }
      return s;
    } catch (err) {
      const st = (err as { status?: number }).status;
      if (st === 401) window.location.assign('/login');
      return null;
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const s = await refresh();
      if (!s) return;
      if (s.verified || (!s.required && !s.delivery_configured)) {
        window.location.assign(nextPath());
        return;
      }
      // Signed in via another route without a live code (e.g. social sign-up): send one now.
      if (!s.code_active && s.delivery_configured && !autoSent.current && !s.resend_available_at) {
        autoSent.current = true;
        try {
          await sendVerificationCode(locale);
        } catch {
          /* the resend button reports the reason */
        }
        await refresh();
      }
    })();
  }, [refresh, nextPath, locale]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (code.replace(/\D/g, '').length !== 6) {
      setError(t('errors.verification_code_invalid'));
      return;
    }
    setBusy(true);
    try {
      await confirmVerificationCode(code);
      clearApiCache();
      setNotice(t('auth.verify.done'));
      window.location.assign(nextPath());
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errors.verification_code_invalid'));
      setBusy(false);
      void refresh();
    }
  }

  async function onResend() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await sendVerificationCode(locale);
      setNotice(t('auth.verify.sent'));
      setCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errors.verification_cooldown'));
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function onChangeEmail(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await changeVerificationEmail(newEmail.trim(), locale);
      setChanging(false);
      setNewEmail('');
      setCode('');
      setNotice(t('auth.verify.sent'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errors.validation_failed'));
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function onSignOut() {
    try {
      await api('/api/v1/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      /* ignore */
    }
    clearApiCache();
    window.location.assign('/login');
  }

  const subtitle = status ? t('auth.verify.subtitle').replace('{email}', status.email) : '';

  return (
    <main id="main" className="plx-auth-page" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <div className="plx-auth-card">
        <PlxLogo sub="by IMKAN" />
        <h1 className="plx-auth-title">{t('auth.verify.title')}</h1>
        {status ? <p className="plx-auth-sub">{subtitle}</p> : null}
        {status && !status.delivery_configured ? (
          <p role="alert" className="plx-error">
            {t('auth.verify.noProvider')}
          </p>
        ) : null}
        {changing ? (
          <form className="plx-auth-form" onSubmit={onChangeEmail}>
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              className="plx-input"
              aria-label={t('auth.verify.newEmail')}
              placeholder={t('auth.verify.newEmail')}
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
            />
            {error ? (
              <p role="alert" className="plx-error">
                {error}
              </p>
            ) : null}
            <button type="submit" className="plx-btn plx-btn--dark plx-btn--block" disabled={busy}>
              {t('auth.verify.changeSubmit')}
            </button>
            <button
              type="button"
              className="plx-auth-back"
              onClick={() => {
                setChanging(false);
                setError(null);
              }}
            >
              {t('auth.verify.cancel')}
            </button>
          </form>
        ) : (
          <form className="plx-auth-form" onSubmit={onSubmit}>
            <input
              id="verification-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={7}
              required
              dir="ltr"
              className="plx-input plx-otp-input"
              aria-label={t('auth.verify.codeLabel')}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d\s-]/g, ''))}
              data-testid="verify-code-input"
            />
            {notice ? (
              <p role="status" className="plx-auth-notice">
                {notice}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="plx-error">
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              className="plx-btn plx-btn--dark plx-btn--block"
              disabled={busy || !status}
              data-testid="verify-submit"
            >
              {busy ? t('auth.verify.verifying') : t('auth.verify.submit')}
            </button>
            <button
              type="button"
              className="plx-btn plx-btn--ghost plx-btn--block"
              disabled={busy || cooldown > 0 || !status?.delivery_configured}
              onClick={() => void onResend()}
              data-testid="verify-resend"
            >
              {cooldown > 0
                ? t('auth.verify.resendIn').replace('{seconds}', String(cooldown))
                : t('auth.verify.resend')}
            </button>
            <button
              type="button"
              className="plx-auth-back"
              onClick={() => {
                setChanging(true);
                setError(null);
                setNotice(null);
              }}
            >
              {t('auth.verify.changeEmail')}
            </button>
          </form>
        )}
        <p className="plx-auth-link-row">
          <button type="button" className="plx-auth-back" onClick={() => void onSignOut()}>
            {t('auth.verify.signOut')}
          </button>
        </p>
      </div>
    </main>
  );
}
