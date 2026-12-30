/**
 * Ads measurement & conversions API client (/api/v1/ads/measurement/*).
 * The backend ships in parallel, so every response is parsed defensively:
 * bare payload or { data } envelope, numbers as strings, count maps as
 * records or arrays — the UI never trusts the exact shape.
 */
import { api } from './api';

export type MeasurementConfig = {
  meta_dataset_id: string | null;
  enabled: boolean;
  test_event_code: string | null;
  pixel_snippet: string | null;
  configured: boolean;
  capi_configured: boolean;
};

export type MeasurementCoverage = {
  last_event_at: string | null;
  events_7d: number;
  by_source: Array<{ source: string; count: number }>;
  healthy: boolean;
};

export type MeasurementAlert = { code: string; severity: string };

export type MeasurementState = {
  config: MeasurementConfig;
  coverage: MeasurementCoverage;
  alerts: MeasurementAlert[];
  demo: boolean;
};

export type TrackedLink = {
  id: string | null;
  slug: string;
  url: string;
  destination_url: string;
  source_medium: string | null;
  campaign_name: string | null;
  clicks: number;
  created_at: string | null;
};

export type MeasurementSummary = {
  spend: number;
  platform_conversions: number;
  platform_revenue: number;
  oma_conversions: number;
  oma_revenue: number;
  attribution_gap_conversions: number;
  attribution_gap_revenue: number;
  events_by_name: Array<{ name: string; count: number }>;
  currency: string | null;
  demo: boolean;
};

