'use client';

/**
 * Publish & promotion timing intelligence: audience activity heatmap,
 * ranked publish windows, smart queue, fatigue balance, winner recycling,
 * listening moments, pre-publish guard, promotion timing (ads.manage
 * only) and declared-rule experiments. Approval-only — nothing here
 * publishes or spends. All labels are localised; no raw keys are shown.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { useLocale, useT } from '../../lib/use-locale';
import { EmptyState, ErrorState } from '../ui/empty-state';

type Window = {
  dayOfWeek: number;
  hour: number;
  platform: string;
  at: string;
  score: number;
  confidence: number;
  reasonEn: string;
  reasonAr: string;
};

type Overview = {
  timezone: string;
  simulated: boolean;
  confidence: number;
  real_samples: number;
  peak: Array<{ dayOfWeek: number; hour: number; platform: string; score: number; realSamples: number }>;
  windows: Window[];
  calibration: { factor: number; samples: number; timeEffect: number };
  fatigue: { proposalEn: string; proposalAr: string; saturated: boolean };
  queue: Array<{ id: string; rank: number; title: string; reasonEn: string; reasonAr: string }>;
  recycle: Array<{ contentItemId: string; title: string; reasonEn: string; reasonAr: string }>;
  moments: Array<{ term: string; draftIdeaEn: string; draftIdeaAr: string }>;
  guard: {
    score: number;
    verdict: string;
    warnings: Array<{ code: string; en: string; ar: string }>;
  } | null;
  promotion: {
    signalReady: boolean;
    reasonEn: string;
    reasonAr: string;
    hourlyAllocation: Array<{ hour: number; sharePct: number }>;
  } | null;
  can_promote: boolean;
  experiments: Array<{
    id: string;
    variantsEn: string[];
    variantsAr: string[];
    winnerRuleEn: string;
    winnerRuleAr: string;
  }>;
};

const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function PublishTimingSection({ brandId }: { brandId: string }) {
  const t = useT();
  const locale = useLocale();
  const ar = locale === 'ar';
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ data: Overview }>(`/api/v1/brands/${brandId}/publish-timing`);
      setData(res.data);
    } catch (err) {
      setError(getApiError(err).message || t('timing.error'));
    } finally {
      setLoading(false);
    }
  }, [brandId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function recompute() {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/v1/brands/${brandId}/publish-timing/recompute`, { method: 'POST' });
      setNotice(t('timing.done'));
      await load();
    } catch (err) {
      setError(getApiError(err).message || t('timing.error'));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <section aria-label={t('timing.title')} data-testid="publish-timing">
        <h2>{t('timing.title')}</h2>
        <p className="oma-muted">{t('timing.recomputing')}</p>
      </section>
    );
  }
  if (error && !data) {
    return (
      <section aria-label={t('timing.title')} data-testid="publish-timing">
        <ErrorState title={t('timing.error')} body={error} />
        <button type="button" onClick={() => void load()}>
          {t('timing.retry')}
        </button>
      </section>
    );
  }
  if (!data) return null;

  const dayName = (d: number) => (ar ? DAYS_AR[d] : DAYS_EN[d]) ?? String(d);
  const pct = (v: number) => `${Math.round(v * 100)}${ar ? '٪' : '%'}`;

  return (
    <section aria-label={t('timing.title')} data-testid="publish-timing">
      <h2>{t('timing.title')}</h2>
      <p className="oma-muted">{t('timing.subtitle')}</p>
      <p className="oma-muted">{t('timing.noAuto')}</p>
      <p className="oma-muted">
        {data.timezone} · {data.real_samples} {t('timing.samples')} · {t('timing.confidence')}{' '}
        {pct(data.confidence)}
        {data.simulated ? ` · ${t('timing.simulated')}` : ''}
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <button type="button" data-testid="timing-recompute" disabled={busy} onClick={() => void recompute()}>
        {busy ? t('timing.recomputing') : t('timing.recompute')}
      </button>

      <h3>{t('timing.windows')}</h3>
      {data.windows.length === 0 ? (
        <EmptyState title={t('timing.windowsEmpty')} />
      ) : (
        <ol>
          {data.windows.map((w) => (
            <li key={`${w.platform}-${w.dayOfWeek}-${w.hour}`} data-testid="timing-window">
              <strong dir="auto">
                {dayName(w.dayOfWeek)} {w.hour}:00 · {w.platform}
              </strong>{' '}
              <span className="oma-muted">
                {t('timing.score')} {w.score}/100 · {t('timing.confidence')} {pct(w.confidence)} ·{' '}
                {ar ? w.reasonAr : w.reasonEn}
              </span>
            </li>
          ))}
        </ol>
      )}

      <h3>{t('timing.heatmap')}</h3>
      {data.peak.length === 0 ? (
        <EmptyState title={t('timing.heatmapEmpty')} />
      ) : (
        <ul>
          {data.peak.map((cell) => (
            <li key={`${cell.platform}-${cell.dayOfWeek}-${cell.hour}`} data-testid="timing-peak">
              {dayName(cell.dayOfWeek)} {cell.hour}:00 · {cell.platform} · {t('timing.score')}{' '}
              {cell.score}/100 · {cell.realSamples} {t('timing.samples')}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('timing.queue')}</h3>
      {data.queue.length === 0 ? (
        <EmptyState title={t('timing.queueEmpty')} />
      ) : (
        <ol>
          {data.queue.map((q) => (
            <li key={q.id} data-testid="timing-queue-item">
              <span dir="auto">{q.title}</span>{' '}
              <span className="oma-muted">{ar ? q.reasonAr : q.reasonEn}</span>
            </li>
          ))}
        </ol>
      )}

      <h3>{t('timing.fatigue')}</h3>
      <p dir="auto">{ar ? data.fatigue.proposalAr : data.fatigue.proposalEn}</p>
      <p className="oma-muted">
        {t('timing.calibration')}: ×{data.calibration.factor} · {data.calibration.samples}{' '}
        {t('timing.samples')}
      </p>

      <h3>{t('timing.recycle')}</h3>
      {data.recycle.length === 0 ? (
        <EmptyState title={t('timing.recycleEmpty')} />
      ) : (
        <ul>
          {data.recycle.map((r) => (
            <li key={r.contentItemId} dir="auto">
              {r.title} — {ar ? r.reasonAr : r.reasonEn}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('timing.moments')}</h3>
      {data.moments.length === 0 ? (
        <EmptyState title={t('timing.momentsEmpty')} />
      ) : (
        <ul>
          {data.moments.map((m) => (
            <li key={m.term} dir="auto">
              {ar ? m.draftIdeaAr : m.draftIdeaEn}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('timing.guard')}</h3>
      {!data.guard ? (
        <EmptyState title={t('timing.guardEmpty')} />
      ) : (
        <div data-testid="timing-guard">
          <p>
            {t('timing.score')} {data.guard.score}/100
          </p>
          <ul>
            {data.guard.warnings.map((w) => (
              <li key={w.code} dir="auto">
                {ar ? w.ar : w.en}
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3>{t('timing.promotion')}</h3>
      {!data.can_promote || !data.promotion ? (
        <p className="oma-muted">{t('timing.promotionHidden')}</p>
      ) : (
        <div data-testid="timing-promotion">
          <p dir="auto">{ar ? data.promotion.reasonAr : data.promotion.reasonEn}</p>
          <ul>
            {data.promotion.hourlyAllocation.map((a) => (
              <li key={a.hour}>
                {a.hour}:00 · {a.sharePct}
                {ar ? '٪' : '%'}
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3>{t('timing.experiments')}</h3>
      <ul>
        {data.experiments.map((e) => (
          <li key={e.id} dir="auto">
            {(ar ? e.variantsAr : e.variantsEn).join(' / ')} — {ar ? e.winnerRuleAr : e.winnerRuleEn}
          </li>
        ))}
      </ul>
    </section>
  );
}
