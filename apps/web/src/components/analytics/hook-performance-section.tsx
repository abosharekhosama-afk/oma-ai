'use client';
import { useEffect, useMemo, useState } from 'react';
import { resolveNetwork } from '../content/post-preview-model';
import { ErrorState, errorKindOf, type ErrorKind } from '../ui/error-state';
import {
  ctaLabel,
  fetchBrandAbTests,
  fetchHookStats,
  hookLabel,
  scoreLift,
  type AbTestView,
  type HookStatApiRow,
  type HookStatScope,
  type HookStatsResponse,
} from '../../lib/content-hooks';
import { formatLift, liftTone } from '../../lib/content-performance';
import { useLocale, useT } from '../../lib/use-locale';

function Rows({
  rows,
  best,
  label,
  t,
}: {
  rows: HookStatApiRow[];
  best: HookStatApiRow | null;
  label: (k: string) => string;
  t: (k: string) => string;
}) {
  const max = Math.max(100, ...rows.map((r) => r.avg_score));
  if (!rows.length) return <p className="oma-pa-muted">{t('analytics.hooks.noRows')}</p>;
  return (
    <ul className="oma-hooks__list">
      {rows.map((r) => {
        const lift = scoreLift(r.avg_score);
        return (
          <li
            key={r.key}
            className="oma-hooks__row"
            data-best={best?.key === r.key ? 'true' : 'false'}
          >
            <div className="oma-hooks__line">
              <strong>{label(r.key)}</strong>
              {best?.key === r.key ? (
                <span className="oma-pa-chip" data-testid="hook-best">
                  {t('analytics.hooks.best')}
                </span>
              ) : null}
              <span className="oma-perf__lift oma-ltr" data-tone={liftTone(lift)}>
                {formatLift(lift) ?? '—'}
              </span>
            </div>
            <div
              className="oma-perf__bar"
              aria-hidden="true"
              style={{ inlineSize: Math.max(4, (r.avg_score / max) * 100) + '%' }}
            />
            <span className="oma-pa-muted oma-ltr">
              {t('analytics.hooks.col.score')} {Math.round(r.avg_score)} · {r.posts}{' '}
              {t('analytics.hooks.col.posts')}
              {r.ab_tests ? ' · A/B ' + r.ab_wins + '/' + r.ab_tests : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Content phase 3: which hook / CTA types earn the best D7 score, per platform. */
export function HookPerformanceSection({ brandId }: { brandId: string | null }) {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<HookStatsResponse | null>(null);
  const [platform, setPlatform] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorKind | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!brandId) {
      setData(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchHookStats(brandId, 90, controller.signal)
      .then((res) => setData(res.data))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorKindOf(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [brandId, reload]);

  const scope: HookStatScope | null = useMemo(() => {
    if (!data) return null;
    return platform === 'all'
      ? data.overall
      : (data.platforms.find((p) => p.platform === platform) ?? data.overall);
  }, [data, platform]);
  const empty = !loading && !error && data != null && data.tagged_posts === 0;

  return (
    <section
      className="oma-pa-card oma-perf oma-hooks"
      aria-labelledby="hook-performance-title"
      data-testid="hook-performance"
    >
      <header className="oma-pa-card__head oma-perf__head">
        <div>
          <h2 id="hook-performance-title" className="oma-pa-card__title">
            {t('analytics.hooks.title')}
          </h2>
          <p className="oma-pa-muted oma-perf__hint">{t('analytics.hooks.hint')}</p>
        </div>
        {data && data.platforms.length ? (
          <div
            className="oma-pa-seg oma-perf__seg"
            role="group"
            aria-label={t('analytics.hooks.platform')}
          >
            {['all', ...data.platforms.map((p) => p.platform ?? '')].map((p) => (
              <button
                key={p}
                type="button"
                data-active={platform === p ? 'true' : 'false'}
                aria-pressed={platform === p}
                onClick={() => setPlatform(p)}
              >
                {p === 'all' ? t('analytics.hooks.all') : t('preview.network.' + resolveNetwork(p))}
              </button>
            ))}
          </div>
        ) : null}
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
        </div>
      ) : empty ? (
        <div className="oma-pa-empty" role="status" data-testid="hook-empty">
          <strong>{t('analytics.hooks.empty.title')}</strong>
          <p>{t('analytics.hooks.empty.body')}</p>
        </div>
      ) : data && scope ? (
        <div className="oma-hooks__body">
          <p className="oma-pa-muted">
            {t('analytics.hooks.coverage')
              .replace('{tagged}', String(data.tagged_posts))
              .replace('{scored}', String(data.scored_posts))
              .replace('{n}', String(data.winner_rule.min_posts))}
          </p>
          <div className="oma-hooks__cols">
            <div>
              <h3 className="oma-perf__subtitle">{t('analytics.hooks.hookTitle')}</h3>
              <Rows
                rows={scope.hooks}
                best={scope.best_hook}
                label={(k) => hookLabel(k, locale)}
                t={t}
              />
            </div>
            <div>
              <h3 className="oma-perf__subtitle">{t('analytics.hooks.ctaTitle')}</h3>
              <Rows
                rows={scope.ctas}
                best={scope.best_cta}
                label={(k) => ctaLabel(k, locale)}
                t={t}
              />
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

const STATUS_TONE: Record<string, string> = {
  RUNNING: 'info',
  DECIDED: 'success',
  TIE: 'warning',
  NO_DATA: 'muted',
};

/** Small "A/B tests" list: hooks pitted against each other and who won. */
export function AbTestsList({ brandId }: { brandId: string | null }) {
  const t = useT();
  const locale = useLocale();
  const [rows, setRows] = useState<AbTestView[] | null>(null);
  const [error, setError] = useState<ErrorKind | null>(null);

  useEffect(() => {
    if (!brandId) {
      setRows(null);
      return;
    }
    const controller = new AbortController();
    setError(null);
    fetchBrandAbTests(brandId, controller.signal)
      .then((res) => setRows(res.data))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorKindOf(err));
      });
    return () => controller.abort();
  }, [brandId]);

  if (!brandId || error || !rows) return null;
  return (
    <section className="oma-pa-card oma-ab" aria-labelledby="ab-tests-title" data-testid="ab-tests">
      <header className="oma-pa-card__head">
        <h2 id="ab-tests-title" className="oma-pa-card__title">
          {t('analytics.ab.title')}
        </h2>
      </header>
      {!rows.length ? (
        <p className="oma-pa-muted" data-testid="ab-empty">
          {t('analytics.ab.empty')}
        </p>
      ) : (
        <ul className="oma-ab__list">
          {rows.map((g) => (
            <li
              key={g.id}
              className="oma-ab__row"
              data-status={g.status}
              data-tone={STATUS_TONE[g.status] ?? 'muted'}
            >
              <span className="oma-pa-chip">{t('analytics.ab.status.' + g.status)}</span>
              {g.variants.map((v) => (
                <span
                  key={v.label}
                  className="oma-ab__variant"
                  data-winner={g.winner_label === v.label ? 'true' : 'false'}
                >
                  <strong>{v.label}</strong> {hookLabel(v.hook_type, locale)}
                  {' · '}
                  <span className="oma-ltr">{v.score == null ? '—' : Math.round(v.score)}</span>
                </span>
              ))}
              {g.status === 'DECIDED' && g.winner_label ? (
                <span className="oma-ab__winner">
                  {t('analytics.ab.winner').replace('{label}', g.winner_label)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
