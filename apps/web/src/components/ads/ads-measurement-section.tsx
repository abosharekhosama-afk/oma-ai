'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Input, OmaSelect } from '@oma/ui/controls';
import {
  adsErrorMessage,
  formatAdsDateTime,
  formatAdsMoney,
  formatAdsNumber,
  listAdsConnections,
  type AdsConnection,
} from '../../lib/ads-api';
import {
  MEASUREMENT_TEST_EVENTS,
  buildPixelSnippet,
  buildUtmUrl,
  createTrackedLink,
  getMeasurement,
  getMeasurementSummary,
  listTrackedLinks,
  measurementAlertLabel,
  saveMeasurementConfig,
  sendMeasurementTestEvent,
  type MeasurementState,
  type MeasurementSummary,
  type TrackedLink,
} from '../../lib/ads-measurement-api';
import { brandSettingsApi, type SocialPageRow } from '../../lib/brand-settings-api';
import type { ApiBrandListItem } from '../../lib/campaign-api';
import { useLocale, useT } from '../../lib/use-locale';

type Notice = { tone: 'success' | 'danger' | 'warning'; text: string } | null;

const SOURCE_LABEL_KEYS: Record<string, string> = {
  pixel: 'ads.measurement.source.pixel',
  capi: 'ads.measurement.source.capi',
  conversions_api: 'ads.measurement.source.capi',
  link: 'ads.measurement.source.link',
  tracked_link: 'ads.measurement.source.link',
  utm: 'ads.measurement.source.link',
  platform: 'ads.measurement.source.platform',
  meta: 'ads.measurement.source.platform',
  oma: 'ads.measurement.source.oma',
  demo: 'ads.measurement.source.demo',
  test: 'ads.measurement.source.test',
};

/**
 * Measurement & conversions inside Ads & Promotion: Meta social/ad-account
 * status and gates (PAUSED-first, ads.manage), Dataset/Pixel setup with a
 * copyable snippet, test events, coverage + broken-tracking alerts, UTM /
 * tracked links with clicks, and spend-vs-conversion summary with the
 * platform-vs-OMA attribution gap shown plainly. Demo data is labelled.
 */
