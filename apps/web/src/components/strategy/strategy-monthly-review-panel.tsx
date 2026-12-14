'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, SelectField } from '@oma/ui/controls';
import { useLocale } from '../../lib/locale-context';
import { monthKey, reviewMonthOptions } from '../../lib/strategy-month';
import { api } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { useT } from '../../lib/use-locale';

type Finding = {
  code: string;
  severity: 'info' | 'warn' | 'critical';
  subject: string;
  facts: Record<string, number | string | null>;
};

type Review = {
  id: string;
  month: string;
  status: 'PROPOSED' | 'DRAFT_ONLY' | 'NO_CHANGES';
  draft_version_id: string | null;
  ai_run_id: string | null;
  ai_error: string | null;
  findings: Finding[];
};

type Preview = { month: string; findings: Finding[]; actionable: number; review: Review | null };

type ApplyChange = {
  kind: 'format_swap' | 'pillar_shift' | 'add_slot';
  content_id?: string;
  channel: string;
  planned_at?: string;
  from?: string | null;
  to?: string;
  format?: string;
  pillar_key?: string | null;
  finding: string;
  subject: string;
  applied: boolean;
};

type ApplyResult = {
  week_start: string;
  applied: boolean;
  already_applied: boolean;
  applied_at: string | null;
  changes: ApplyChange[];
  skipped: Array<{ finding: string; subject: string; reason: string }>;
  pillar_names: Record<string, { en: string; ar: string }>;
};

/**
 * DEC-029 4.10: monthly review. Findings are measured; "Create revision" makes a new DRAFT
 * with an AI proposal that a human applies (plan/ai/accept) and then approves as usual.
 */
