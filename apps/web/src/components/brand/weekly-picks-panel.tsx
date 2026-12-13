'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, SelectField } from '@oma/ui/controls';
import { getApiError, isPermissionDenied } from '../../lib/brand-api';
import { formatProductPrice } from '../../lib/product-media';
import { useLocale, useT } from '../../lib/use-locale';
import {
  fetchWeeklyPicks,
  generateWeeklyPicks,
  updateWeeklyPick,
  visibleReasons,
  type WeeklyPick,
  type WeeklyPickAction,
  type WeeklyPicksData,
  type WeeklyPickProduct,
} from '../../lib/weekly-picks';

const AUTO_SWAP = '__auto__';

function ProductThumb({ product }: { product: WeeklyPickProduct }) {
  if (!product.thumbnail_url) {
    return (
      <span className="oma-weekly-picks__thumb is-empty" aria-hidden="true">
        {product.name.trim().slice(0, 1).toUpperCase() || '•'}
      </span>
    );
  }
  return (
    <img
      className="oma-weekly-picks__thumb"
      src={product.thumbnail_url}
      alt=""
      loading="lazy"
      decoding="async"
      width={64}
      height={64}
    />
  );
}

/** "This week's picks": deterministic scored products the weekly plan prefers (phase 1). */
export function WeeklyPicksPanel({ brandId }: { brandId: string }) {
  const t = useT();
  const locale = useLocale();
  const isAr = locale === 'ar';
  const [data, setData] = useState<WeeklyPicksData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [swapFor, setSwapFor] = useState<string | null>(null);
  const [swapTarget, setSwapTarget] = useState<string>(AUTO_SWAP);
  const [showDismissed, setShowDismissed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetchWeeklyPicks(brandId, controller.signal)
      .then((res) => setData(res.data))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isPermissionDenied(err)) setHidden(true);
        else setError(getApiError(err).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [brandId]);

  const run = useCallback(async (key: string, fn: () => Promise<{ data: WeeklyPicksData }>) => {
    setBusy(key);
    setError(null);
    try {
      const res = await fn();
      setData(res.data);
      return true;
    } catch (err) {
      setError(getApiError(err).message);
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  const act = (pick: WeeklyPick, action: WeeklyPickAction, target?: string) =>
    run(`${pick.id}:${action}`, () => updateWeeklyPick(brandId, pick.id, action, target));

  if (hidden) return null;

  const priceOf = (p: WeeklyPickProduct) =>
    formatProductPrice(p.price_amount, p.price_currency, locale);
  const compareOf = (p: WeeklyPickProduct) =>
    p.discount_pct != null
      ? formatProductPrice(p.compare_at_price, p.price_currency, locale)
      : null;

  const picks = data?.picks ?? [];
  const dismissed = data?.dismissed ?? [];
  const alternatives = data?.alternatives ?? [];

  return (
    <section
      className="oma-plx-listening-card oma-weekly-picks"
      aria-labelledby="weekly-picks-title"
      data-testid="weekly-picks-panel"
    >
      <header className="oma-weekly-picks__head">
        <div className="oma-weekly-picks__intro">
          <h2 id="weekly-picks-title" className="oma-weekly-picks__title">
            {t('brand.weeklyPicks.title')}
          </h2>
          <p className="oma-muted oma-weekly-picks__hint">{t('brand.weeklyPicks.hint')}</p>
          {data ? (
            <p className="oma-muted oma-weekly-picks__meta">
              {t('brand.weeklyPicks.weekOf').replace('{date}', data.week_start)}
              {' · '}
              {t('brand.weeklyPicks.candidates').replace('{count}', String(data.candidates_count))}
              {data.search_signal ? ' · ' + t('brand.weeklyPicks.searchSignalOn') : ''}
              {data.market_trend_signal ? ' · ' + t('brand.weeklyPicks.marketTrendOn') : ''}
              {data.audience_signal ? ' · ' + t('brand.weeklyPicks.audienceOn') : ''}
              {data.category_trend_signal ? ' · ' + t('brand.weeklyPicks.trendRisingOn') : ''}
              {data.performance_signal ? ' · ' + t('brand.weeklyPicks.performanceOn') : ''}
              {data.store_trend_products
                ? ' · ' +
                  t('brand.weeklyPicks.storeTrendCount').replace(
                    '{count}',
                    String(data.store_trend_products),
                  )
                : ''}
            </p>
          ) : null}
        </div>
        <Button
          type={data?.generated ? 'default' : 'primary'}
          loading={busy === 'generate'}
          disabled={Boolean(busy) || loading || (data != null && data.candidates_count === 0)}
          onClick={() => void run('generate', () => generateWeeklyPicks(brandId))}
          data-testid="weekly-picks-generate"
        >
          {data?.generated ? t('brand.weeklyPicks.refresh') : t('brand.weeklyPicks.generate')}
        </Button>
      </header>

      {error ? (
        <div className="oma-banner oma-banner-danger" role="alert">
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <p className="oma-muted" role="status">
          {t('brand.weeklyPicks.loading')}
        </p>
      ) : !data?.generated ? (
        <p className="oma-muted oma-weekly-picks__empty" role="status">
          {data && data.candidates_count === 0
            ? t('brand.weeklyPicks.noCandidates')
            : t('brand.weeklyPicks.empty')}
        </p>
      ) : (
        <ol className="oma-weekly-picks__list" data-testid="weekly-picks-list">
          {picks.map((pick) => {
            const p = pick.product;
            const price = priceOf(p);
            const compare = compareOf(p);
            const swapping = swapFor === pick.id;
            return (
              <li
                key={pick.id}
                className={`oma-weekly-picks__item${pick.pinned ? ' is-pinned' : ''}`}
                data-testid="weekly-pick"
              >
                <ProductThumb product={p} />
                <div className="oma-weekly-picks__body">
                  <div className="oma-weekly-picks__row">
                    <strong className="oma-weekly-picks__name" title={p.name}>
                      {p.name}
                    </strong>
                    <span
                      className="oma-weekly-picks__score oma-ltr"
                      title={t('brand.weeklyPicks.score')}
                    >
                      {Math.round(pick.score)}
                    </span>
                  </div>
                  <div className="oma-weekly-picks__facts">
                    {price ? <span className="oma-ltr">{price}</span> : null}
                    {compare ? <s className="oma-muted oma-ltr">{compare}</s> : null}
                    {p.discount_pct != null ? (
                      <span className="oma-weekly-picks__tag is-success">−{p.discount_pct}%</span>
                    ) : null}
                    {p.stock === 'out_of_stock' ? (
                      <span className="oma-weekly-picks__tag is-danger">
                        {t('brand.weeklyPicks.outOfStock')}
                      </span>
                    ) : null}
                    {pick.pinned ? (
                      <span className="oma-weekly-picks__tag is-info">
                        {t('brand.weeklyPicks.pinned')}
                      </span>
                    ) : null}
                    {pick.recommended_format ? (
                      <span
                        className="oma-weekly-picks__tag is-format"
                        data-testid="weekly-pick-format"
                        title={t('brand.weeklyPicks.recommendedFormatHint')}
                      >
                        {t('brand.weeklyPicks.recommendedFormat').replace(
                          '{format}',
                          t('analytics.performance.format.' + pick.recommended_format),
                        )}
                      </span>
                    ) : null}
                    {pick.status === 'USED' ? (
                      <span className="oma-weekly-picks__tag">{t('brand.weeklyPicks.used')}</span>
                    ) : null}
                  </div>
                  <ul className="oma-weekly-picks__reasons" aria-label={t('brand.weeklyPicks.why')}>
                    {visibleReasons(pick.reasons).map((r) => (
                      <li key={r.code} className={r.weight < 0 ? 'is-negative' : undefined}>
                        {isAr ? r.label.ar : r.label.en}
                      </li>
                    ))}
                  </ul>
                  <div className="oma-weekly-picks__actions">
                    <Button
                      size="small"
                      type="text"
                      loading={busy === `${pick.id}:${pick.pinned ? 'unpin' : 'pin'}`}
                      disabled={Boolean(busy)}
                      aria-pressed={pick.pinned}
                      onClick={() => void act(pick, pick.pinned ? 'unpin' : 'pin')}
                      data-testid="weekly-pick-pin"
                    >
                      {pick.pinned ? t('brand.weeklyPicks.unpin') : t('brand.weeklyPicks.pin')}
                    </Button>
                    <Button
                      size="small"
                      type="text"
                      disabled={Boolean(busy)}
                      aria-expanded={swapping}
                      onClick={() => {
                        setSwapFor(swapping ? null : pick.id);
                        setSwapTarget(AUTO_SWAP);
                      }}
                      data-testid="weekly-pick-swap"
                    >
                      {t('brand.weeklyPicks.swap')}
                    </Button>
                    <Button
                      size="small"
                      type="text"
                      danger
                      loading={busy === `${pick.id}:dismiss`}
                      disabled={Boolean(busy)}
                      onClick={() => void act(pick, 'dismiss')}
                    >
                      {t('brand.weeklyPicks.dismiss')}
                    </Button>
                  </div>
                  {swapping ? (
                    <div className="oma-weekly-picks__swap">
                      <SelectField
                        value={swapTarget}
                        aria-label={t('brand.weeklyPicks.swapWith')}
                        onChange={(e) => setSwapTarget(e.target.value)}
                      >
                        <option value={AUTO_SWAP}>{t('brand.weeklyPicks.swapAuto')}</option>
                        {alternatives.map((alt) => (
                          <option key={alt.brand_product_id} value={alt.brand_product_id}>
                            {alt.product.name} · {Math.round(alt.score)}
                          </option>
                        ))}
                      </SelectField>
                      <Button
                        size="small"
                        type="primary"
                        loading={busy === `${pick.id}:swap`}
                        disabled={Boolean(busy)}
                        onClick={() =>
                          void act(
                            pick,
                            'swap',
                            swapTarget === AUTO_SWAP ? undefined : swapTarget,
                          ).then((ok) => {
                            if (ok) setSwapFor(null);
                          })
                        }
                      >
                        {t('brand.weeklyPicks.swapConfirm')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {dismissed.length ? (
        <div className="oma-weekly-picks__dismissed">
          <Button
            size="small"
            type="link"
            aria-expanded={showDismissed}
            onClick={() => setShowDismissed((v) => !v)}
          >
            {t('brand.weeklyPicks.dismissedToggle').replace('{count}', String(dismissed.length))}
          </Button>
          {showDismissed ? (
            <ul>
              {dismissed.map((pick) => (
                <li key={pick.id}>
                  <span title={pick.product.name}>{pick.product.name}</span>
                  <Button
                    size="small"
                    type="text"
                    loading={busy === `${pick.id}:restore`}
                    disabled={Boolean(busy)}
                    onClick={() => void act(pick, 'restore')}
                  >
                    {t('brand.weeklyPicks.restore')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
