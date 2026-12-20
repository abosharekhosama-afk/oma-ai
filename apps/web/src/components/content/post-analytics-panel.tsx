'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  contentApiError,
  getPostAnalytics,
  refreshPostAnalytics,
  type ComparisonVerdict,
  type PostAnalytics,
  type PostAnalyticsRefreshReason,
  type PostAnalyticsTarget,
  type PostMetricKey,
  type PostMetrics,
} from '../../lib/content-api';
import { useLocale, useT } from '../../lib/use-locale';
import { setVisibleInterval } from '../../lib/use-request-signal';
import { useToast } from '../ui/toast';
import { BarChartOutlined, ClockCircleOutlined, ReloadOutlined } from '../ui/lucide-icons';
import { NetworkIcon } from './network-icon';
import { AbResultBlock } from './ab-result-block';

type Scope = 'all' | string;

const TILE_ORDER: PostMetricKey[] = [
  'impressions',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'saves',
  'clicks',
  'engagement_rate',
];
/** Always shown (as a dash when missing); the rest only when the platform reports them. */
const CORE_TILES = new Set<PostMetricKey>(['impressions', 'reach', 'likes', 'comments']);
const CHART_METRICS: PostMetricKey[] = [
  'views',
  'impressions',
  'reach',
  'likes',
  'engagement_rate',
];
const WINDOW_ROWS: PostMetricKey[] = [
  'impressions',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'engagement_rate',
];
const POLL_MS = 20_000;
const POLL_MAX_MS = 7 * 60_000;

const NETWORK_LABEL: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  tiktok: 'TikTok',
  x: 'X',
  whatsapp: 'WhatsApp',
  youtube: 'YouTube',
  reddit: 'Reddit',
};

export function networkLabel(network: string): string {
  const n = network.toLowerCase();
  return NETWORK_LABEL[n] ?? n.charAt(0).toUpperCase() + n.slice(1);
}

export function formatMetric(key: PostMetricKey, value: number | null, locale: string): string {
  if (value == null) return '—';
  const nf = (n: number, max = 0) =>
    new Intl.NumberFormat(locale.startsWith('ar') ? 'ar-EG-u-nu-latn' : 'en', {
      maximumFractionDigits: max,
    }).format(n);
  if (key === 'engagement_rate') return nf(value * 100, 2) + '%';
  if (value >= 1_000_000) return nf(value / 1_000_000, 2) + 'M';
  if (value >= 10_000) return nf(value / 1000, 1) + 'K';
  return nf(value);
}