export type TestEventResult = {
  ok: boolean;
  event_name: string;
  event_id: string | null;
  demo: boolean;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Unwrap a { data: ... } envelope when the payload itself is nested. */
function unwrap(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  const data = asRecord(record.data);
  return Object.keys(data).length && !('config' in record) && !('items' in record) ? data : record;
}

function asNumber(value: unknown): number {
  const num = typeof value === 'string' ? Number(value) : (value as number);
  return typeof num === 'number' && Number.isFinite(num) ? num : 0;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

/** Count breakdowns arrive as a record map or an array of rows. */
function asCounts(value: unknown, labelKeys: string[]): Array<{ label: string; count: number }> {
  if (Array.isArray(value)) {
    return value
      .map((row) => {
        const record = asRecord(row);
        const label = labelKeys.map((key) => asString(record[key])).find(Boolean) ?? '';
        return {
          label,
          count: asNumber(record.count ?? record.events ?? record.total ?? record.value),
        };
      })
      .filter((row) => row.label);
  }
  return Object.entries(asRecord(value))
    .map(([label, count]) => ({ label, count: asNumber(count) }))
    .sort((a, b) => b.count - a.count);
}

function parseConfig(value: unknown): MeasurementConfig {
  const record = asRecord(value);
  const datasetId = asString(record.meta_dataset_id ?? record.dataset_id ?? record.pixel_id);
  return {
    meta_dataset_id: datasetId,
    enabled: asBool(record.enabled),
    test_event_code: asString(record.test_event_code),
    pixel_snippet: asString(
      record.pixel_snippet ?? record.snippet ?? asRecord(record.pixel).snippet,
    ),
    configured: asBool(record.configured) || Boolean(datasetId),
    capi_configured: asBool(record.capi_configured ?? record.token_configured),
  };
}

export function parseMeasurementState(value: unknown): MeasurementState {
  const record = unwrap(value);
  const coverage = asRecord(record.coverage);
  const alertsRaw = Array.isArray(record.alerts) ? record.alerts : [];
  return {
    config: parseConfig({ ...asRecord(record.config), pixel: record.pixel }),
    coverage: {
      last_event_at: asString(coverage.last_event_at),
      events_7d: asNumber(coverage.events_7d ?? coverage.events_last_7d),
      by_source: asCounts(coverage.by_source, ['source', 'name']).map((row) => ({
        source: row.label,
        count: row.count,
      })),
      healthy:
        asBool(coverage.healthy) || coverage.status === 'healthy' || coverage.status === 'ok',
    },
    alerts: alertsRaw
      .map((row) => {
        const alert = asRecord(row);
        return {
          code: asString(alert.code) ?? 'unknown',
          severity: (asString(alert.severity) ?? 'warning').toLowerCase(),
        };
      })
      .filter((alert) => alert.code !== 'unknown' || alertsRaw.length === 1),
    demo: asBool(record.demo) || asBool(asRecord(record.demo).labelled),
  };
}

function parseLink(value: unknown): TrackedLink | null {
  const record = asRecord(value);
  const slug = asString(record.slug) ?? '';
  const url = asString(record.url) ?? '';
  if (!slug && !url) return null;
  return {
    id: asString(record.id),
    slug,
    url,
    destination_url: asString(record.destination_url) ?? '',
    source_medium:
      asString(record.source_medium) ??
      ([asString(asRecord(record.utm).utm_source), asString(asRecord(record.utm).utm_medium)]
        .filter(Boolean)
        .join(' / ') ||
        null),
    campaign_name: asString(record.campaign_name ?? asRecord(record.utm).utm_campaign),
    clicks: asNumber(record.clicks ?? record.click_count),
    created_at: asString(record.created_at),
  };
}

export function parseTrackedLinks(value: unknown): TrackedLink[] {
  const record = asRecord(value);
  const rows = Array.isArray(value)
    ? value
    : Array.isArray(record.items)
      ? record.items
      : Array.isArray(record.data)
        ? record.data
        : Array.isArray(asRecord(record.data).items)
          ? (asRecord(record.data).items as unknown[])
          : [];
  return rows.map(parseLink).filter((link): link is TrackedLink => link !== null);
}

export function parseMeasurementSummary(value: unknown): MeasurementSummary {
  const record = unwrap(value);
  return {
    spend: asNumber(record.spend),
    platform_conversions: asNumber(record.platform_conversions),
    platform_revenue: asNumber(record.platform_revenue),
    oma_conversions: asNumber(record.oma_conversions),
    oma_revenue: asNumber(record.oma_revenue),
    attribution_gap_conversions: asNumber(
      record.attribution_gap_conversions ?? asRecord(record.attribution_gap).conversions,
    ),
    attribution_gap_revenue: asNumber(
      record.attribution_gap_revenue ?? asRecord(record.attribution_gap).revenue,
    ),
    events_by_name: asCounts(record.events_by_name ?? record.oma_events_by_name, [
      'name',
      'event_name',
      'event',
    ]).map((row) => ({
      name: row.label,
      count: row.count,
    })),
    currency: asString(record.currency),
    demo: asBool(record.demo) || asBool(asRecord(record.demo).labelled),
  };
}

export async function getMeasurement(brandId: string): Promise<MeasurementState> {
  const res = await api<unknown>(
    `/api/v1/ads/measurement?brand_id=${encodeURIComponent(brandId)}`,
    { cache: 'no-store' },
  );
  return parseMeasurementState(res);
}

export async function saveMeasurementConfig(input: {
  brand_id: string;
  meta_dataset_id: string;
  enabled: boolean;
  test_event_code: string;
}): Promise<MeasurementState | null> {
  const res = await api<unknown>('/api/v1/ads/measurement/config', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  const record = unwrap(res);
  return 'config' in record ? parseMeasurementState(res) : null;
}

export async function sendMeasurementTestEvent(
  brandId: string,
  eventName: string,
): Promise<TestEventResult> {
  const res = await api<unknown>('/api/v1/ads/measurement/test-event', {
    method: 'POST',
    body: JSON.stringify({ brand_id: brandId, event_name: eventName }),
  });
  const record = unwrap(res);
  const status = (asString(record.status) ?? '').toLowerCase();
  return {
    ok:
      record.ok === undefined && record.success === undefined
        ? status !== 'failed' && status !== 'error'
        : asBool(record.ok ?? record.success),
    event_name: asString(record.event_name) ?? eventName,
    event_id: asString(record.event_id ?? record.id),
    demo: asBool(record.demo) || asBool(asRecord(record.demo).labelled),
  };
}

export async function createTrackedLink(input: {
  brand_id: string;
  destination_url: string;
  source_medium: string;
  campaign_name: string;
}): Promise<TrackedLink | null> {
  const res = await api<unknown>('/api/v1/ads/measurement/links', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const record = unwrap(res);
  return parseLink(record.link ?? record);
}

export async function listTrackedLinks(brandId: string): Promise<TrackedLink[]> {
  const res = await api<unknown>(
    `/api/v1/ads/measurement/links?brand_id=${encodeURIComponent(brandId)}`,
    { cache: 'no-store' },
  );
  return parseTrackedLinks(res);
}

export async function getMeasurementSummary(
  brandId: string,
  days: number,
): Promise<MeasurementSummary> {
  const res = await api<unknown>(
    `/api/v1/ads/measurement/summary?brand_id=${encodeURIComponent(brandId)}&days=${days}`,
    { cache: 'no-store' },
  );
  return parseMeasurementSummary(res);
}

/** Standard Meta Pixel base code for a dataset id (fallback when the API
 * does not return a snippet yet). */
export function buildPixelSnippet(datasetId: string): string {
  const id = datasetId.replace(/[^0-9A-Za-z_-]/g, '');
  return [
    '<!-- Meta Pixel Code -->',
    '<script>',
    '!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?',
    'n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;',
    "n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;",
    't.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,',
    "document,'script','https://connect.facebook.net/en_US/fbevents.js');",
    `fbq('init', '${id}');`,
    "fbq('track', 'PageView');",
    '</script>',
    `<!-- End Meta Pixel Code (dataset ${id}) -->`,
  ].join('\n');
}

function utmValue(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

/** Append UTM parameters to a destination URL; null when it is not a URL. */
export function buildUtmUrl(
  destination: string,
  utm: { source: string; medium: string; campaign: string },
): string | null {
  try {
    const url = new URL(destination.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (utm.source.trim()) url.searchParams.set('utm_source', utmValue(utm.source));
    if (utm.medium.trim()) url.searchParams.set('utm_medium', utmValue(utm.medium));
    if (utm.campaign.trim()) url.searchParams.set('utm_campaign', utmValue(utm.campaign));
    return url.toString();
  } catch {
    return null;
  }
}

const ALERT_LABEL_KEYS: Record<string, string> = {
  not_configured: 'ads.measurement.alert.notConfigured',
  dataset_not_configured: 'ads.measurement.alert.notConfigured',
  pixel_not_configured: 'ads.measurement.alert.notConfigured',
  capi_not_configured: 'ads.measurement.alert.capiNotConfigured',
  disabled: 'ads.measurement.alert.disabled',
  measurement_disabled: 'ads.measurement.alert.disabled',
  no_events: 'ads.measurement.alert.noEvents',
  no_recent_events: 'ads.measurement.alert.noEvents',
  stale_events: 'ads.measurement.alert.staleEvents',
  tracking_broken: 'ads.measurement.alert.trackingBroken',
  broken_tracking: 'ads.measurement.alert.trackingBroken',
  low_coverage: 'ads.measurement.alert.lowCoverage',
  coverage_low: 'ads.measurement.alert.lowCoverage',
  attribution_gap: 'ads.measurement.alert.attributionGap',
  demo: 'ads.measurement.alert.demo',
};

/** Localized label for a coverage alert code; unknown codes stay generic. */
export function measurementAlertLabel(code: string, t: (key: string) => string): string {
  const key = ALERT_LABEL_KEYS[code.toLowerCase()];
  return key && t(key) !== key ? t(key) : t('ads.measurement.alert.generic');
}

export const MEASUREMENT_TEST_EVENTS = [
  'PageView',
  'ViewContent',
  'Lead',
  'CompleteRegistration',
  'AddToCart',
  'InitiateCheckout',
  'Purchase',
  'Contact',
  'Search',
] as const;
