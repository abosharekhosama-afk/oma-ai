'use client';
import { useEffect, useMemo, useState } from 'react';
import { resolveNetwork } from '../content/post-preview-model';
import { ErrorState, errorKindOf, type ErrorKind } from '../ui/error-state';
import {
  fetchContentPerformance,
  formatEngagementRate,
  formatLift,
  isContentFormatKey,
  liftTone,
  type ContentPerformance,
  type MetricsCoverage,
  type PerformanceDays,
  type PerformanceGroupBy,
  type PerformanceGroupRow,
} from '../../lib/content-performance';
import { numberFormat } from '../../lib/analytics-api';
import { useLocale, useT } from '../../lib/use-locale';

const GROUP_BYS: PerformanceGroupBy[] = ['product', 'format', 'platform', 'pillar'];
const DAYS: PerformanceDays[] = [7, 30, 90];

function LiftBadge({ pct, t }: { pct: number | null; t: (k: string) => string }) {
  const text = formatLift(pct);
  if (!text) return <span className="oma-pa-muted">—</span>;
  return (
    <span
      className="oma-perf-lift oma-ltr"
      data-tone={liftTone(pct)}
      title={t('analytics.performance.vsAvgHelp')}
    >
      {text}
    </span>
  );
}

/**
 * Content loop phase 3 — "Content & Product Performance": which products, formats, platforms
 * and pillars beat the brand's own average (measured post insights only).
 */
