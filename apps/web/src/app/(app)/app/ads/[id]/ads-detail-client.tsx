'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button, DateField, Field, Input, OmaSelect } from '@oma/ui/controls';
import {
  adsErrorMessage,
  adsExportCsvPath,
  formatAdsCtr,
  formatAdsDate,
  formatAdsDateTime,
  formatAdsMoney,
  formatAdsNumber,
  formatAdsRatio,
  getAdsCampaign,
  isAdsAccountNotConnected,
  syncAdsCampaignNow,
  syncAdsMetrics,
  updateAdsCampaign,
  type AdsCampaign,
  type AdsDestinationType,
  type AdsDailyMetric,
  type AdsDetailResponse,
} from '../../../../../lib/ads-api';
import { downloadExport } from '../../../../../lib/export-api';
import { useLocale, useT } from '../../../../../lib/use-locale';
import { EmptyState, ErrorState } from '../../../../../components/ui/empty-state';
import { PageSkeleton } from '../../../../../components/ui/page-skeleton';
import { Dialog } from '../../../../../components/ui/dialog';
import { useToast } from '../../../../../components/ui/toast';
import {
  AdsBadges,
  AdsBlockedBanner,
  AdsCampaignActions,
} from '../../../../../components/ads/ads-shared';
import { AdsAiCampaignPanel } from '../../../../../components/ads/ads-ai-campaign-panel';
import { canUseAdsAi } from '../../../../../lib/ads-ai-api';
import { useCapabilities } from '../../../../../lib/use-capabilities';

type ChartMetric = 'spend' | 'impressions' | 'clicks' | 'conversions';
const CHART_METRICS: ChartMetric[] = ['spend', 'impressions', 'clicks', 'conversions'];

function sum(rows: AdsDailyMetric[], key: keyof AdsDailyMetric): number {
  return rows.reduce((acc, row) => acc + (Number(row[key]) || 0), 0);
}

