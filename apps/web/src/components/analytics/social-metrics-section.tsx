'use client';
import { useMemo, useState } from 'react';
import { resolveNetwork } from '../content/post-preview-model';
import {
  chartPoints,
  niceMax,
  numberFormat,
  type SocialMetricKey,
  type SocialOverview,
} from '../../lib/analytics-api';
import { useLocale, useT } from '../../lib/use-locale';

const CHART_METRICS: SocialMetricKey[] = [
  'reach',
  'engagements',
  'engagement_rate',
  'impressions',
  'followers',
];

function pct(v: number | null, digits = 1) {
  return v == null ? '—' : (v * 100).toFixed(digits) + '%';
}

/**
 * Phase 1 — measured social metrics on the analytics overview: reach, impressions, engagements,
 * engagement rate (post insights snapshots, by publish date) and follower growth (daily account
 * snapshots). Never estimated; missing metrics show "—" with a hint.
 */
export function SocialMetricsSection({
  social,
  rtl,
  bucketLabel,
}: {
  social: SocialOverview;
  rtl: boolean;
  bucketLabel: (bucket: string) => string;
}) {
  const t = useT();
  const locale = useLocale();
  const nf = useMemo(() => numberFormat(locale), [locale]);
  const compact = useMemo(
    () => numberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }),
    [locale],
  );
  const [metric, setMetric] = useState<SocialMetricKey>('reach');
  const fmt = (m: SocialMetricKey, v: number | null) =>
    v == null ? '—' : m === 'engagement_rate' ? pct(v) : compact.format(v);
  const tiles: Array<{ key: string; value: string; delta: number | null; deltaPts?: boolean }> = [
    {
      key: 'reach',
      value: fmt('reach', social.kpis.reach.value),
      delta: social.kpis.reach.delta,
    },
    {
      key: 'impressions',
      value: fmt('impressions', social.kpis.impressions.value),
      delta: social.kpis.impressions.delta,
    },
    {
      key: 'engagements',
      value: fmt('engagements', social.kpis.engagements.value),
      delta: social.kpis.engagements.delta,
    },
    {
      key: 'engagement_rate',
      value: pct(social.kpis.engagement_rate.value, 2),
      delta: social.kpis.engagement_rate.delta,
      deltaPts: true,
    },
    {
      key: 'followers',
      value: fmt('followers', social.kpis.followers.value),
      delta: social.kpis.followers.delta,
    },
    {
      key: 'follower_growth',
      value:
        social.kpis.follower_growth.value == null
          ? '—'
          : (social.kpis.follower_growth.value >= 0 ? '+' : '') +
            nf.format(social.kpis.follower_growth.value),
      delta: null,
    },
  ];
  const values = social.series.map((s) => s[metric] ?? 0);
  const empty = social.series.every((s) => s[metric] == null || s[metric] === 0);
  const W = 560;
  const H = 120;
  const max = metric === 'engagement_rate' ? Math.max(0.0001, ...values) * 1.1 : niceMax(values);
  const pts = chartPoints(values, W, H, max, rtl);
  const d = pts.map(([x, y], j) => (j ? 'L' : 'M') + x + ',' + y).join(' ');
  const n = social.series.length;
  const tickEvery = Math.max(1, Math.ceil(n / 6));

  return (
    <section
      className="oma-pa-card oma-pa-socialmetrics"
      data-testid="analytics-social-metrics"
      aria-labelledby="oma-pa-socialmetrics-title"
    >
      <header className="oma-pa-card__head">
        <h2 className="oma-pa-card__title" id="oma-pa-socialmetrics-title">
          {t('analytics.social.title')}
        </h2>
        <span className="oma-pa-chip">
          {social.connected
            ? t('analytics.social.measuredPosts').replace(
                '{count}',
                nf.format(social.posts_measured),
              )
            : t('analytics.social.notConnected')}
        </span>
      </header>
      <div className="oma-pa-tiles" data-testid="analytics-social-kpis">
        {tiles.map((tile) => (
          <div key={tile.key} className="oma-pa-tile" data-metric={tile.key}>
            <span className="oma-pa-kpi__label">{t('analytics.social.metric.' + tile.key)}</span>
            <strong className="oma-pa-tile__value oma-ltr">{tile.value}</strong>
            {tile.delta != null ? (
              <span
                className="oma-pa-muted oma-ltr"
                data-tone={tile.delta > 0 ? 'up' : tile.delta < 0 ? 'down' : 'flat'}
              >
                {(tile.delta > 0 ? '↑ ' : tile.delta < 0 ? '↓ ' : '→ ') +
                  Math.abs(tile.delta) +
                  (tile.deltaPts ? ' pts' : '%')}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <div className="oma-pa-seg" role="group" aria-label={t('analytics.social.chartMetric')}>
        {CHART_METRICS.map((m) => (
          <button
            key={m}
            type="button"
            data-active={metric === m ? 'true' : 'false'}
            aria-pressed={metric === m}
            onClick={() => setMetric(m)}
          >
            {t('analytics.social.metric.' + m)}
          </button>
        ))}
      </div>
      <figure className="oma-pa-chart" data-empty={empty ? 'true' : 'false'}>
        <div className="oma-pa-chart__plot">
          <svg
            viewBox={'0 0 ' + W + ' ' + H}
            preserveAspectRatio="none"
            role="img"
            aria-label={t('analytics.social.metric.' + metric)}
          >
            {[0, 0.5, 1].map((g) => (
              <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} className="oma-pa-chart__grid" />
            ))}
            {pts.length > 1 ? (
              <path
                d={
                  d + ' L' + pts[pts.length - 1]![0] + ',' + H + ' L' + pts[0]![0] + ',' + H + ' Z'
                }
                className="oma-pa-chart__area"
              />
            ) : null}
            <path
              d={d}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="oma-pa-chart__y" aria-hidden>
            {[1, 0.5, 0].map((g) => (
              <span key={g} className="oma-ltr">
                {fmt(metric, metric === 'engagement_rate' ? max * g : Math.round(max * g))}
              </span>
            ))}
          </div>
          {empty ? <div className="oma-pa-chart__empty">{t('analytics.social.noData')}</div> : null}
        </div>
        <div className="oma-pa-chart__x" aria-hidden>
          {social.series.map((s, i) =>
            i % tickEvery === 0 || i === n - 1 ? (
              <span
                key={s.bucket}
                style={{ insetInlineStart: (i / Math.max(1, n - 1)) * 100 + '%' }}
              >
                {bucketLabel(s.bucket)}
              </span>
            ) : null,
          )}
        </div>
      </figure>
      {social.by_network.length ? (
        <table className="oma-pa-table" data-testid="analytics-social-networks">
          <thead>
            <tr>
              <th scope="col">{t('analytics.social.network')}</th>
              <th scope="col">{t('analytics.social.metric.posts')}</th>
              <th scope="col">{t('analytics.social.metric.reach')}</th>
              <th scope="col">{t('analytics.social.metric.engagement_rate')}</th>
              <th scope="col">{t('analytics.social.metric.followers')}</th>
              <th scope="col">{t('analytics.social.metric.follower_growth')}</th>
            </tr>
          </thead>
          <tbody>
            {social.by_network.map((r) => (
              <tr key={r.network}>
                <th scope="row">{t('preview.network.' + resolveNetwork(r.network))}</th>
                <td className="oma-pa-num">{nf.format(r.posts)}</td>
                <td className="oma-pa-num">{compact.format(r.reach)}</td>
                <td className="oma-pa-num">{pct(r.engagement_rate, 2)}</td>
                <td className="oma-pa-num">
                  {r.followers == null ? '—' : compact.format(r.followers)}
                </td>
                <td className="oma-pa-num oma-ltr">
                  {r.follower_growth == null
                    ? '—'
                    : (r.follower_growth >= 0 ? '+' : '') + nf.format(r.follower_growth)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {social.unavailable.length ? (
        <p className="oma-pa-muted">{t('analytics.social.unavailableHint')}</p>
      ) : null}
    </section>
  );
}