export function ContentPerformanceSection({ brandId }: { brandId: string | null }) {
  const t = useT();
  const locale = useLocale();
  const [groupBy, setGroupBy] = useState<PerformanceGroupBy>('product');
  const [days, setDays] = useState<PerformanceDays>(30);
  const [data, setData] = useState<ContentPerformance | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorKind | null>(null);
  const [reload, setReload] = useState(0);
  const nf = useMemo(() => numberFormat(locale), [locale]);
  const compact = useMemo(
    () => numberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }),
    [locale],
  );

  useEffect(() => {
    if (!brandId) {
      setData(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchContentPerformance(brandId, { groupBy, days }, controller.signal)
      .then((res) => setData(res.data))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorKindOf(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [brandId, groupBy, days, reload]);

  const formatLabel = (f: string | null | undefined) =>
    f ? (isContentFormatKey(f) ? t('analytics.performance.format.' + f) : f) : '—';
  const channelLabel = (ch: string | null | undefined) =>
    ch ? t('preview.network.' + resolveNetwork(ch)) : '—';
  const groupLabel = (g: PerformanceGroupRow) => {
    if (groupBy === 'format') return formatLabel(g.key);
    if (groupBy === 'platform') return channelLabel(g.key);
    if (groupBy === 'pillar') return (locale === 'ar' ? g.label_ar : g.label_en) || g.label;
    return g.label;
  };

  const base = data?.baseline;
  const empty = !loading && !error && data != null && data.baseline.total_posts === 0;
  const maxReach = Math.max(1, ...(data?.groups ?? []).map((g) => g.total_reach));

  return (
    <section
      className="oma-pa-card oma-perf"
      aria-labelledby="content-performance-title"
      data-testid="content-performance"
    >
      <header className="oma-pa-card__head oma-perf__head">
        <div>
          <h2 id="content-performance-title" className="oma-pa-card__title">
            {t('analytics.performance.title')}
          </h2>
          <p className="oma-pa-muted oma-perf__hint">{t('analytics.performance.hint')}</p>
        </div>
        <div className="oma-perf__tools">
          <div
            className="oma-pa-seg oma-perf__seg"
            role="group"
            aria-label={t('analytics.performance.groupBy')}
          >
            {GROUP_BYS.map((g) => (
              <button
                key={g}
                type="button"
                data-active={groupBy === g ? 'true' : 'false'}
                aria-pressed={groupBy === g}
                onClick={() => setGroupBy(g)}
                data-testid={'performance-group-' + g}
              >
                {t('analytics.performance.groupBy.' + g)}
              </button>
            ))}
          </div>
          <div
            className="oma-pa-seg oma-perf__seg"
            role="group"
            aria-label={t('analytics.performance.period')}
          >
            {DAYS.map((d) => (
              <button
                key={d}
                type="button"
                data-active={days === d ? 'true' : 'false'}
                aria-pressed={days === d}
                onClick={() => setDays(d)}
              >
                {t('analytics.performance.days.' + d)}
              </button>
            ))}
          </div>
        </div>
      </header>

      {!brandId ? (
        <p className="oma-pa-empty" role="status">
          {t('analytics.performance.pickBrand')}
        </p>
      ) : error ? (
        <ErrorState
          compact
          standalone={false}
          kind={error}
          onRetry={() => setReload((n) => n + 1)}
        />
      ) : !data && loading ? (
        <div className="oma-perf__skeleton" aria-busy="true" role="status">
          <span className="oma-sr-only">{t('analytics.performance.loading')}</span>
          <div />
          <div />
          <div />
        </div>
      ) : empty ? (
        <div className="oma-pa-empty oma-perf__empty" role="status" data-testid="performance-empty">
          <strong>{t('analytics.performance.empty.title')}</strong>
          <p>{t('analytics.performance.empty.body')}</p>
        </div>
      ) : data && base ? (
        <div className="oma-perf__body" data-loading={loading ? 'true' : 'false'}>
          <dl className="oma-perf__cards">
            <div className="oma-perf__card">
              <dt>{t('analytics.performance.card.posts')}</dt>
              <dd className="oma-ltr">{nf.format(base.total_posts)}</dd>
            </div>
            <div className="oma-perf__card">
              <dt>{t('analytics.performance.card.reach')}</dt>
              <dd className="oma-ltr">{compact.format(base.total_reach)}</dd>
            </div>
            <div className="oma-perf__card">
              <dt>{t('analytics.performance.card.engagements')}</dt>
              <dd className="oma-ltr">{compact.format(base.total_engagements)}</dd>
            </div>
            <div className="oma-perf__card">
              <dt>{t('analytics.performance.card.avgEr')}</dt>
              <dd className="oma-ltr">{formatEngagementRate(base.avg_engagement_rate, locale)}</dd>
            </div>
          </dl>

          {data.top_combos.length ? (
            <div className="oma-perf__combos" aria-labelledby="perf-combos-title">
              <h3 id="perf-combos-title" className="oma-perf__subtitle">
                {t('analytics.performance.combos.title')}
              </h3>
              <ul className="oma-perf__combo-list" data-testid="performance-combos">
                {data.top_combos.map((c) => (
                  <li key={c.product_id + c.content_type} className="oma-perf__combo">
                    <strong className="oma-perf__combo-name" title={c.product_name}>
                      {c.product_name}
                    </strong>
                    <span className="oma-perf__combo-meta">
                      <span className="oma-pa-chip">{formatLabel(c.content_type)}</span>
                      <span className="oma-ltr">
                        {formatEngagementRate(c.avg_engagement_rate, locale)}
                      </span>
                      <LiftBadge pct={c.vs_brand_avg_pct} t={t} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.groups.length ? (
            <ol className="oma-perf__list" data-testid="performance-groups">
              {data.groups.map((g, i) => (
                <li key={g.key} className="oma-perf__row">
                  <span className="oma-perf__rank oma-ltr" aria-hidden="true">
                    {i + 1}
                  </span>
                  <div className="oma-perf__main">
                    <div className="oma-perf__line">
                      <strong className="oma-perf__name" title={groupLabel(g)}>
                        {groupLabel(g)}
                      </strong>
                      <LiftBadge pct={g.vs_brand_avg_pct} t={t} />
                    </div>
                    <div
                      className="oma-perf__bar"
                      aria-hidden="true"
                      style={{ inlineSize: Math.max(4, (g.total_reach / maxReach) * 100) + '%' }}
                    />
                    <dl className="oma-perf__stats">
                      <div>
                        <dt>{t('analytics.performance.col.posts')}</dt>
                        <dd className="oma-ltr">{nf.format(g.posts_count)}</dd>
                      </div>
                      <div>
                        <dt>{t('analytics.performance.col.reach')}</dt>
                        <dd className="oma-ltr">{compact.format(g.total_reach)}</dd>
                      </div>
                      <div>
                        <dt>{t('analytics.performance.col.engagements')}</dt>
                        <dd className="oma-ltr">{compact.format(g.total_engagements)}</dd>
                      </div>
                      <div>
                        <dt>{t('analytics.performance.col.er')}</dt>
                        <dd className="oma-ltr">
                          {formatEngagementRate(g.avg_engagement_rate, locale)}
                        </dd>
                      </div>
                      {groupBy !== 'format' && g.best_format ? (
                        <div>
                          <dt>{t('analytics.performance.col.bestFormat')}</dt>
                          <dd>{formatLabel(g.best_format)}</dd>
                        </div>
                      ) : null}
                      {groupBy !== 'platform' && g.best_channel ? (
                        <div>
                          <dt>{t('analytics.performance.col.bestChannel')}</dt>
                          <dd>{channelLabel(g.best_channel)}</dd>
                        </div>
                      ) : null}
                    </dl>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="oma-pa-empty" role="status">
              {t('analytics.performance.noGroups.' + groupBy)}
            </p>
          )}
          {data.metrics_coverage && data.metrics_coverage.published_posts > 0 ? (
            <MetricsCoverageNote coverage={data.metrics_coverage} locale={locale} t={t} />
          ) : null}
          {data.unattributed_posts > 0 && data.groups.length ? (
            <p className="oma-pa-muted oma-perf__note">
              {t('analytics.performance.unattributed').replace(
                '{count}',
                nf.format(data.unattributed_posts),
              )}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function MetricsCoverageNote({
  coverage,
  locale,
  t,
}: {
  coverage: MetricsCoverage;
  locale: string;
  t: (key: string) => string;
}) {
  const nf = new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en');
  const when = coverage.last_fetched_at
    ? new Date(coverage.last_fetched_at).toLocaleString(locale === 'ar' ? 'ar' : 'en', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : t('analytics.performance.coverage.never');
  const warnings: string[] = [];
  if (coverage.needs_reconnect > 0) {
    warnings.push(
      t('analytics.performance.coverage.reconnect').replace(
        '{count}',
        nf.format(coverage.needs_reconnect),
      ),
    );
  }
  if (coverage.failing > 0) {
    warnings.push(
      t('analytics.performance.coverage.failing').replace('{count}', nf.format(coverage.failing)),
    );
  }
  if (coverage.overdue > 0) {
    warnings.push(
      t('analytics.performance.coverage.overdue').replace('{count}', nf.format(coverage.overdue)),
    );
  }
  return (
    <div className="oma-perf__coverage" data-testid="performance-metrics-coverage">
      <p className="oma-pa-muted oma-perf__note">
        {t('analytics.performance.coverage.summary')
          .replace('{tracked}', nf.format(coverage.tracked))
          .replace('{total}', nf.format(coverage.published_posts))
          .replace('{time}', when)}
      </p>
      {warnings.map((w) => (
        <p key={w} className="oma-perf__note oma-perf__note--warn" role="status">
          {w}
        </p>
      ))}
    </div>
  );
}
