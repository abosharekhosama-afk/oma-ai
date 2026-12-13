'use client';

import { useEffect, useState } from 'react';
import {
  getListeningTrends,
  type ListeningTrendItem,
  type ListeningTrends,
} from '../../../../lib/listening-api';
import { useT } from '../../../../lib/use-locale';

function Spark({ points }: { points: Array<[number, number]> }) {
  if (points.length < 2) return null;
  const max = Math.max(...points.map((p) => p[1]), 1);
  const pts = points
    .map(([, v], i) => (i / (points.length - 1)) * 100 + ',' + (22 - (v / max) * 20))
    .join(' ');
  return (
    <svg viewBox="0 0 100 24" className="oma-listening-trends__spark" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function trendArrow(i: Pick<ListeningTrendItem, 'changePct'>): string {
  if (i.changePct == null) return '→';
  return (
    (i.changePct >= 15 ? '↑ ' : i.changePct <= -15 ? '↓ ' : '→ ') + Math.abs(i.changePct) + '%'
  );
}

/** Small Google Trends card: interest of the brand's categories / keywords in its country. */
export function ListeningTrendsCard({ brandId }: { brandId: string | null }) {
  const t = useT();
  const [data, setData] = useState<ListeningTrends | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    setLoaded(false);
    if (!brandId) {
      setData(null);
      setLoaded(true);
      return;
    }
    void getListeningTrends(brandId).then((res) => {
      if (!live) return;
      setData(res);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [brandId]);

  if (!brandId) return null;
  const items = (data?.items ?? []).slice(0, 6);
  return (
    <section
      className="oma-plx-listening-panel oma-listening-trends"
      data-testid="listening-trends-card"
    >
      <header className="oma-plx-listening-panel__head">
        <h2>{t('listening.trends.title')}</h2>
        {data ? (
          <span className="oma-listening-topics__meta">
            {t('listening.trends.subtitle').replace(
              '{geo}',
              data.geo || t('listening.trends.worldwide'),
            )}
          </span>
        ) : null}
      </header>
      {!loaded ? null : !items.length ? (
        <p className="oma-muted">{t('listening.trends.empty')}</p>
      ) : (
        <ul>
          {items.map((i) => (
            <li key={i.term} data-rising={i.rising ? 'true' : 'false'}>
              <div className="oma-listening-trends__row">
                <span className="oma-listening-topics__label">{i.term}</span>
                <span className="oma-muted">
                  {i.kind === 'CATEGORY'
                    ? t('listening.trends.category')
                    : t('listening.trends.keyword')}
                </span>
                <Spark points={i.points} />
                <span
                  className={'oma-listening-topics__trend ' + (i.rising ? 'trend--up' : '')}
                  data-testid="trend-change"
                >
                  {trendArrow(i)}
                </span>
                {i.rising ? (
                  <span className="oma-listening-trends__badge">
                    {t('listening.trends.rising')}
                  </span>
                ) : null}
              </div>
              {i.risingQueries.length ? (
                <div className="oma-listening-trends__queries oma-muted">
                  {t('listening.trends.risingQueries')}:{' '}
                  {i.risingQueries
                    .slice(0, 3)
                    .map((q) => q.query)
                    .join(' · ')}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
