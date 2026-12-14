'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { getSubscription, type PlanUsageWarning } from '../../lib/billing-api';
import { useLocale, useT } from '../../lib/use-locale';

const DISMISS_KEY = 'oma.planWarnings.dismissed';

function formatAmount(key: string, value: number, locale: string): string {
  if (key === 'storage_bytes') {
    const gb = value / (1024 * 1024 * 1024);
    return `${new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en', {
      maximumFractionDigits: gb >= 10 ? 0 : 1,
    }).format(gb)} GB`;
  }
  return new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en').format(value);
}

function signature(warnings: PlanUsageWarning[]): string {
  return warnings.map((w) => `${w.key}:${w.threshold}:${w.used}`).join('|');
}

/**
 * Proactive plan-limit banner (OMA-030): warns at 80/90/100% of a plan limit
 * before a creation attempt fails, naming what will stop and linking to the
 * upgrade surface. Rendered in the shell under the header.
 */
export function PlanLimitBanner() {
  const t = useT();
  const locale = useLocale();
  const pathname = usePathname() || '';
  const [warnings, setWarnings] = useState<PlanUsageWarning[]>([]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSubscription()
      .then((res) => {
        if (cancelled) return;
        const next = res.data.usage_warnings ?? [];
        setWarnings(next);
        try {
          setDismissed(
            next.length > 0 && window.sessionStorage.getItem(DISMISS_KEY) === signature(next),
          );
        } catch {
          setDismissed(false);
        }
      })
      .catch(() => {
        /* No workspace / no billing access: the banner simply stays hidden. */
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  if (
    dismissed ||
    warnings.length === 0 ||
    pathname.startsWith('/app/billing') ||
    pathname.startsWith('/app/subscription')
  ) {
    return null;
  }

  const shown = warnings.slice(0, 2);
  const reached = shown.some((w) => w.severity === 'reached');

  return (
    <div
      className="oma-plan-limit-banner"
      role="status"
      data-testid="plan-limit-banner"
      data-severity={reached ? 'reached' : 'approaching'}
    >
      <div className="oma-plan-limit-banner__body">
        <strong>{t(reached ? 'planWarnings.titleReached' : 'planWarnings.title')}</strong>
        <ul className="oma-plan-limit-banner__list">
          {shown.map((warning) => (
            <li key={warning.key}>
              {t('planWarnings.line')
                .replace('{limit}', t(`planWarnings.limit.${warning.key}`))
                .replace('{used}', formatAmount(warning.key, warning.used, locale))
                .replace('{total}', formatAmount(warning.key, warning.limit, locale))
                .replace('{pct}', String(Math.min(warning.pct, 999)))}{' '}
              {t(`planWarnings.stops.${warning.key}`)}
            </li>
          ))}
        </ul>
      </div>
      <Link href="/app/billing" className="oma-plan-limit-banner__cta">
        {t('planWarnings.upgrade')}
      </Link>
      <button
        type="button"
        className="oma-plan-limit-banner__dismiss"
        aria-label={t('planWarnings.dismiss')}
        data-testid="plan-limit-banner-dismiss"
        onClick={() => {
          try {
            window.sessionStorage.setItem(DISMISS_KEY, signature(warnings));
          } catch {
            /* storage unavailable */
          }
          setDismissed(true);
        }}
      >
        ×
      </button>
    </div>
  );
}
