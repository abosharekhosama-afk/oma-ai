'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Button, Input, OmaSelect } from '@oma/ui/controls';
import {
  ADS_PLATFORMS,
  ADS_STATUSES,
  formatAdsCtr,
  formatAdsDate,
  formatAdsMoney,
  formatAdsNumber,
  formatAdsRatio,
  listAdsCampaigns,
  type AdsCampaign,
  type AdsListResponse,
} from '../../../../lib/ads-api';
import { listScopedBrands, type ApiBrandListItem } from '../../../../lib/campaign-api';
import { useLocale, useT } from '../../../../lib/use-locale';
import { EmptyState, ErrorState } from '../../../../components/ui/empty-state';
import { PageSkeleton } from '../../../../components/ui/page-skeleton';
import {
  AdsBadges,
  AdsBlockedBanner,
  AdsCampaignActions,
} from '../../../../components/ads/ads-shared';
import { AdsCreateWizard } from '../../../../components/ads/ads-create-wizard';

export default function AdsPage() {
  const t = useT();
  const locale = useLocale();
  const searchParams = useSearchParams();
  const [data, setData] = useState<AdsListResponse | null>(null);
  const [brands, setBrands] = useState<ApiBrandListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [brandId, setBrandId] = useState('');
  const [status, setStatus] = useState('');
  const [platform, setPlatform] = useState('');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [blocked, setBlocked] = useState<AdsCampaign | null>(null);
  const reqId = useRef(0);
  const prefillHandled = useRef(false);

  const prefill = useMemo(
    () => ({
      brandId: searchParams.get('brand_id') ?? undefined,
      contentItemId: searchParams.get('content_item_id') ?? undefined,
      title: searchParams.get('title') ?? undefined,
    }),
    [searchParams],
  );

  useEffect(() => {
    if (prefillHandled.current) return;
    if (searchParams.get('create') === '1') {
      prefillHandled.current = true;
      setWizardOpen(true);
    }
  }, [searchParams]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await listAdsCampaigns({
        brandId: brandId || undefined,
        status: status || undefined,
        platform: platform || undefined,
        q: q.trim() || undefined,
      });
      if (reqId.current === id) setData(res);
    } catch (err) {
      if (reqId.current === id) {
        setError(err instanceof Error && err.message ? err.message : t('ads.loadError'));
      }
    } finally {
      if (reqId.current === id) setLoading(false);
    }
  }, [brandId, status, platform, q, t]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), q ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, q]);

  useEffect(() => {
    listScopedBrands()
      .then(setBrands)
      .catch(() => setBrands([]));
  }, []);

  function handleChanged(next: AdsCampaign) {
    setData((prev) => {
      if (!prev) return prev;
      const exists = prev.data.some((c) => c.id === next.id);
      return {
        ...prev,
        data: exists ? prev.data.map((c) => (c.id === next.id ? next : c)) : [next, ...prev.data],
      };
    });
    // Summary/plan counts move with lifecycle changes; refresh quietly.
    void load();
  }

  const summary = data?.summary;
  const plan = data?.plan;
  const campaigns = data?.data ?? [];
  const filtered = Boolean(q.trim() || brandId || status || platform);
  const currency = campaigns[0]?.currency ?? 'USD';
  const kpis = summary
    ? [
        { label: t('ads.kpi.campaigns'), value: formatAdsNumber(summary.campaigns, locale) },
        { label: t('ads.kpi.active'), value: formatAdsNumber(summary.active, locale) },
        { label: t('ads.kpi.spend'), value: formatAdsMoney(summary.spend, currency, locale) },
        { label: t('ads.kpi.impressions'), value: formatAdsNumber(summary.impressions, locale) },
        { label: t('ads.kpi.clicks'), value: formatAdsNumber(summary.clicks, locale) },
        { label: t('ads.kpi.conversions'), value: formatAdsNumber(summary.conversions, locale) },
        { label: t('ads.kpi.ctr'), value: formatAdsCtr(summary.ctr, locale) },
        { label: t('ads.kpi.cpc'), value: formatAdsMoney(summary.cpc, currency, locale) },
        { label: t('ads.kpi.roas'), value: formatAdsRatio(summary.roas, locale) },
      ]
    : [];

  return (
    <div className="oma-ads" data-testid="ads-page">
      <header className="oma-ads__head">
        <div>
          <h1 className="oma-ads__title">{t('ads.title')}</h1>
          <p className="oma-ads__subtitle">{t('ads.subtitle')}</p>
          {plan ? (
            <p className="oma-ads__plan-note">
              {plan.active_limit == null
                ? t('ads.plan.unlimited')
                    .replace('{active}', String(summary?.active ?? 0))
                    .replace('{plan}', plan.plan_code)
                : t('ads.plan.usage')
                    .replace('{active}', String(summary?.active ?? 0))
                    .replace('{limit}', String(plan.active_limit))
                    .replace('{plan}', plan.plan_code)}
            </p>
          ) : null}
        </div>
        <div className="oma-ads__head-actions">
          <button type="button" className="oma-ads__btn" onClick={() => void load()}>
            {t('ads.action.refresh')}
          </button>
          <Button
            type="primary"
            disabled={plan ? !plan.ads_enabled : false}
            onClick={() => setWizardOpen(true)}
          >
            {t('ads.create')}
          </Button>
        </div>
      </header>

      {plan && !plan.ads_enabled ? (
        <div className="oma-ads__banner" data-tone="warning" role="alert">
          <div>
            <h2>{t('ads.plan.gateTitle')}</h2>
            <p>{t('ads.plan.gateBody')}</p>
          </div>
          <div className="oma-ads__banner-actions">
            <Link className="oma-ads__btn" data-primary="true" href="/app/billing">
              {t('ads.action.upgradePlan')}
            </Link>
          </div>
        </div>
      ) : null}

      {blocked ? (
        <AdsBlockedBanner
          campaign={blocked}
          onDismiss={() => setBlocked(null)}
          onChanged={handleChanged}
        />
      ) : null}

      {kpis.length ? (
        <section className="oma-ads__kpis" aria-label={t('ads.title')}>
          {kpis.map((kpi) => (
            <div key={kpi.label} className="oma-ads__kpi">
              <div className="oma-ads__kpi-label">{kpi.label}</div>
              <div className="oma-ads__kpi-value">{kpi.value}</div>
            </div>
          ))}
        </section>
      ) : null}

      <div className="oma-ads__filters">
        <span className="oma-ads__search">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('ads.searchPlaceholder')}
            aria-label={t('ads.searchPlaceholder')}
          />
        </span>
        <span className="oma-ads__filter">
          <OmaSelect
            value={brandId}
            onChange={setBrandId}
            options={[
              { value: '', label: t('ads.filter.allBrands') },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
        </span>
        <span className="oma-ads__filter">
          <OmaSelect
            value={status}
            onChange={setStatus}
            options={[
              { value: '', label: t('ads.filter.allStatuses') },
              ...ADS_STATUSES.map((s) => ({ value: s, label: t(`ads.status.${s}`) })),
            ]}
          />
        </span>
        <span className="oma-ads__filter">
          <OmaSelect
            value={platform}
            onChange={setPlatform}
            options={[
              { value: '', label: t('ads.filter.allPlatforms') },
              ...ADS_PLATFORMS.map((p) => ({ value: p, label: t(`ads.platform.${p}`) })),
            ]}
          />
        </span>
      </div>

      {loading && !data ? (
        <PageSkeleton rows={6} />
      ) : error ? (
        <ErrorState
          title={t('ads.loadError')}
          body={error}
          action={
            <button type="button" className="oma-ads__btn" onClick={() => void load()}>
              {t('ads.action.refresh')}
            </button>
          }
        />
      ) : campaigns.length === 0 ? (
        <EmptyState
          title={filtered ? t('ads.empty.filteredTitle') : t('ads.empty.title')}
          body={filtered ? t('ads.empty.filteredBody') : t('ads.empty.body')}
          action={
            !filtered && plan?.ads_enabled !== false ? (
              <Button type="primary" onClick={() => setWizardOpen(true)}>
                {t('ads.create')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="oma-ads__card">
          <div className="oma-ads__table-wrap">
            <table className="oma-ads__table">
              <thead>
                <tr>
                  <th>{t('ads.col.name')}</th>
                  <th>{t('ads.col.status')}</th>
                  <th>{t('ads.col.budget')}</th>
                  <th>{t('ads.col.spend')}</th>
                  <th>{t('ads.col.results')}</th>
                  <th>{t('ads.col.dates')}</th>
                  <th>{t('ads.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((campaign) => (
                  <tr key={campaign.id}>
                    <td>
                      <Link className="oma-ads__name" href={`/app/ads/${campaign.id}`}>
                        {campaign.name}
                      </Link>
                      <div className="oma-ads__sub">
                        {campaign.brand_name ?? ''}
                        {campaign.brand_name ? ' · ' : ''}
                        {t(`ads.objective.${campaign.objective}`)}
                      </div>
                      {campaign.blocked_reason ? (
                        <div className="oma-ads__sub">
                          {t('ads.blocked.reason').replace('{reason}', campaign.blocked_reason)}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <AdsBadges campaign={campaign} />
                    </td>
                    <td className="oma-ads__num">
                      {formatAdsMoney(campaign.budget_total, campaign.currency, locale)}
                      {campaign.budget_daily != null ? (
                        <div className="oma-ads__sub">
                          {formatAdsMoney(campaign.budget_daily, campaign.currency, locale)} /{' '}
                          {t('ads.field.budgetDaily')}
                        </div>
                      ) : null}
                    </td>
                    <td className="oma-ads__num">
                      {formatAdsMoney(campaign.metrics_summary?.spend, campaign.currency, locale)}
                    </td>
                    <td className="oma-ads__num">
                      {formatAdsNumber(campaign.metrics_summary?.impressions, locale)}{' '}
                      {t('ads.kpi.impressions')}
                      <div className="oma-ads__sub">
                        {formatAdsNumber(campaign.metrics_summary?.clicks, locale)}{' '}
                        {t('ads.kpi.clicks')} ·{' '}
                        {formatAdsNumber(campaign.metrics_summary?.conversions, locale)}{' '}
                        {t('ads.kpi.conversions')}
                      </div>
                    </td>
                    <td className="oma-ads__num">
                      {formatAdsDate(campaign.start_date, locale)}
                      <div className="oma-ads__sub">{formatAdsDate(campaign.end_date, locale)}</div>
                    </td>
                    <td>
                      <AdsCampaignActions
                        campaign={campaign}
                        onChanged={handleChanged}
                        onBlocked={setBlocked}
                        showDetailsLink
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AdsCreateWizard
        open={wizardOpen}
        prefill={prefill}
        onClose={() => setWizardOpen(false)}
        onCreated={handleChanged}
      />
    </div>
  );
}