export function AdsMeasurementSection({
  brandId: pageBrandId,
  brands,
  capabilities,
  capsLoading,
  currency,
}: {
  brandId: string;
  brands: ApiBrandListItem[];
  capabilities: string[];
  capsLoading: boolean;
  currency: string;
}) {
  const t = useT();
  const locale = useLocale();
  const [brandId, setBrandId] = useState('');
  const [state, setState] = useState<MeasurementState | null>(null);
  const [links, setLinks] = useState<TrackedLink[] | null>(null);
  const [summary, setSummary] = useState<MeasurementSummary | null>(null);
  const [metaConn, setMetaConn] = useState<AdsConnection | null>(null);
  const [metaConnKnown, setMetaConnKnown] = useState(false);
  const [socialPages, setSocialPages] = useState<SocialPageRow[] | null>(null);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const reqId = useRef(0);

  // Config form (synced from the server until the user edits it).
  const [datasetId, setDatasetId] = useState('');
  const [testCode, setTestCode] = useState('');
  const [enabled, setEnabled] = useState(false);
  const formDirty = useRef(false);

  const [testEvent, setTestEvent] = useState<string>('PageView');
  const [destination, setDestination] = useState('');
  const [utmSource, setUtmSource] = useState('facebook');
  const [utmMedium, setUtmMedium] = useState('cpc');
  const [utmCampaign, setUtmCampaign] = useState('');

  const hasAdsManage =
    capabilities.includes('ads.manage') || capabilities.includes('tenant.manage');
  const canMutate = hasAdsManage && !capsLoading;

  // Brand scope comes from the ads page filter; with "all brands" the
  // section falls back to the first brand (same pattern as connections).
  useEffect(() => {
    if (pageBrandId) setBrandId(pageBrandId);
  }, [pageBrandId]);
  useEffect(() => {
    if (!brandId && brands.length) {
      setBrandId(
        pageBrandId && brands.some((b) => b.id === pageBrandId) ? pageBrandId : brands[0].id,
      );
    }
  }, [brands, brandId, pageBrandId]);

  const loadSummary = useCallback(
    async (brand: string, range: number, id: number) => {
      try {
        const res = await getMeasurementSummary(brand, range);
        if (reqId.current === id) {
          setSummary(res);
          setSummaryError(null);
        }
      } catch (err) {
        if (reqId.current === id) {
          setSummary(null);
          setSummaryError(adsErrorMessage(err, t, 'ads.measurement.summary.loadError'));
        }
      }
    },
    [t],
  );

  const load = useCallback(async () => {
    if (!brandId) return;
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    // Status sources degrade independently: a failed social/connection read
    // shows "unknown" instead of hiding the whole measurement section.
    void listAdsConnections(brandId)
      .then((res) => {
        if (reqId.current !== id) return;
        setMetaConn(res.data.find((c) => c.platform === 'meta') ?? null);
        setMetaConnKnown(true);
      })
      .catch(() => {
        if (reqId.current !== id) return;
        setMetaConn(null);
        setMetaConnKnown(false);
      });
    void brandSettingsApi
      .social(brandId)
      .then((res) => {
        if (reqId.current === id) setSocialPages(res.data.pages ?? []);
      })
      .catch(() => {
        if (reqId.current === id) setSocialPages(null);
      });
    void listTrackedLinks(brandId)
      .then((res) => {
        if (reqId.current === id) {
          setLinks(res);
          setLinksError(null);
        }
      })
      .catch((err) => {
        if (reqId.current === id) {
          setLinks(null);
          setLinksError(adsErrorMessage(err, t, 'ads.measurement.links.loadError'));
        }
      });
    void loadSummary(brandId, days, id);
    try {
      const res = await getMeasurement(brandId);
      if (reqId.current !== id) return;
      setState(res);
      if (!formDirty.current) {
        setDatasetId(res.config.meta_dataset_id ?? '');
        setTestCode(res.config.test_event_code ?? '');
        setEnabled(res.config.enabled);
      }
    } catch (err) {
      if (reqId.current === id) {
        setState(null);
        setError(adsErrorMessage(err, t, 'ads.measurement.loadError'));
      }
    } finally {
      if (reqId.current === id) setLoading(false);
    }
  }, [brandId, days, loadSummary, t]);

  useEffect(() => {
    formDirty.current = false;
    setNotice(null);
    void load();
    // Reload on brand change only; range changes reload the summary below.
  }, [brandId]);

  useEffect(() => {
    if (brandId) void loadSummary(brandId, days, reqId.current);
  }, [days]);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setNotice({ tone: 'danger', text: t('ads.measurement.copyFailed') });
    }
  }

  async function saveConfig() {
    if (enabled && !datasetId.trim()) {
      setNotice({ tone: 'warning', text: t('ads.measurement.config.datasetRequired') });
      return;
    }
    setBusy('save-config');
    setNotice(null);
    try {
      const next = await saveMeasurementConfig({
        brand_id: brandId,
        meta_dataset_id: datasetId.trim(),
        enabled,
        test_event_code: testCode.trim(),
      });
      formDirty.current = false;
      if (next) setState(next);
      setNotice({ tone: 'success', text: t('ads.measurement.config.saved') });
      void load();
    } catch (err) {
      setNotice({ tone: 'danger', text: adsErrorMessage(err, t) });
    } finally {
      setBusy(null);
    }
  }

  async function runTestEvent() {
    setBusy('test-event');
    setNotice(null);
    try {
      const res = await sendMeasurementTestEvent(brandId, testEvent);
      setNotice({
        tone: res.ok ? 'success' : 'danger',
        text: (res.ok ? t('ads.measurement.test.sent') : t('ads.measurement.test.failed'))
          .replace('{event}', res.event_name)
          .replace('{demo}', res.demo ? ` · ${t('ads.mode.demo')}` : ''),
      });
      void load();
    } catch (err) {
      setNotice({ tone: 'danger', text: adsErrorMessage(err, t) });
    } finally {
      setBusy(null);
    }
  }

  const utmUrl = useMemo(
    () =>
      buildUtmUrl(destination, {
        source: utmSource,
        medium: utmMedium,
        campaign: utmCampaign,
      }),
    [destination, utmSource, utmMedium, utmCampaign],
  );

  async function createLink() {
    if (!utmUrl) {
      setNotice({ tone: 'warning', text: t('ads.measurement.links.invalidUrl') });
      return;
    }
    if (!utmCampaign.trim() || (!utmSource.trim() && !utmMedium.trim())) {
      setNotice({ tone: 'warning', text: t('ads.measurement.links.fieldsRequired') });
      return;
    }
    setBusy('create-link');
    setNotice(null);
    try {
      const created = await createTrackedLink({
        brand_id: brandId,
        destination_url: utmUrl,
        source_medium: [utmSource.trim(), utmMedium.trim()].filter(Boolean).join(' / '),
        campaign_name: utmCampaign.trim(),
      });
      if (created) {
        setLinks((prev) => [created, ...(prev ?? []).filter((l) => l.slug !== created.slug)]);
      }
      setNotice({ tone: 'success', text: t('ads.measurement.links.created') });
      const refreshed = await listTrackedLinks(brandId).catch(() => null);
      if (refreshed) setLinks(refreshed);
    } catch (err) {
      setNotice({ tone: 'danger', text: adsErrorMessage(err, t) });
    } finally {
      setBusy(null);
    }
  }

  const config = state?.config;
  const coverage = state?.coverage;
  const demo = Boolean(state?.demo || summary?.demo);
  const snippet =
    config?.pixel_snippet ?? (datasetId.trim() ? buildPixelSnippet(datasetId.trim()) : null);
  const metaSocial = (socialPages ?? []).filter(
    (p) => p.network === 'facebook' || p.network === 'instagram',
  );
  const metaSocialConnected = metaSocial.filter((p) => p.status === 'CONNECTED');
  const summaryCurrency = summary?.currency ?? currency;
  const gapTone =
    summary && (summary.attribution_gap_conversions !== 0 || summary.attribution_gap_revenue !== 0)
      ? 'warning'
      : 'success';

  function sourceLabel(source: string): string {
    const key = SOURCE_LABEL_KEYS[source.toLowerCase()];
    return key && t(key) !== key ? t(key) : source;
  }

  return (
    <section
      className="oma-ads__card"
      id="ads-measurement"
      aria-label={t('ads.measurement.title')}
      data-testid="ads-measurement"
    >
      <div className="oma-ads__connections-head">
        <div>
          <h2>{t('ads.measurement.title')}</h2>
          <p className="oma-ads__sub">{t('ads.measurement.subtitle')}</p>
        </div>
        <div className="oma-ads__head-actions">
          {demo ? (
            <span className="oma-ads__badge" data-tone="demo">
              {t('ads.mode.demo')}
            </span>
          ) : null}
          <span className="oma-ads__filter">
            <OmaSelect
              value={brandId}
              onChange={setBrandId}
              options={brands.map((b) => ({ value: b.id, label: b.name }))}
            />
          </span>
          <Button loading={loading} disabled={!brandId} onClick={() => void load()}>
            {t('ads.action.refresh')}
          </Button>
        </div>
      </div>

      {!brands.length ? (
        <p className="oma-ads__sub">{t('ads.connections.noBrand')}</p>
      ) : (
        <>
          {demo ? (
            <div className="oma-ads__banner" data-tone="demo" role="note">
              <p>{t('ads.measurement.demoNote')}</p>
            </div>
          ) : null}
          {notice ? (
            <div
              className="oma-ads__banner"
              data-tone={notice.tone === 'success' ? 'info' : 'warning'}
              role={notice.tone === 'danger' ? 'alert' : 'status'}
            >
              <p>{notice.text}</p>
            </div>
          ) : null}

          {/* Connection + gate status, stated honestly */}
          <div className="oma-ads__measure-gates">
            <article className="oma-ads__measure-gate">
              <h3>{t('ads.measurement.gate.social')}</h3>
              <span
                className="oma-ads__badge"
                data-tone={
                  socialPages === null
                    ? 'neutral'
                    : metaSocialConnected.length
                      ? 'success'
                      : 'warning'
                }
              >
                {socialPages === null
                  ? t('ads.measurement.gate.unknown')
                  : metaSocialConnected.length
                    ? t('ads.connections.connected')
                    : t('ads.connections.notConnected')}
              </span>
              <p className="oma-ads__sub">
                {socialPages === null
                  ? t('ads.measurement.gate.socialUnknown')
                  : metaSocialConnected.length
                    ? metaSocialConnected.map((p) => p.name).join(' · ')
                    : t('ads.measurement.gate.socialNone')}
              </p>
            </article>
            <article className="oma-ads__measure-gate">
              <h3>{t('ads.measurement.gate.adAccount')}</h3>
              <span
                className="oma-ads__badge"
                data-tone={
                  !metaConnKnown
                    ? 'neutral'
                    : metaConn?.connected
                      ? 'success'
                      : metaConn?.status === 'FIXTURE'
                        ? 'demo'
                        : 'warning'
                }
              >
                {!metaConnKnown
                  ? t('ads.measurement.gate.unknown')
                  : metaConn?.connected
                    ? t('ads.connections.connected')
                    : t('ads.connections.notConnected')}
              </span>
              <p className="oma-ads__sub">
                {!metaConnKnown
                  ? t('ads.measurement.gate.adAccountUnknown')
                  : metaConn
                    ? [
                        metaConn.external_account_name ?? metaConn.external_account_id,
                        metaConn.configured
                          ? t('ads.connections.configured')
                          : t('ads.connections.notConfigured'),
                        metaConn.write_enabled
                          ? t('ads.connections.writeEnabled')
                          : t('ads.connections.writeDisabled'),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : t('ads.measurement.gate.adAccountNone')}
              </p>
            </article>
            <article className="oma-ads__measure-gate">
              <h3>{t('ads.measurement.gate.adsManage')}</h3>
              <span
                className="oma-ads__badge"
                data-tone={capsLoading ? 'neutral' : hasAdsManage ? 'success' : 'danger'}
              >
                {capsLoading
                  ? t('common.loading')
                  : hasAdsManage
                    ? t('ads.measurement.gate.granted')
                    : t('ads.measurement.gate.notGranted')}
              </span>
              <p className="oma-ads__sub">
                {hasAdsManage
                  ? t('ads.measurement.gate.adsManageBody')
                  : t('ads.measurement.gate.adsManageDenied')}
              </p>
            </article>
            <article className="oma-ads__measure-gate">
              <h3>{t('ads.measurement.gate.paused')}</h3>
              <span className="oma-ads__badge" data-tone="info">
                PAUSED
              </span>
              <p className="oma-ads__sub">{t('ads.live.explanation')}</p>
            </article>
          </div>

          {error ? (
            <div className="oma-ads__banner" data-tone="warning" role="alert">
              <div>
                <h2>{t('ads.measurement.loadError')}</h2>
                <p>{error}</p>
              </div>
              <div className="oma-ads__banner-actions">
                <Button loading={loading} onClick={() => void load()}>
                  {t('ads.action.refresh')}
                </Button>
              </div>
            </div>
          ) : state === null ? (
            <p className="oma-ads__sub">{t('common.loading')}</p>
          ) : (
            <>
              {/* Coverage + broken-tracking alerts */}
              <h3 className="oma-ads__measure-subhead">{t('ads.measurement.coverage.title')}</h3>
              {state.alerts.length || (coverage && !coverage.healthy) ? (
                <div className="oma-ads__banner" data-tone="warning" role="alert">
                  <div>
                    <h2>{t('ads.measurement.coverage.alertTitle')}</h2>
                    {state.alerts.length ? (
                      <ul className="oma-ads__measure-alerts">
                        {state.alerts.map((alert, index) => (
                          <li key={`${alert.code}-${index}`}>
                            <span
                              className="oma-ads__badge"
                              data-tone={
                                alert.severity === 'critical' || alert.severity === 'high'
                                  ? 'danger'
                                  : 'warning'
                              }
                            >
                              {measurementAlertLabel(alert.code, t)}
                            </span>{' '}
                            <span className="oma-ads__sub" dir="ltr">
                              {alert.code}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>{t('ads.measurement.alert.trackingBroken')}</p>
                    )}
                  </div>
                </div>
              ) : null}
              <div className="oma-ads__kpis">
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">{t('ads.measurement.coverage.health')}</div>
                  <div className="oma-ads__kpi-value">
                    <span
                      className="oma-ads__badge"
                      data-tone={coverage?.healthy ? 'success' : 'danger'}
                    >
                      {coverage?.healthy
                        ? t('ads.measurement.coverage.healthy')
                        : t('ads.measurement.coverage.unhealthy')}
                    </span>
                  </div>
                </div>
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">
                    {t('ads.measurement.coverage.lastEvent')}
                  </div>
                  <div className="oma-ads__kpi-value oma-ads__measure-kpi-text">
                    {coverage?.last_event_at
                      ? formatAdsDateTime(coverage.last_event_at, locale)
                      : t('ads.measurement.coverage.noEventsYet')}
                  </div>
                </div>
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">{t('ads.measurement.coverage.events7d')}</div>
                  <div className="oma-ads__kpi-value">
                    {formatAdsNumber(coverage?.events_7d, locale)}
                  </div>
                </div>
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">{t('ads.measurement.coverage.bySource')}</div>
                  {coverage?.by_source.length ? (
                    <ul className="oma-ads__measure-counts">
                      {coverage.by_source.map((row) => (
                        <li key={row.source}>
                          <span>{sourceLabel(row.source)}</span>
                          <strong>{formatAdsNumber(row.count, locale)}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="oma-ads__sub">{t('ads.measurement.coverage.noSources')}</div>
                  )}
                </div>
              </div>

              {/* Dataset / Pixel setup */}
              <h3 className="oma-ads__measure-subhead">{t('ads.measurement.config.title')}</h3>
              <p className="oma-ads__sub">{t('ads.measurement.config.subtitle')}</p>
              <div className="oma-ads__badges oma-ads__measure-badges">
                <span
                  className="oma-ads__badge"
                  data-tone={config?.configured ? 'success' : 'warning'}
                >
                  {config?.configured
                    ? t('ads.measurement.config.configured')
                    : t('ads.measurement.config.notConfigured')}
                </span>
                <span
                  className="oma-ads__badge"
                  data-tone={config?.capi_configured ? 'success' : 'neutral'}
                >
                  {config?.capi_configured
                    ? t('ads.measurement.config.capiConfigured')
                    : t('ads.measurement.config.capiNotConfigured')}
                </span>
                <span
                  className="oma-ads__badge"
                  data-tone={config?.enabled ? 'success' : 'neutral'}
                >
                  {config?.enabled
                    ? t('ads.measurement.config.enabled')
                    : t('ads.measurement.config.disabled')}
                </span>
              </div>
              <div className="oma-ads__form-grid">
                <Field
                  label={t('ads.measurement.config.datasetId')}
                  help={t('ads.measurement.config.datasetHelp')}
                >
                  <Input
                    dir="ltr"
                    inputMode="numeric"
                    value={datasetId}
                    disabled={!canMutate}
                    onChange={(e) => {
                      formDirty.current = true;
                      setDatasetId(e.target.value);
                    }}
                    placeholder="123456789012345"
                  />
                </Field>
                <Field
                  label={t('ads.measurement.config.testCode')}
                  help={t('ads.measurement.config.testCodeHelp')}
                >
                  <Input
                    dir="ltr"
                    value={testCode}
                    disabled={!canMutate}
                    onChange={(e) => {
                      formDirty.current = true;
                      setTestCode(e.target.value);
                    }}
                    placeholder="TEST12345"
                  />
                </Field>
                <label className="oma-ads__check oma-ads__measure-check">
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={!canMutate}
                    onChange={(e) => {
                      formDirty.current = true;
                      setEnabled(e.target.checked);
                    }}
                  />
                  {t('ads.measurement.config.enable')}
                </label>
                <div className="oma-ads__picker-save">
                  <Button
                    type="primary"
                    loading={busy === 'save-config'}
                    disabled={!canMutate || busy !== null}
                    onClick={() => void saveConfig()}
                  >
                    {t('ads.action.save')}
                  </Button>
                </div>
              </div>
              <Field
                label={t('ads.measurement.config.snippet')}
                help={t('ads.measurement.config.snippetHelp')}
              >
                {snippet ? (
                  <>
                    <pre className="oma-ads__measure-snippet" dir="ltr">
                      {snippet}
                    </pre>
                    <Button onClick={() => void copyText('snippet', snippet)}>
                      {copied === 'snippet'
                        ? t('ads.measurement.copied')
                        : t('ads.measurement.copySnippet')}
                    </Button>
                  </>
                ) : (
                  <p className="oma-ads__sub">{t('ads.measurement.config.snippetEmpty')}</p>
                )}
              </Field>

              {/* Test event */}
              <h3 className="oma-ads__measure-subhead">{t('ads.measurement.test.title')}</h3>
              <p className="oma-ads__sub">{t('ads.measurement.test.subtitle')}</p>
              <div className="oma-ads__measure-inline">
                <span className="oma-ads__filter">
                  <OmaSelect
                    value={testEvent}
                    onChange={setTestEvent}
                    options={MEASUREMENT_TEST_EVENTS.map((name) => ({
                      value: name,
                      label: name,
                    }))}
                  />
                </span>
                <Button
                  type="primary"
                  loading={busy === 'test-event'}
                  disabled={!canMutate || busy !== null || !config?.configured}
                  onClick={() => void runTestEvent()}
                >
                  {t('ads.measurement.test.send')}
                </Button>
                {!config?.configured ? (
                  <span className="oma-ads__sub">{t('ads.measurement.test.needsConfig')}</span>
                ) : null}
              </div>
            </>
          )}

          {/* UTM builder + tracked links */}
          <h3 className="oma-ads__measure-subhead">{t('ads.measurement.links.title')}</h3>
          <p className="oma-ads__sub">{t('ads.measurement.links.subtitle')}</p>
          <div className="oma-ads__form-grid">
            <Field label={t('ads.measurement.links.destination')}>
              <Input
                dir="ltr"
                value={destination}
                disabled={!canMutate}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="https://example.com/offer"
              />
            </Field>
            <Field label={t('ads.measurement.links.source')}>
              <Input
                dir="ltr"
                value={utmSource}
                disabled={!canMutate}
                onChange={(e) => setUtmSource(e.target.value)}
                placeholder="facebook"
              />
            </Field>
            <Field label={t('ads.measurement.links.medium')}>
              <Input
                dir="ltr"
                value={utmMedium}
                disabled={!canMutate}
                onChange={(e) => setUtmMedium(e.target.value)}
                placeholder="cpc"
              />
            </Field>
            <Field label={t('ads.measurement.links.campaign')}>
              <Input
                value={utmCampaign}
                disabled={!canMutate}
                onChange={(e) => setUtmCampaign(e.target.value)}
                placeholder={t('ads.measurement.links.campaignPlaceholder')}
              />
            </Field>
          </div>
          <Field label={t('ads.measurement.links.utmPreview')}>
            {utmUrl ? (
              <>
                <p className="oma-ads__measure-url" dir="ltr">
                  {utmUrl}
                </p>
                <div className="oma-ads__measure-inline">
                  <Button onClick={() => void copyText('utm', utmUrl)}>
                    {copied === 'utm'
                      ? t('ads.measurement.copied')
                      : t('ads.measurement.links.copyUtm')}
                  </Button>
                  <Button
                    type="primary"
                    loading={busy === 'create-link'}
                    disabled={!canMutate || busy !== null}
                    onClick={() => void createLink()}
                  >
                    {t('ads.measurement.links.create')}
                  </Button>
                </div>
              </>
            ) : (
              <p className="oma-ads__sub">{t('ads.measurement.links.utmEmpty')}</p>
            )}
          </Field>

          {linksError ? (
            <p className="oma-ads__error" role="alert">
              {linksError}
            </p>
          ) : links === null ? (
            <p className="oma-ads__sub">{t('common.loading')}</p>
          ) : links.length === 0 ? (
            <p className="oma-ads__sub">{t('ads.measurement.links.empty')}</p>
          ) : (
            <div className="oma-ads__table-wrap">
              <table className="oma-ads__table">
                <thead>
                  <tr>
                    <th>{t('ads.measurement.links.col.link')}</th>
                    <th>{t('ads.measurement.links.col.destination')}</th>
                    <th>{t('ads.measurement.links.col.sourceMedium')}</th>
                    <th>{t('ads.measurement.links.col.campaign')}</th>
                    <th>{t('ads.measurement.links.col.clicks')}</th>
                    <th>{t('ads.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {links.map((link) => (
                    <tr key={link.id ?? link.slug ?? link.url}>
                      <td>
                        <span className="oma-ads__measure-url" dir="ltr">
                          {link.url || link.slug}
                        </span>
                        {link.slug ? (
                          <div className="oma-ads__sub" dir="ltr">
                            {link.slug}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <span className="oma-ads__measure-url" dir="ltr">
                          {link.destination_url || '—'}
                        </span>
                      </td>
                      <td dir="ltr">{link.source_medium ?? '—'}</td>
                      <td>{link.campaign_name ?? '—'}</td>
                      <td className="oma-ads__num">{formatAdsNumber(link.clicks, locale)}</td>
                      <td>
                        <Button
                          disabled={!link.url}
                          onClick={() => void copyText(`link-${link.slug}`, link.url)}
                        >
                          {copied === `link-${link.slug}`
                            ? t('ads.measurement.copied')
                            : t('ads.measurement.links.copy')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Spend vs conversions + attribution gap */}
          <div className="oma-ads__connections-head oma-ads__measure-summary-head">
            <div>
              <h3 className="oma-ads__measure-subhead">{t('ads.measurement.summary.title')}</h3>
              <p className="oma-ads__sub">{t('ads.measurement.summary.subtitle')}</p>
            </div>
            <span className="oma-ads__filter">
              <OmaSelect
                value={String(days)}
                onChange={(value) => setDays(Number(value) || 30)}
                options={[7, 30, 90].map((range) => ({
                  value: String(range),
                  label: t('ads.measurement.summary.days').replace('{days}', String(range)),
                }))}
              />
            </span>
          </div>
          {summaryError ? (
            <p className="oma-ads__error" role="alert">
              {summaryError}
            </p>
          ) : summary === null ? (
            <p className="oma-ads__sub">{t('common.loading')}</p>
          ) : (
            <>
              <div className="oma-ads__kpis">
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">{t('ads.measurement.summary.spend')}</div>
                  <div className="oma-ads__kpi-value">
                    {formatAdsMoney(summary.spend, summaryCurrency, locale)}
                  </div>
                </div>
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">
                    {t('ads.measurement.summary.platformConversions')}
                  </div>
                  <div className="oma-ads__kpi-value">
                    {formatAdsNumber(summary.platform_conversions, locale)}
                  </div>
                  <div className="oma-ads__sub">
                    {formatAdsMoney(summary.platform_revenue, summaryCurrency, locale)}
                  </div>
                </div>
                <div className="oma-ads__kpi">
                  <div className="oma-ads__kpi-label">
                    {t('ads.measurement.summary.omaConversions')}
                  </div>
                  <div className="oma-ads__kpi-value">
                    {formatAdsNumber(summary.oma_conversions, locale)}
                  </div>
                  <div className="oma-ads__sub">
                    {formatAdsMoney(summary.oma_revenue, summaryCurrency, locale)}
                  </div>
                </div>
                <div className="oma-ads__kpi" data-tone={gapTone}>
                  <div className="oma-ads__kpi-label">{t('ads.measurement.summary.gap')}</div>
                  <div className="oma-ads__kpi-value">
                    {formatAdsNumber(summary.attribution_gap_conversions, locale)}
                  </div>
                  <div className="oma-ads__sub">
                    {formatAdsMoney(summary.attribution_gap_revenue, summaryCurrency, locale)} ·{' '}
                    {t('ads.measurement.summary.gapNote')}
                  </div>
                </div>
              </div>
              <h4 className="oma-ads__measure-subhead">
                {t('ads.measurement.summary.eventsByName')}
              </h4>
              {summary.events_by_name.length ? (
                <ul className="oma-ads__measure-counts oma-ads__measure-counts--wide">
                  {summary.events_by_name.map((row) => (
                    <li key={row.name}>
                      <span dir="ltr">{row.name}</span>
                      <strong>{formatAdsNumber(row.count, locale)}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="oma-ads__sub">{t('ads.measurement.summary.noEvents')}</p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
