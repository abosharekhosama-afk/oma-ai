'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@oma/ui/controls';
import { api } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { useT } from '../../lib/use-locale';

type Gap = {
  key: string;
  kind: 'question' | 'topic' | 'trend';
  topic: string;
  examples: string[];
  mentions: number | null;
  trend: string | null;
  change_pct: number | null;
  rising: boolean;
  demand_score: number;
  published_posts: number;
  planned_posts: number;
  status: 'gap' | 'thin' | 'covered';
};

type GapsResponse = {
  window_days: number;
  ahead_days: number;
  sources: { clusters: number; trends: number; posts: number };
  gaps: Gap[];
};

/**
 * Phase 4: content gaps — topics people talk about / search for / ask (listening clusters,
 * trends, audience questions) with little or no brand content, and a one-click draft for each.
 */
export function StrategyContentGapsPanel({ brandId }: { brandId: string }) {
  const t = useT();
  const base = `/api/v1/brands/${brandId}/content-gaps`;
  const [data, setData] = useState<GapsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [made, setMade] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setError(null);
    void api<{ data: GapsResponse }>(base)
      .then((res) => setData(res.data))
      .catch((err) => setError(getApiError(err).message));
  }, [base]);

  useEffect(() => load(), [load]);

  const make = async (gap: Gap) => {
    setBusyKey(gap.key);
    setError(null);
    try {
      const res = await api<{ data: { content_id: string } }>(`${base}/make-content`, {
        method: 'POST',
        body: JSON.stringify({ key: gap.key }),
      });
      setMade((m) => ({ ...m, [gap.key]: res.data.content_id }));
    } catch (err) {
      setError(getApiError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const demand = (g: Gap) =>
    g.mentions != null
      ? t('strategy.contentGaps.mentions').replace('{count}', String(g.mentions))
      : g.change_pct != null
        ? t('strategy.contentGaps.searchUp').replace('{pct}', String(g.change_pct))
        : t('strategy.contentGaps.searchRising');

  return (
    <section
      className="oma-plx-listening-panel oma-plx-brand-section"
      data-testid="strategy-content-gaps-panel"
    >
      <header className="oma-plx-brand-section__head">
        <div>
          <h3 className="oma-plx-brand-section__title">{t('strategy.contentGaps.title')}</h3>
          <p className="oma-muted oma-plx-brand-section__desc">
            {t('strategy.contentGaps.hint')
              .replace('{days}', String(data?.window_days ?? 60))
              .replace('{ahead}', String(data?.ahead_days ?? 30))}
          </p>
        </div>
      </header>
      <div className="oma-plx-brand-section__body">
        {error ? (
          <p className="oma-save-status" data-state="error" role="alert">
            {error}
          </p>
        ) : null}
        {data && !data.gaps.length ? (
          <p className="oma-muted" data-testid="strategy-content-gaps-empty">
            {data.sources.clusters + data.sources.trends === 0
              ? t('strategy.contentGaps.noDemand')
              : t('strategy.contentGaps.allCovered')}
          </p>
        ) : null}
        {data && data.gaps.length ? (
          <ul className="oma-plain-list" data-testid="strategy-content-gaps-list">
            {data.gaps.map((g) => (
              <li key={g.key} data-status={g.status} data-testid={`strategy-content-gap-${g.key}`}>
                <strong>{g.topic}</strong>{' '}
                <span className="oma-muted">
                  · {t(`strategy.contentGaps.kind.${g.kind}`)} · {demand(g)}
                  {g.rising ? ` · ${t('strategy.contentGaps.rising')}` : ''}
                </span>
                <div className="oma-muted">
                  {t(`strategy.contentGaps.status.${g.status}`)
                    .replace('{published}', String(g.published_posts))
                    .replace('{planned}', String(g.planned_posts))}
                </div>
                {g.examples.length ? <div className="oma-muted">“{g.examples[0]}”</div> : null}
                <div className="oma-form-actions">
                  {made[g.key] ? (
                    <Link
                      className="oma-text-link"
                      href={`/app/content?brand=${encodeURIComponent(brandId)}&item=${encodeURIComponent(made[g.key]!)}`}
                      data-testid={`strategy-content-gap-open-${g.key}`}
                    >
                      {t('strategy.contentGaps.openDraft')}
                    </Link>
                  ) : (
                    <Button
                      type="default"
                      disabled={busyKey != null}
                      onClick={() => void make(g)}
                      data-testid={`strategy-content-gap-make-${g.key}`}
                    >
                      {t('strategy.contentGaps.make')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