export function StrategyMonthlyReviewPanel({
  brandId,
  strategyId,
  versionId,
  onDraftCreated,
  startedAt,
}: {
  brandId: string;
  strategyId: string;
  versionId: string;
  onDraftCreated?: () => void;
  /** Strategy start (approval date): the picker never goes before it. */
  startedAt?: string | null;
}) {
  const t = useT();
  const locale = useLocale();
  const monthOptions = useMemo(
    () => reviewMonthOptions(startedAt, new Date(), locale),
    [startedAt, locale],
  );
  const sbase = `/api/v1/brands/${brandId}/strategies/${strategyId}`;
  const base = `${sbase}/versions/${versionId}`;
  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [nextWeek, setNextWeek] = useState<ApplyResult | null>(null);

  const load = useCallback(() => {
    setError(null);
    void api<{ data: Preview }>(`${base}/monthly-review?month=${encodeURIComponent(month)}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(getApiError(err).message));
  }, [base, month]);

  useEffect(() => load(), [load]);

  const reviewId = data?.review?.id ?? null;
  const applyUrl = reviewId ? `${sbase}/monthly-reviews/${reviewId}/apply-next-week` : null;
  useEffect(() => {
    setNextWeek(null);
    if (!applyUrl) return;
    void api<{ data: ApplyResult }>(applyUrl)
      .then((res) => setNextWeek(res.data))
      .catch(() => setNextWeek(null));
  }, [applyUrl]);

  const applyNextWeek = async () => {
    if (!applyUrl) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: ApplyResult }>(applyUrl, { method: 'POST', body: '{}' });
      setNextWeek(res.data);
    } catch (err) {
      setError(getApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const pillarName = (key: string | null | undefined) => {
    if (!key) return '—';
    const p = nextWeek?.pillar_names[key];
    return p ? (locale === 'ar' ? p.ar : p.en) : key;
  };
  const when = (iso?: string) =>
    iso
      ? new Date(iso).toLocaleString(locale === 'ar' ? 'ar' : 'en', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
  const changeText = (c: ApplyChange) =>
    t(`strategy.reviewApply.change.${c.kind}`)
      .replace('{channel}', c.channel)
      .replace('{from}', c.kind === 'pillar_shift' ? pillarName(c.from) : String(c.from ?? ''))
      .replace('{to}', c.kind === 'pillar_shift' ? pillarName(c.to) : String(c.to ?? ''))
      .replace('{format}', String(c.format ?? ''))
      .replace('{pillar}', pillarName(c.pillar_key))
      .replace('{date}', when(c.planned_at));

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/monthly-review`, { method: 'POST', body: JSON.stringify({ month }) });
      load();
      onDraftCreated?.();
    } catch (err) {
      setError(getApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const apply = async (review: Review) => {
    if (!review.draft_version_id || !review.ai_run_id) return;
    setBusy(true);
    setError(null);
    try {
      await api(`${sbase}/versions/${review.draft_version_id}/plan/ai/accept`, {
        method: 'POST',
        body: JSON.stringify({ run_id: review.ai_run_id }),
      });
      setApplied(true);
    } catch (err) {
      setError(getApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const facts = (f: Finding) =>
    Object.entries(f.facts)
      .filter(([, v]) => v != null)
      .map(([k, v]) => `${t(`strategy.monthlyReview.fact.${k}`)}: ${v}`)
      .join(' · ');

  const review = data?.review ?? null;
  const draftHref = review?.draft_version_id
    ? `/app/brands/${brandId}/strategies/${strategyId}`
    : null;

  return (
    <section
      className="oma-plx-listening-panel oma-plx-brand-section"
      data-testid="strategy-monthly-review-panel"
    >
      <header className="oma-plx-brand-section__head">
        <div>
          <h3 className="oma-plx-brand-section__title">{t('strategy.monthlyReview.title')}</h3>
          <p className="oma-muted oma-plx-brand-section__desc">
            {t('strategy.monthlyReview.hint')}
          </p>
        </div>
        <label className="oma-monthly-review__month">
          <span className="oma-sr-only">{t('strategy.monthlyReview.month')}</span>
          <SelectField
            aria-label={t('strategy.monthlyReview.month')}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            data-testid="strategy-monthly-review-month"
          >
            {monthOptions.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </SelectField>
        </label>
      </header>
      <div className="oma-plx-brand-section__body">
        {error ? (
          <p className="oma-save-status" data-state="error" role="alert">
            {error}
          </p>
        ) : null}
        {data ? (
          <ul className="oma-plain-list" data-testid="strategy-monthly-review-findings">
            {data.findings.map((f, i) => (
              <li key={`${f.code}-${i}`} data-severity={f.severity}>
                <strong>{t(`strategy.monthlyReview.code.${f.code}`)}</strong> — {f.subject}
                {facts(f) ? <div className="oma-muted">{facts(f)}</div> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {data && !review ? (
          data.actionable > 0 ? (
            <div className="oma-form-actions">
              <Button
                type="primary"
                disabled={busy}
                onClick={() => void run()}
                data-testid="strategy-monthly-review-run"
              >
                {t('strategy.monthlyReview.run')}
              </Button>
            </div>
          ) : (
            <div className="oma-form-actions">
              <Button type="default" disabled={busy} onClick={() => void run()}>
                {t('strategy.monthlyReview.recordNoChanges')}
              </Button>
            </div>
          )
        ) : null}
        {review ? (
          <div className="oma-card" data-testid="strategy-monthly-review-result">
            <p>{t(`strategy.monthlyReview.status.${review.status}`)}</p>
            {review.ai_error ? (
              <p className="oma-muted">
                {t('strategy.monthlyReview.aiUnavailable')} ({review.ai_error})
              </p>
            ) : null}
            {review.status === 'PROPOSED' && !applied ? (
              <Button type="primary" disabled={busy} onClick={() => void apply(review)}>
                {t('strategy.monthlyReview.apply')}
              </Button>
            ) : null}
            {applied ? <p>{t('strategy.monthlyReview.applied')}</p> : null}
            {nextWeek ? (
              <div className="oma-review-apply" data-testid="strategy-review-apply">
                <h4>{t('strategy.reviewApply.title').replace('{week}', nextWeek.week_start)}</h4>
                {nextWeek.changes.length ? (
                  <ul className="oma-plain-list" data-testid="strategy-review-apply-changes">
                    {nextWeek.changes.map((c, i) => (
                      <li key={`${c.kind}-${c.content_id ?? i}`} data-applied={c.applied}>
                        {changeText(c)}
                        <div className="oma-muted">
                          {t(`strategy.monthlyReview.code.${c.finding}`)} — {c.subject}
                          {nextWeek.applied && !c.applied
                            ? ` · ${t('strategy.reviewApply.notApplied')}`
                            : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="oma-muted">{t('strategy.reviewApply.noChanges')}</p>
                )}
                {nextWeek.skipped.length ? (
                  <details>
                    <summary>
                      {t('strategy.reviewApply.skippedTitle').replace(
                        '{count}',
                        String(nextWeek.skipped.length),
                      )}
                    </summary>
                    <ul className="oma-plain-list">
                      {nextWeek.skipped.map((s, i) => (
                        <li key={`${s.finding}-${i}`} className="oma-muted">
                          {t(`strategy.monthlyReview.code.${s.finding}`)} — {s.subject}:{' '}
                          {t(`strategy.reviewApply.skip.${s.reason}`)}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                {nextWeek.applied ? (
                  <p data-testid="strategy-review-apply-done">
                    {t('strategy.reviewApply.appliedAt').replace(
                      '{date}',
                      when(nextWeek.applied_at ?? undefined),
                    )}
                  </p>
                ) : nextWeek.changes.length ? (
                  <Button
                    type="primary"
                    disabled={busy}
                    onClick={() => void applyNextWeek()}
                    data-testid="strategy-review-apply-button"
                  >
                    {t('strategy.reviewApply.button')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {draftHref ? (
              <Link className="oma-text-link" href={draftHref}>
                {t('strategy.monthlyReview.openDraft')}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