function formatWhen(iso: string | null | undefined, locale: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(locale.startsWith('ar') ? 'ar' : 'en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

type VideoMetricsView = NonNullable<PostAnalyticsTarget['video_metrics']>;

/** Formats one YouTube video metric (minutes, mm:ss, percent, count). */
export function formatVideoMetric(
  key: keyof VideoMetricsView,
  value: number | null,
  locale: string,
): string {
  if (value == null) return '—';
  const nf = (n: number, max = 0) =>
    new Intl.NumberFormat(locale.startsWith('ar') ? 'ar-EG-u-nu-latn' : 'en', {
      maximumFractionDigits: max,
    }).format(n);
  if (key === 'avg_view_duration_sec') {
    const s = Math.round(value);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  if (key === 'avg_view_percentage' || key === 'impressions_ctr') return nf(value, 1) + '%';
  return nf(value);
}

function VideoMetricsBlock({
  vm,
  locale,
  t,
}: {
  vm: VideoMetricsView;
  locale: string;
  t: (k: string) => string;
}) {
  const keys = (Object.keys(vm) as Array<keyof VideoMetricsView>).filter((k) => vm[k] != null);
  if (!keys.length) return null;
  return (
    <section className="oma-post-analytics__sec" data-testid="post-analytics-video">
      <header className="oma-post-analytics__sec-head">
        <h4>{t('content.analytics.video.title')}</h4>
      </header>
      <div className="oma-post-analytics__tiles">
        {keys.map((k) => (
          <div key={k} className="oma-post-analytics__tile" data-metric={k}>
            <span className="oma-post-analytics__tile-label">
              {t('content.analytics.video.' + k)}
            </span>
            <strong className="oma-ltr">{formatVideoMetric(k, vm[k], locale)}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

export type ChartPoint = { at: string; label: string; value: number };

export function chartPoints(
  target: PostAnalyticsTarget | null,
  metric: PostMetricKey,
  labelFor: (l: 'H24' | 'D7' | 'D30' | 'latest') => string,
): ChartPoint[] {
  if (!target) return [];
  const out: ChartPoint[] = [];
  for (const p of target.series) {
    const value = p.metrics[metric];
    if (typeof value === 'number') out.push({ at: p.at, label: labelFor(p.label), value });
  }
  return out;
}

export function MetricChart({
  points,
  metric,
  locale,
}: {
  points: ChartPoint[];
  metric: PostMetricKey;
  locale: string;
}) {
  const w = 300;
  const h = 120;
  const padX = 22;
  const padTop = 16;
  const padBottom = 24;
  const max = Math.max(...points.map((p) => p.value), 0) || 1;
  const min = Math.min(...points.map((p) => p.value), 0);
  const span = max - min || 1;
  const x = (i: number) =>
    points.length === 1 ? w / 2 : padX + (i * (w - padX * 2)) / (points.length - 1);
  const y = (v: number) => padTop + (1 - (v - min) / span) * (h - padTop - padBottom);
  const line = points.map((p, i) => x(i) + ',' + y(p.value)).join(' ');
  return (
    <svg
      className="oma-post-analytics__chart-svg oma-ltr"
      viewBox={'0 0 ' + w + ' ' + h}
      role="img"
      data-testid="post-analytics-chart"
      aria-label={metric}
    >
      <line
        x1={padX}
        x2={w - padX}
        y1={h - padBottom}
        y2={h - padBottom}
        className="oma-post-analytics__axis"
      />
      {points.length > 1 ? <polyline points={line} className="oma-post-analytics__line" /> : null}
      {points.map((p, i) => (
        <g key={p.at + p.label}>
          <circle cx={x(i)} cy={y(p.value)} r={3.5} className="oma-post-analytics__dot" />
          <text x={x(i)} y={y(p.value) - 7} textAnchor="middle" className="oma-post-analytics__val">
            {formatMetric(metric, p.value, locale)}
          </text>
          <text x={x(i)} y={h - 7} textAnchor="middle" className="oma-post-analytics__tick">
            {p.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

export function VsAverageBadge({
  verdict,
  deltaPct,
  locale,
}: {
  verdict: ComparisonVerdict | undefined;
  deltaPct: number | null | undefined;
  locale: string;
}) {
  const t = useT();
  if (!verdict || verdict === 'insufficient') return null;
  const pct =
    deltaPct == null
      ? ''
      : new Intl.NumberFormat(locale.startsWith('ar') ? 'ar-EG-u-nu-latn' : 'en', {
          maximumFractionDigits: 1,
        }).format(Math.abs(deltaPct)) + '%';
  const text =
    verdict === 'above'
      ? t('content.analytics.vs_avg.above').replace('{pct}', pct)
      : verdict === 'below'
        ? t('content.analytics.vs_avg.below').replace('{pct}', pct)
        : t('content.analytics.vs_avg.on_par');
  return (
    <span
      className={'oma-post-analytics__badge oma-post-analytics__badge--' + verdict}
      data-testid="post-analytics-vs-avg"
      data-verdict={verdict}
    >
      {text}
    </span>
  );
}

/** One refresh state for a platform, or for all platforms (allowed when any can be refreshed). */
export function combineRefresh(list: PostAnalyticsTarget[]): PostAnalyticsTarget['refresh'] | null {
  const states = list.filter((x) => x.publish_state === 'PUBLISHED').map((x) => x.refresh);
  if (states.length === 0) return null;
  if (states.some((x) => x.allowed)) return { allowed: true, reason: null, retry_at: null };
  const meaningful = states.find((x) => x.reason && x.reason !== 'not_trackable');
  return meaningful ?? states[0] ?? null;
}

function refreshReasonText(
  t: (k: string) => string,
  reason: PostAnalyticsRefreshReason | null,
  retryAt: string | null,
  locale: string,
): string | null {
  if (!reason) return null;
  const when = formatWhen(retryAt, locale) ?? '';
  switch (reason) {
    case 'recent':
      return t('content.analytics.refresh.reason.recent').replace('{time}', when);
    case 'rate_limited':
      return t('content.analytics.refresh.reason.rate_limited').replace('{time}', when);
    case 'needs_reconnect':
      return t('content.analytics.refresh.reason.needs_reconnect');
    case 'queued':
      return t('content.analytics.refresh.reason.queued');
    default:
      return null;
  }
}

export function PostAnalyticsPanel({
  contentId,
  brandId,
  detailRev = 0,
}: {
  contentId: string;
  brandId?: string | null;
  detailRev?: number;
}) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const [data, setData] = useState<PostAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>('all');
  const [chartMetric, setChartMetric] = useState<PostMetricKey>('views');
  const [refreshing, setRefreshing] = useState(false);
  const [pollUntil, setPollUntil] = useState(0);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const next = await getPostAnalytics(contentId);
        setData(next);
        setError(null);
      } catch (err) {
        setError(contentApiError(err, t('content.analytics.error')));
      } finally {
        setLoading(false);
      }
    },
    [contentId, t],
  );

  useEffect(() => {
    setScope('all');
    void load();
  }, [load, detailRev]);

  // While a refresh is queued, re-read until the worker has fetched it (or give up).
  const anyQueued = Boolean(data?.targets.some((x) => x.tracking.refresh_queued));
  useEffect(() => {
    if (!anyQueued) return;
    // Hidden tabs make no requests; a missed tick runs once on return.
    const stop = setVisibleInterval(() => {
      if (pollUntil && Date.now() > pollUntil) {
        stop();
        return;
      }
      void load({ silent: true });
    }, POLL_MS);
    return stop;
  }, [anyQueued, pollUntil, load]);

  const targets = data?.targets ?? [];
  // One platform: "all" and that platform are the same view.
  const detailTarget: PostAnalyticsTarget | null =
    scope === 'all'
      ? targets.length === 1
        ? (targets[0] ?? null)
        : null
      : (targets.find((x) => x.target_id === scope) ?? null);
  const metrics: PostMetrics | null = detailTarget ? detailTarget.metrics : (data?.totals ?? null);
  const chartTarget = detailTarget ?? targets.find((x) => x.series.length > 0) ?? null;

  const labelFor = useCallback(
    (l: 'H24' | 'D7' | 'D30' | 'latest') => t('content.analytics.window.' + l),
    [t],
  );
  const chartData = useMemo(
    () => chartPoints(chartTarget, chartMetric, labelFor),
    [chartTarget, chartMetric, labelFor],
  );

  async function onRefresh() {
    if (!data) return;
    setRefreshing(true);
    try {
      const res = await refreshPostAnalytics(contentId, detailTarget?.target_id);
      if (res.queued.length > 0) {
        toast.push(t('content.analytics.refresh.queued'), 'success');
        setPollUntil(Date.now() + POLL_MAX_MS);
      } else {
        toast.push(t('content.analytics.refresh.reason.queued'));
      }
      await load({ silent: true });
    } catch (err) {
      toast.push(contentApiError(err, t('content.analytics.refresh.failed')), 'danger');
      await load({ silent: true });
    } finally {
      setRefreshing(false);
    }
  }

  if (loading && !data) {
    return (
      <p className="oma-muted oma-post-analytics__pad" data-testid="post-analytics-loading">
        {t('content.analytics.loading')}
      </p>
    );
  }
  if (error && !data) {
    return (
      <div className="oma-post-analytics__pad" role="alert" data-testid="post-analytics-error">
        <p className="oma-inbox-error">{error}</p>
        <button type="button" className="oma-post-analytics__btn" onClick={() => void load()}>
          {t('content.analytics.retry')}
        </button>
      </div>
    );
  }
  if (!data) return null;

  // Unpublished post (or never sent to a platform): nothing to track yet.
  const anyPublished = targets.some((x) => x.publish_state === 'PUBLISHED');
  if (!data.has_targets || !anyPublished) {
    return (
      <div className="oma-post-analytics" data-testid="post-analytics" data-state="not_published">
        <p className="oma-post-analytics__empty" data-testid="post-analytics-empty">
          <BarChartOutlined width={18} height={18} aria-hidden />
          <span>
            {data.has_targets
              ? t('content.analytics.empty.unpublished')
              : t('content.analytics.empty.no_targets')}
          </span>
        </p>
      </div>
    );
  }

  const status = detailTarget?.status ?? (data.totals ? 'ready' : 'no_data_yet');
  const reconnectHref = brandId
    ? '/app/brands/' + brandId + '/settings?tab=accounts'
    : '/app/brands';
  const cmp = detailTarget?.comparison ?? null;
  const tracking = detailTarget?.tracking ?? null;
  const nextAt = formatWhen(tracking?.next_fetch_at ?? null, locale);
  const lastAt = formatWhen(tracking?.last_fetched_at ?? detailTarget?.metrics_at ?? null, locale);
  const refresh = combineRefresh(detailTarget ? [detailTarget] : targets);
  const refreshText = refresh
    ? refreshReasonText(t, refresh.reason, refresh.retry_at, locale)
    : null;
  const chartMetrics = CHART_METRICS.filter(
    (k) => (chartTarget?.series.filter((p) => typeof p.metrics[k] === 'number').length ?? 0) > 0,
  );
  const activeChartMetric = chartMetrics.includes(chartMetric) ? chartMetric : chartMetrics[0];

  return (
    <div className="oma-post-analytics" data-testid="post-analytics" data-state={status}>
      {targets.length > 1 ? (
        <div
          className="oma-post-analytics__scope"
          role="tablist"
          data-testid="post-analytics-scope"
        >
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'all'}
            className="oma-post-analytics__chip"
            onClick={() => setScope('all')}
          >
            {t('content.analytics.all_platforms')}
          </button>
          {targets.map((x) => (
            <button
              key={x.target_id}
              type="button"
              role="tab"
              aria-selected={scope === x.target_id}
              className="oma-post-analytics__chip"
              data-testid={'post-analytics-scope-' + x.network}
              onClick={() => setScope(x.target_id)}
            >
              <NetworkIcon channel={x.network} size={13} />
              {networkLabel(x.network)}
            </button>
          ))}
        </div>
      ) : null}

      {detailTarget ? (
        <p className="oma-post-analytics__meta">
          <NetworkIcon channel={detailTarget.network} size={14} />
          <strong>{networkLabel(detailTarget.network)}</strong>
          {detailTarget.account_name ? <span> · {detailTarget.account_name}</span> : null}
          {detailTarget.published_at ? (
            <span className="oma-muted">
              {' · '}
              {t('content.analytics.published_at').replace(
                '{time}',
                formatWhen(detailTarget.published_at, locale) ?? '',
              )}
            </span>
          ) : null}
        </p>
      ) : null}

      {detailTarget && status !== 'ready' ? (
        <p
          className={
            'oma-post-analytics__note' +
            (status === 'needs_reconnect' || status === 'fetch_failed'
              ? ' oma-post-analytics__note--warn'
              : '')
          }
          data-testid="post-analytics-status"
          data-status={status}
        >
          {status === 'no_data_yet' && nextAt
            ? t('content.analytics.status.no_data_yet_next').replace('{time}', nextAt)
            : t('content.analytics.status.' + status)}
          {status === 'needs_reconnect' || status === 'not_connected' ? (
            <>
              {' '}
              <Link href={reconnectHref} className="oma-post-analytics__link">
                {t('content.analytics.reconnect')}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      {metrics ? (
        <section data-testid="post-analytics-tiles">
          <div className="oma-post-analytics__tiles">
            {TILE_ORDER.filter((k) => CORE_TILES.has(k) || metrics[k] != null).map((k) => {
              const c = cmp?.metrics[k];
              return (
                <div key={k} className="oma-post-analytics__tile" data-metric={k}>
                  <span className="oma-post-analytics__tile-label">
                    {t('content.analytics.metric.' + k)}
                  </span>
                  <strong className="oma-ltr">{formatMetric(k, metrics[k], locale)}</strong>
                  <VsAverageBadge verdict={c?.verdict} deltaPct={c?.delta_pct} locale={locale} />
                </div>
              );
            })}
          </div>
          {cmp ? (
            <p className="oma-post-analytics__hint" data-testid="post-analytics-baseline">
              {cmp.scope === 'none'
                ? t('content.analytics.baseline.none')
                : cmp.sample_size < 3
                  ? t('content.analytics.baseline.insufficient')
                  : t('content.analytics.baseline.' + cmp.scope)
                      .replace('{n}', String(cmp.sample_size))
                      .replace('{platform}', detailTarget ? networkLabel(detailTarget.network) : '')
                      .replace('{format}', cmp.content_type ?? '')}
            </p>
          ) : null}
        </section>
      ) : null}

      {chartTarget && activeChartMetric ? (
        <section className="oma-post-analytics__sec" data-testid="post-analytics-chart-sec">
          <header className="oma-post-analytics__sec-head">
            <h4>{t('content.analytics.chart.title')}</h4>
            <div className="oma-post-analytics__chips">
              {chartMetrics.map((k) => (
                <button
                  key={k}
                  type="button"
                  className="oma-post-analytics__chip oma-post-analytics__chip--sm"
                  aria-pressed={activeChartMetric === k}
                  onClick={() => setChartMetric(k)}
                >
                  {t('content.analytics.metric.' + k)}
                </button>
              ))}
            </div>
          </header>
          {chartData.length > 0 ? (
            <MetricChart points={chartData} metric={activeChartMetric} locale={locale} />
          ) : null}
          {chartData.length < 2 ? (
            <p className="oma-post-analytics__hint">{t('content.analytics.chart.need_more')}</p>
          ) : null}
          {!detailTarget ? (
            <p className="oma-post-analytics__hint">{t('content.analytics.chart.pick_platform')}</p>
          ) : null}
        </section>
      ) : null}

      {detailTarget?.video_metrics ? (
        <VideoMetricsBlock vm={detailTarget.video_metrics} locale={locale} t={t} />
      ) : null}

      {detailTarget && detailTarget.metrics ? (
        <section className="oma-post-analytics__sec" data-testid="post-analytics-windows">
          <header className="oma-post-analytics__sec-head">
            <h4>{t('content.analytics.windows.title')}</h4>
          </header>
          <table className="oma-post-analytics__table">
            <thead>
              <tr>
                <th />
                <th>{t('content.analytics.window.H24')}</th>
                <th>{t('content.analytics.window.D7')}</th>
                <th>{t('content.analytics.window.D30')}</th>
                <th>{t('content.analytics.window.latest')}</th>
              </tr>
            </thead>
            <tbody>
              {WINDOW_ROWS.map((k) => (
                <tr key={k}>
                  <th scope="row">{t('content.analytics.metric.' + k)}</th>
                  {(['H24', 'D7', 'D30'] as const).map((w) => (
                    <td key={w} className="oma-ltr">
                      {formatMetric(k, detailTarget.windows[w]?.metrics[k] ?? null, locale)}
                    </td>
                  ))}
                  <td className="oma-ltr">
                    <b>{formatMetric(k, detailTarget.metrics![k], locale)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {!detailTarget && targets.length > 1 ? (
        <section className="oma-post-analytics__sec" data-testid="post-analytics-platforms">
          <header className="oma-post-analytics__sec-head">
            <h4>{t('content.analytics.platforms.title')}</h4>
          </header>
          <ul className="oma-post-analytics__platforms">
            {targets.map((x) => (
              <li key={x.target_id}>
                <button
                  type="button"
                  className="oma-post-analytics__platform"
                  onClick={() => setScope(x.target_id)}
                >
                  <span className="oma-post-analytics__platform-name">
                    <NetworkIcon channel={x.network} size={14} />
                    {networkLabel(x.network)}
                  </span>
                  {x.metrics ? (
                    <span className="oma-post-analytics__platform-nums oma-ltr">
                      {formatMetric('views', x.metrics.views ?? x.metrics.impressions, locale)}
                      {' · '}
                      {formatMetric('likes', x.metrics.likes, locale)}
                      {' · '}
                      {formatMetric('engagement_rate', x.metrics.engagement_rate, locale)}
                      <VsAverageBadge
                        verdict={x.comparison.metrics.engagement_rate?.verdict}
                        deltaPct={x.comparison.metrics.engagement_rate?.delta_pct}
                        locale={locale}
                      />
                    </span>
                  ) : (
                    <span className="oma-muted">{t('content.analytics.status.' + x.status)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="oma-post-analytics__sec" data-testid="post-analytics-tracking">
        <header className="oma-post-analytics__sec-head">
          <h4>{t('content.analytics.tracking.title')}</h4>
        </header>
        {detailTarget && tracking ? (
          <ul className="oma-post-analytics__track">
            <li>
              <ClockCircleOutlined width={13} height={13} aria-hidden />
              {tracking.insights_status
                ? t('content.analytics.tracking.status.' + tracking.insights_status)
                : t('content.analytics.tracking.status.none')}
            </li>
            <li data-testid="post-analytics-last-fetched">
              {lastAt
                ? t('content.analytics.tracking.last_fetched').replace('{time}', lastAt)
                : t('content.analytics.tracking.never')}
            </li>
            {tracking.complete ? (
              <li>{t('content.analytics.tracking.complete')}</li>
            ) : nextAt ? (
              <li data-testid="post-analytics-next-fetch">
                {t('content.analytics.tracking.next_fetch').replace('{time}', nextAt)}
              </li>
            ) : null}
            {tracking.refresh_queued ? (
              <li data-testid="post-analytics-queued">
                {t('content.analytics.tracking.refresh_queued')}
              </li>
            ) : null}
            {tracking.insights_attention && tracking.insights_error ? (
              <li className="oma-post-analytics__note--warn" title={tracking.insights_error}>
                {t('content.analytics.tracking.last_failed')}
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="oma-post-analytics__hint">
            {t('content.analytics.tracking.pick_platform')}
          </p>
        )}
        {refresh && refresh.reason !== 'not_trackable' ? (
          <div className="oma-post-analytics__refresh">
            <button
              type="button"
              className="oma-post-analytics__btn"
              disabled={refreshing || !refresh.allowed}
              onClick={() => void onRefresh()}
              data-testid="post-analytics-refresh"
            >
              <ReloadOutlined width={14} height={14} aria-hidden />
              {refreshing
                ? t('content.analytics.refresh.busy')
                : t('content.analytics.refresh.button')}
            </button>
            {!refresh.allowed && refreshText ? (
              <span
                className="oma-post-analytics__hint"
                data-testid="post-analytics-refresh-reason"
              >
                {refreshText}
              </span>
            ) : null}
          </div>
        ) : null}
      </section>

      <AbResultBlock contentId={contentId} />

      <Link href="/app/analytics" className="oma-post-analytics__link oma-post-analytics__all">
        {t('content.analytics.view_all')}
      </Link>
    </div>
  );
}