export default function AdsDetailPage({ id }: { id: string }) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const caps = useCapabilities();
  const showAdsAi = !caps.loading && canUseAdsAi(caps.capabilities);
  const [data, setData] = useState<AdsDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<AdsCampaign | null>(null);
  const [metric, setMetric] = useState<ChartMetric>('spend');
  const [syncing, setSyncing] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState({
    name: '',
    budgetTotal: '',
    budgetDaily: '',
    endDate: '',
    destinationUrl: '',
    destinationType: 'url' as AdsDestinationType,
    whatsappNumber: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getAdsCampaign(id));
    } catch (err) {
      setError(adsErrorMessage(err, t, 'ads.loadError'));
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const campaign = data?.data;
  const metrics = useMemo(() => data?.metrics ?? [], [data]);
  const summary = data?.summary ?? campaign?.metrics_summary;

  const compare = useMemo(() => {
    if (metrics.length < 2) return null;
    const mid = Math.floor(metrics.length / 2);
    const first = metrics.slice(0, mid);
    const second = metrics.slice(mid);
    return (['spend', 'impressions', 'clicks', 'conversions'] as const).map((key) => {
      const a = sum(first, key);
      const b = sum(second, key);
      const delta = a === 0 ? null : ((b - a) / a) * 100;
      return { key, a, b, delta };
    });
  }, [metrics]);

  function handleChanged(next: AdsCampaign) {
    setData((prev) => (prev ? { ...prev, data: next } : prev));
    void load();
  }

  async function sync() {
    setSyncing(true);
    try {
      // External/live campaigns sync from the provider; demo campaigns
      // regenerate their labelled simulated metrics.
      if (campaign?.external_campaign_id || campaign?.mode === 'live') {
        setData(await syncAdsCampaignNow(id));
        toast.push(t('ads.toast.syncNowDone'), 'success');
      } else {
        setData(await syncAdsMetrics(id));
        toast.push(t('ads.toast.synced'), 'success');
      }
    } catch (err) {
      if (isAdsAccountNotConnected(err) && campaign) setBlocked(campaign);
      else toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setSyncing(false);
    }
  }

  async function exportCsv() {
    try {
      await downloadExport(adsExportCsvPath(id), `ads-campaign-${id}.csv`);
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    }
  }

  function openEdit() {
    if (!campaign) return;
    setEdit({
      name: campaign.name,
      budgetTotal: String(campaign.budget_total),
      budgetDaily: campaign.budget_daily == null ? '' : String(campaign.budget_daily),
      endDate: campaign.end_date?.slice(0, 10) ?? '',
      destinationUrl: campaign.destination_url ?? '',
      destinationType: campaign.destination_type ?? 'url',
      whatsappNumber: campaign.whatsapp_number ?? '',
    });
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!campaign) return;
    const total = Number(edit.budgetTotal);
    if (!edit.name.trim() || !Number.isFinite(total) || total <= 0) {
      toast.push(t('ads.validation.budgetTotal'), 'danger');
      return;
    }
    setSaving(true);
    try {
      const res = await updateAdsCampaign(id, {
        name: edit.name.trim(),
        budget_total: total,
        ...(edit.budgetDaily !== '' ? { budget_daily: Number(edit.budgetDaily) } : {}),
        ...(edit.endDate ? { end_date: edit.endDate } : {}),
        ...(edit.destinationUrl.trim() ? { destination_url: edit.destinationUrl.trim() } : {}),
        destination_type: edit.destinationType,
        ...(edit.destinationType === 'whatsapp' && edit.whatsappNumber.trim()
          ? { whatsapp_number: edit.whatsappNumber.replace(/[^0-9]/g, '') }
          : {}),
      });
      toast.push(t('ads.toast.updated'), 'success');
      setEditOpen(false);
      handleChanged(res.data);
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="oma-ads">
        <PageSkeleton rows={6} />
      </div>
    );
  }
  if (error || !campaign || !summary) {
    return (
      <div className="oma-ads">
        <ErrorState
          title={t('ads.detail.notFound')}
          body={error ?? undefined}
          action={
            <Link className="oma-ads__btn" href="/app/ads">
              {t('ads.detail.back')}
            </Link>
          }
        />
      </div>
    );
  }

  const kpis = [
    { label: t('ads.kpi.spend'), value: formatAdsMoney(summary.spend, campaign.currency, locale) },
    { label: t('ads.kpi.impressions'), value: formatAdsNumber(summary.impressions, locale) },
    { label: t('ads.kpi.reach'), value: formatAdsNumber(summary.reach, locale) },
    { label: t('ads.kpi.clicks'), value: formatAdsNumber(summary.clicks, locale) },
    { label: t('ads.kpi.ctr'), value: formatAdsCtr(summary.ctr, locale) },
    { label: t('ads.kpi.cpc'), value: formatAdsMoney(summary.cpc, campaign.currency, locale) },
    { label: t('ads.kpi.cpm'), value: formatAdsMoney(summary.cpm, campaign.currency, locale) },
    { label: t('ads.kpi.conversions'), value: formatAdsNumber(summary.conversions, locale) },
    {
      label: t('ads.kpi.revenue'),
      value: formatAdsMoney(summary.revenue, campaign.currency, locale),
    },
    { label: t('ads.kpi.roas'), value: formatAdsRatio(summary.roas, locale) },
  ];

  const chartMax = Math.max(1, ...metrics.map((row) => Number(row[metric]) || 0));
  const chartW = 720;
  const chartH = 180;
  const barSlot = metrics.length ? chartW / metrics.length : chartW;
  const barW = Math.max(2, Math.min(28, barSlot * 0.62));

  return (
    <div className="oma-ads" data-testid="ads-detail-page">
      <Link className="oma-ads__back" href="/app/ads">
        ← {t('ads.detail.back')}
      </Link>
      <header className="oma-ads__head">
        <div>
          <h1 className="oma-ads__title">{campaign.name}</h1>
          <p className="oma-ads__subtitle">
            {campaign.brand_name ?? ''} · {t(`ads.objective.${campaign.objective}`)} ·{' '}
            {formatAdsDate(campaign.start_date, locale)} –{' '}
            {formatAdsDate(campaign.end_date, locale)}
          </p>
          <p>
            <AdsBadges campaign={campaign} />
          </p>
        </div>
        <div className="oma-ads__head-actions">
          <AdsCampaignActions
            campaign={campaign}
            onChanged={handleChanged}
            onBlocked={setBlocked}
          />
          {campaign.status === 'draft' || campaign.status === 'paused' ? (
            <button type="button" className="oma-ads__btn" onClick={openEdit}>
              {t('ads.action.edit')}
            </button>
          ) : null}
          <button
            type="button"
            className="oma-ads__btn"
            disabled={syncing}
            onClick={() => void sync()}
          >
            {campaign.external_campaign_id || campaign.mode === 'live'
              ? t('ads.action.syncNow')
              : t('ads.action.sync')}
          </button>
          <button type="button" className="oma-ads__btn" onClick={() => void exportCsv()}>
            {t('ads.action.exportCsv')}
          </button>
        </div>
      </header>

      {campaign.mode === 'demo' ? (
        <div className="oma-ads__banner" data-tone="demo" role="note">
          <p>
            <strong>{t('ads.mode.demo')}.</strong> {t('ads.demoNotice')}
          </p>
        </div>
      ) : null}
      {campaign.external_campaign_id || metrics.some((row) => row.source === 'platform') ? (
        <div className="oma-ads__banner" data-tone="info" role="note">
          <p>
            <strong>{t('ads.detail.sourcePlatform')}.</strong> {t('ads.origin.' + campaign.origin)}
            {campaign.last_synced_at
              ? ` · ${t('ads.detail.lastSynced')}: ${formatAdsDateTime(campaign.last_synced_at, locale)}`
              : ''}
          </p>
        </div>
      ) : null}
      {campaign.blocked_reason ? (
        <div className="oma-ads__banner" data-tone="warning" role="alert">
          <p>{t('ads.blocked.reason').replace('{reason}', campaign.blocked_reason)}</p>
        </div>
      ) : null}
      {blocked ? (
        <AdsBlockedBanner
          campaign={blocked}
          onDismiss={() => setBlocked(null)}
          onChanged={handleChanged}
        />
      ) : null}

      <section className="oma-ads__kpis">
        {kpis.map((kpi) => (
          <div key={kpi.label} className="oma-ads__kpi">
            <div className="oma-ads__kpi-label">{kpi.label}</div>
            <div className="oma-ads__kpi-value">{kpi.value}</div>
          </div>
        ))}
      </section>

      <section className="oma-ads__card">
        <h2>{t('ads.detail.chart')}</h2>
        {metrics.length === 0 ? (
          <EmptyState title={t('ads.detail.noMetrics')} />
        ) : (
          <>
            <div className="oma-ads__metric-tabs" role="tablist">
              {CHART_METRICS.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={metric === key}
                  className="oma-ads__metric-tab"
                  data-active={metric === key ? 'true' : 'false'}
                  onClick={() => setMetric(key)}
                >
                  {t(`ads.kpi.${key}`)}
                </button>
              ))}
            </div>
            <div dir="ltr">
              <svg
                className="oma-ads__chart"
                viewBox={`0 0 ${chartW} ${chartH + 22}`}
                role="img"
                aria-label={`${t('ads.detail.chart')} — ${t(`ads.kpi.${metric}`)}`}
              >
                <line className="oma-ads__chart-axis" x1={0} x2={chartW} y1={chartH} y2={chartH} />
                {metrics.map((row, index) => {
                  const value = Number(row[metric]) || 0;
                  const height = Math.max(1, (value / chartMax) * (chartH - 12));
                  const x = index * barSlot + (barSlot - barW) / 2;
                  return (
                    <g key={`${row.date}-${index}`}>
                      <rect
                        className="oma-ads__chart-bar"
                        x={x}
                        y={chartH - height}
                        width={barW}
                        height={height}
                        rx={2}
                      >
                        <title>{`${row.date}: ${value}`}</title>
                      </rect>
                      {metrics.length <= 31 && index % Math.ceil(metrics.length / 10) === 0 ? (
                        <text
                          className="oma-ads__chart-label"
                          x={x + barW / 2}
                          y={chartH + 14}
                          textAnchor="middle"
                        >
                          {row.date.slice(5)}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            </div>
          </>
        )}
      </section>

      {compare ? (
        <section className="oma-ads__card">
          <h2>{t('ads.detail.compareTitle')}</h2>
          <p className="oma-ads__sub">{t('ads.detail.compareNote')}</p>
          <div className="oma-ads__kpis">
            {compare.map((row) => (
              <div key={row.key} className="oma-ads__kpi">
                <div className="oma-ads__kpi-label">{t(`ads.kpi.${row.key}`)}</div>
                <div className="oma-ads__kpi-value">
                  {row.key === 'spend'
                    ? formatAdsMoney(row.b, campaign.currency, locale)
                    : formatAdsNumber(row.b, locale)}
                  {row.delta !== null ? (
                    <span
                      className="oma-ads__kpi-delta"
                      data-tone={row.delta > 0 ? 'up' : row.delta < 0 ? 'down' : 'flat'}
                    >
                      {row.delta > 0 ? '▲' : row.delta < 0 ? '▼' : ''}{' '}
                      {Math.abs(row.delta).toFixed(1)}%
                    </span>
                  ) : null}
                </div>
                <div className="oma-ads__sub">
                  {t('ads.detail.compareFirst')}:{' '}
                  {row.key === 'spend'
                    ? formatAdsMoney(row.a, campaign.currency, locale)
                    : formatAdsNumber(row.a, locale)}{' '}
                  → {t('ads.detail.compareSecond')}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {showAdsAi ? <AdsAiCampaignPanel campaign={campaign} /> : null}

      <div className="oma-ads__detail-grid">
        <section className="oma-ads__card">
          <h2>{t('ads.detail.origin')}</h2>
          <dl className="oma-ads__kv">
            <div>
              <dt>{t('ads.detail.origin')}</dt>
              <dd>{t(`ads.origin.${campaign.origin ?? 'oma'}`)}</dd>
            </div>
            <div>
              <dt>{t('ads.detail.source')}</dt>
              <dd>
                {campaign.mode === 'demo'
                  ? t('ads.detail.sourceDemo')
                  : campaign.external_campaign_id
                    ? t('ads.detail.sourcePlatform')
                    : '—'}
              </dd>
            </div>
            {campaign.external_campaign_id ? (
              <div>
                <dt>{t('ads.detail.externalId')}</dt>
                <dd dir="ltr">{campaign.external_campaign_id}</dd>
              </div>
            ) : null}
            {campaign.external_ad_set_id ? (
              <div>
                <dt>{t('ads.detail.externalAdSetId')}</dt>
                <dd dir="ltr">{campaign.external_ad_set_id}</dd>
              </div>
            ) : null}
            {campaign.external_ad_id ? (
              <div>
                <dt>{t('ads.detail.externalAdId')}</dt>
                <dd dir="ltr">{campaign.external_ad_id}</dd>
              </div>
            ) : null}
            {campaign.external_status ? (
              <div>
                <dt>{t('ads.detail.externalStatus')}</dt>
                <dd dir="ltr">{campaign.external_status}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t('ads.detail.lastSynced')}</dt>
              <dd>
                {campaign.last_synced_at
                  ? formatAdsDateTime(campaign.last_synced_at, locale)
                  : t('ads.connections.never')}
              </dd>
            </div>
            {campaign.archived_at ? (
              <div>
                <dt>{t('ads.detail.archivedAt')}</dt>
                <dd>{formatAdsDateTime(campaign.archived_at, locale)}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t('ads.detail.destinationType')}</dt>
              <dd>{t(`ads.destination.${campaign.destination_type ?? 'url'}`)}</dd>
            </div>
            {campaign.whatsapp_number ? (
              <div>
                <dt>{t('ads.field.whatsappNumber')}</dt>
                <dd dir="ltr">{campaign.whatsapp_number}</dd>
              </div>
            ) : null}
          </dl>
        </section>

        <section className="oma-ads__card">
          <h2>{t('ads.detail.audience')}</h2>
          <dl className="oma-ads__kv">
            <div>
              <dt>{t('ads.field.locations')}</dt>
              <dd>{campaign.audience?.locations?.join(', ') || t('ads.review.everywhere')}</dd>
            </div>
            <div>
              <dt>
                {t('ads.field.ageMin')} – {t('ads.field.ageMax')}
              </dt>
              <dd>
                {campaign.audience?.age_min ?? '—'} – {campaign.audience?.age_max ?? '—'}
              </dd>
            </div>
            <div>
              <dt>{t('ads.field.genders')}</dt>
              <dd>
                {campaign.audience?.genders?.length
                  ? campaign.audience.genders.map((g) => t(`ads.gender.${g}`)).join(', ')
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>{t('ads.field.interests')}</dt>
              <dd>{campaign.audience?.interests?.join(', ') || '—'}</dd>
            </div>
            <div>
              <dt>{t('ads.field.languages')}</dt>
              <dd>
                {campaign.audience?.languages?.length
                  ? campaign.audience.languages.map((l) => t(`ads.lang.${l}`)).join(', ')
                  : '—'}
              </dd>
            </div>
          </dl>
        </section>

        <section className="oma-ads__card">
          <h2>{t('ads.detail.budget')}</h2>
          <dl className="oma-ads__kv">
            <div>
              <dt>{t('ads.field.budgetTotal')}</dt>
              <dd>{formatAdsMoney(campaign.budget_total, campaign.currency, locale)}</dd>
            </div>
            <div>
              <dt>{t('ads.field.budgetDaily')}</dt>
              <dd>
                {campaign.budget_daily == null
                  ? '—'
                  : formatAdsMoney(campaign.budget_daily, campaign.currency, locale)}
              </dd>
            </div>
            <div>
              <dt>{t('ads.detail.schedule')}</dt>
              <dd>
                {formatAdsDate(campaign.start_date, locale)} –{' '}
                {formatAdsDate(campaign.end_date, locale)}
              </dd>
            </div>
            <div>
              <dt>{t('ads.detail.destination')}</dt>
              <dd dir="ltr">
                {campaign.destination_type === 'whatsapp'
                  ? (campaign.whatsapp_number ?? '—')
                  : (campaign.destination_url ?? '—')}
              </dd>
            </div>
            {campaign.content_item_id ? (
              <div>
                <dt>{t('ads.detail.linkedPost')}</dt>
                <dd>
                  <Link href="/app/content">{t('ads.action.viewDetails')}</Link>
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        <section className="oma-ads__card">
          <h2>{t('ads.detail.creative')}</h2>
          {campaign.creative?.title ? (
            <p>
              <strong>{campaign.creative.title}</strong>
            </p>
          ) : null}
          {campaign.creative?.caption ? <p>{campaign.creative.caption}</p> : null}
          {campaign.creative?.image_url ? (
            // Creative preview comes from the campaign payload, not a bundled asset.
            <img
              className="oma-ads__creative-img"
              src={campaign.creative.image_url}
              alt={campaign.creative.title ?? campaign.name}
            />
          ) : null}
          {!campaign.creative?.title && !campaign.creative?.caption ? (
            <p className="oma-ads__sub">—</p>
          ) : null}
        </section>
      </div>

      <section className="oma-ads__card">
        <h2>{t('ads.detail.daily')}</h2>
        {metrics.length === 0 ? (
          <p className="oma-ads__sub">{t('ads.detail.noMetrics')}</p>
        ) : (
          <div className="oma-ads__table-wrap">
            <table className="oma-ads__table">
              <thead>
                <tr>
                  <th>{t('ads.detail.date')}</th>
                  <th>{t('ads.kpi.impressions')}</th>
                  <th>{t('ads.kpi.reach')}</th>
                  <th>{t('ads.kpi.clicks')}</th>
                  <th>{t('ads.kpi.ctr')}</th>
                  <th>{t('ads.kpi.cpc')}</th>
                  <th>{t('ads.kpi.spend')}</th>
                  <th>{t('ads.kpi.conversions')}</th>
                  <th>{t('ads.kpi.roas')}</th>
                  <th>{t('ads.detail.source')}</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((row, index) => (
                  <tr key={`${row.date}-${index}`}>
                    <td className="oma-ads__num">{formatAdsDate(row.date, locale)}</td>
                    <td className="oma-ads__num">{formatAdsNumber(row.impressions, locale)}</td>
                    <td className="oma-ads__num">{formatAdsNumber(row.reach, locale)}</td>
                    <td className="oma-ads__num">{formatAdsNumber(row.clicks, locale)}</td>
                    <td className="oma-ads__num">{formatAdsCtr(row.ctr, locale)}</td>
                    <td className="oma-ads__num">
                      {formatAdsMoney(row.cpc, campaign.currency, locale)}
                    </td>
                    <td className="oma-ads__num">
                      {formatAdsMoney(row.spend, campaign.currency, locale)}
                    </td>
                    <td className="oma-ads__num">{formatAdsNumber(row.conversions, locale)}</td>
                    <td className="oma-ads__num">{formatAdsRatio(row.roas, locale)}</td>
                    <td>
                      {row.source === 'demo' ? (
                        <span className="oma-ads__badge" data-tone="demo">
                          {t('ads.detail.sourceDemo')}
                        </span>
                      ) : row.source === 'platform' ? (
                        <span className="oma-ads__badge" data-tone="success">
                          {t('ads.detail.sourcePlatform')}
                        </span>
                      ) : (
                        (row.source ?? '—')
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={editOpen} title={t('ads.detail.editTitle')} onClose={() => setEditOpen(false)}>
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.name')}>
            <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </Field>
          <Field label={t('ads.field.budgetTotal')}>
            <Input
              type="number"
              min={0}
              value={edit.budgetTotal}
              onChange={(e) => setEdit({ ...edit, budgetTotal: e.target.value })}
            />
          </Field>
          <Field label={t('ads.field.budgetDaily')}>
            <Input
              type="number"
              min={0}
              value={edit.budgetDaily}
              onChange={(e) => setEdit({ ...edit, budgetDaily: e.target.value })}
            />
          </Field>
          <Field label={t('ads.field.endDate')}>
            <DateField
              value={edit.endDate}
              onChange={(e) => setEdit({ ...edit, endDate: e.target.value })}
            />
          </Field>
          <Field label={t('ads.field.destinationType')}>
            <OmaSelect
              value={edit.destinationType}
              onChange={(value) =>
                setEdit({ ...edit, destinationType: value as AdsDestinationType })
              }
              options={[
                { value: 'url', label: t('ads.destination.url') },
                ...(campaign.platform === 'meta'
                  ? [{ value: 'whatsapp', label: t('ads.destination.whatsapp') }]
                  : []),
              ]}
            />
          </Field>
          {edit.destinationType === 'whatsapp' ? (
            <Field label={t('ads.field.whatsappNumber')} help={t('ads.field.whatsappHint')}>
              <Input
                dir="ltr"
                inputMode="tel"
                value={edit.whatsappNumber}
                onChange={(e) => setEdit({ ...edit, whatsappNumber: e.target.value })}
                placeholder="9705xxxxxxxx"
              />
            </Field>
          ) : (
            <Field label={t('ads.field.destinationUrl')}>
              <Input
                dir="ltr"
                value={edit.destinationUrl}
                onChange={(e) => setEdit({ ...edit, destinationUrl: e.target.value })}
                placeholder="https://…"
              />
            </Field>
          )}
        </div>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setEditOpen(false)}>{t('ads.action.cancel')}</Button>
          <Button type="primary" loading={saving} onClick={() => void saveEdit()}>
            {t('ads.action.save')}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
