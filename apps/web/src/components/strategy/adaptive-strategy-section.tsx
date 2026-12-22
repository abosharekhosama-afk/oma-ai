'use client';

/**
 * Adaptive strategy section: winning content genome, evidence-based
 * revision proposals (approve/reject), adaptive calendar suggestions,
 * pre-publish predictions and brand memory. Approval-only — nothing here
 * publishes or spends; promotion suggestions only appear for ads.manage
 * holders (the API also enforces this) and accepting one only records
 * intent, the promotion itself is created in Ads, paused.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { useLocale, useT } from '../../lib/use-locale';
import { EmptyState, ErrorState } from '../ui/empty-state';
import { evidenceLabel } from '../../lib/evidence-label';

type Genome = {
  topic: string;
  angle: string;
  format: string;
  length: string;
  timeBucket: string;
  platform: string;
  cta: string;
  media: string;
};

type Overview = {
  simulated: boolean;
  winning_genome: Array<{
    arm_key: string;
    genome: Genome;
    mean_reward: number;
    real_samples: number;
    confidence: number;
  }>;
  proposals: Array<{
    id: string;
    status: string;
    summary_en: string;
    summary_ar: string;
    diffs: Array<{
      code: string;
      changeEn: string;
      changeAr: string;
      evidence: Record<string, number | string>;
    }>;
    confidence: number;
    simulated: boolean;
  }>;
  suggestions: Array<{
    id: string;
    kind: string;
    title_en: string;
    title_ar: string;
    requires_ads_manage: boolean;
  }>;
  memory: Array<{
    id: string;
    kind: string;
    title_en: string;
    title_ar: string;
    detail_en: string | null;
    detail_ar: string | null;
  }>;
  predictions: Array<{
    id: string;
    score: number;
    expected_reach: number | null;
    confidence: number;
    simulated_basis: boolean;
    actual_reward: number | null;
  }>;
  can_promote: boolean;
};

export function AdaptiveStrategySection({ brandId }: { brandId: string }) {
  const t = useT();
  const locale = useLocale();
  const ar = locale === 'ar';
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ data: Overview }>(`/api/v1/brands/${brandId}/adaptive-strategy`);
      setData(res.data);
    } catch (err) {
      setError(getApiError(err).message || t('adaptive.error'));
    } finally {
      setLoading(false);
    }
  }, [brandId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, run: () => Promise<unknown>, doneMessage?: string) {
    setBusy(key);
    setNotice(null);
    try {
      await run();
      setNotice(doneMessage ?? t('adaptive.done'));
      await load();
    } catch (err) {
      setError(getApiError(err).message || t('adaptive.error'));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) {
    return (
      <section aria-label={t('adaptive.title')} data-testid="adaptive-strategy">
        <h2>{t('adaptive.title')}</h2>
        <p className="oma-muted">{t('adaptive.recomputing')}</p>
      </section>
    );
  }
  if (error && !data) {
    return (
      <section aria-label={t('adaptive.title')} data-testid="adaptive-strategy">
        <ErrorState title={t('adaptive.error')} body={error} />
        <button type="button" onClick={() => void load()}>
          {t('adaptive.retry')}
        </button>
      </section>
    );
  }
  if (!data) return null;

  const pct = (v: number) => `${Math.round(v * 100)}٪`.replace('٪', ar ? '٪' : '%');

  return (
    <section aria-label={t('adaptive.title')} data-testid="adaptive-strategy">
      <div>
        <h2>{t('adaptive.title')}</h2>
        <p className="oma-muted">{t('adaptive.subtitle')}</p>
        <p className="oma-muted">{t('adaptive.noAuto')}</p>
        {data.simulated ? (
          <p role="status" data-testid="adaptive-simulated">
            {t('adaptive.simulated')}
          </p>
        ) : null}
        {notice ? <p role="status">{notice}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <button
          type="button"
          data-testid="adaptive-recompute"
          disabled={busy === 'recompute'}
          onClick={() =>
            void act('recompute', () =>
              api(`/api/v1/brands/${brandId}/adaptive-strategy/recompute`, { method: 'POST' }),
            )
          }
        >
          {busy === 'recompute' ? t('adaptive.recomputing') : t('adaptive.recompute')}
        </button>
      </div>

      <h3>{t('adaptive.winning')}</h3>
      {data.winning_genome.length === 0 ? (
        <EmptyState title={t('adaptive.winningEmpty')} />
      ) : (
        <ul>
          {data.winning_genome.map((arm) => (
            <li key={arm.arm_key} data-testid="adaptive-winning-arm">
              <strong dir="auto">
                {arm.genome.topic} · {arm.genome.angle} · {arm.genome.format} ·{' '}
                {arm.genome.platform} · {arm.genome.timeBucket} · {arm.genome.cta} ·{' '}
                {arm.genome.media}
              </strong>{' '}
              <span className="oma-muted">
                {t('adaptive.reward')} {arm.mean_reward} · {arm.real_samples}{' '}
                {t('adaptive.samples')} · {t('adaptive.confidence')} {pct(arm.confidence)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <h3>{t('adaptive.proposals')}</h3>
      {data.proposals.length === 0 ? (
        <EmptyState title={t('adaptive.proposalsEmpty')} />
      ) : (
        <ul>
          {data.proposals.map((proposal) => (
            <li key={proposal.id} data-testid="adaptive-proposal">
              <p dir="auto">{ar ? proposal.summary_ar : proposal.summary_en}</p>
              <p className="oma-muted">
                {t(`adaptive.status.${proposal.status}`)} · {t('adaptive.confidence')}{' '}
                {pct(proposal.confidence)}
                {proposal.simulated ? ` · ${t('adaptive.simulated')}` : ''}
              </p>
              <ul>
                {proposal.diffs.map((diff) => (
                  <li key={diff.code} dir="auto">
                    {ar ? diff.changeAr : diff.changeEn}{' '}
                    <span className="oma-muted">
                      (
                      {Object.entries(diff.evidence)
                        .map(([k, v]) => `${evidenceLabel(k, ar ? 'ar' : 'en')}: ${v}`)
                        .join(' · ')}
                      )
                    </span>
                  </li>
                ))}
              </ul>
              {proposal.status === 'proposed' ? (
                <div>
                  <button
                    type="button"
                    disabled={busy === proposal.id}
                    onClick={() =>
                      void act(proposal.id, () =>
                        api(
                          `/api/v1/brands/${brandId}/adaptive-strategy/proposals/${proposal.id}/decide`,
                          {
                            method: 'POST',
                            body: JSON.stringify({ decision: 'approved', confirm: true }),
                          },
                        ),
                      )
                    }
                  >
                    {t('adaptive.approve')}
                  </button>{' '}
                  <button
                    type="button"
                    disabled={busy === proposal.id}
                    onClick={() =>
                      void act(proposal.id, () =>
                        api(
                          `/api/v1/brands/${brandId}/adaptive-strategy/proposals/${proposal.id}/decide`,
                          {
                            method: 'POST',
                            body: JSON.stringify({ decision: 'rejected', confirm: true }),
                          },
                        ),
                      )
                    }
                  >
                    {t('adaptive.reject')}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('adaptive.suggestions')}</h3>
      {data.suggestions.length === 0 ? (
        <EmptyState title={t('adaptive.suggestionsEmpty')} />
      ) : (
        <ul>
          {data.suggestions.map((suggestion) => (
            <li key={suggestion.id} data-testid="adaptive-suggestion">
              <span dir="auto">{ar ? suggestion.title_ar : suggestion.title_en}</span>{' '}
              <button
                type="button"
                disabled={busy === suggestion.id}
                onClick={() =>
                  void act(
                    suggestion.id,
                    () =>
                      api(
                        `/api/v1/brands/${brandId}/adaptive-strategy/suggestions/${suggestion.id}/decide`,
                        {
                          method: 'POST',
                          body: JSON.stringify({ decision: 'accepted', confirm: true }),
                        },
                      ),
                    suggestion.requires_ads_manage ? t('adaptive.nextAds') : undefined,
                  )
                }
              >
                {t('adaptive.accept')}
              </button>{' '}
              <button
                type="button"
                disabled={busy === suggestion.id}
                onClick={() =>
                  void act(suggestion.id, () =>
                    api(
                      `/api/v1/brands/${brandId}/adaptive-strategy/suggestions/${suggestion.id}/decide`,
                      {
                        method: 'POST',
                        body: JSON.stringify({ decision: 'dismissed', confirm: true }),
                      },
                    ),
                  )
                }
              >
                {t('adaptive.dismiss')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3>{t('adaptive.predictions')}</h3>
      {data.predictions.length === 0 ? (
        <EmptyState title={t('adaptive.predictionsEmpty')} />
      ) : (
        <ul>
          {data.predictions.map((prediction) => (
            <li key={prediction.id} data-testid="adaptive-prediction">
              {t('adaptive.score')} {prediction.score}
              {prediction.expected_reach !== null
                ? ` · ${t('adaptive.expectedReach')} ${prediction.expected_reach}`
                : ''}{' '}
              · {t('adaptive.confidence')} {pct(prediction.confidence)}
              {prediction.simulated_basis ? ` · ${t('adaptive.simulated')}` : ''}
              {prediction.actual_reward !== null
                ? ` · ${t('adaptive.reward')} ${prediction.actual_reward}`
                : ''}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('adaptive.memory')}</h3>
      {data.memory.length === 0 ? (
        <EmptyState title={t('adaptive.memoryEmpty')} />
      ) : (
        <ul>
          {data.memory.map((entry) => (
            <li key={entry.id} data-testid="adaptive-memory">
              <strong dir="auto">{ar ? entry.title_ar : entry.title_en}</strong>
              {(ar ? entry.detail_ar : entry.detail_en) ? (
                <span className="oma-muted" dir="auto">
                  {' '}
                  — {ar ? entry.detail_ar : entry.detail_en}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
