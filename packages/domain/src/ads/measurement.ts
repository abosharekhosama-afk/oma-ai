/**
 * Measurement centre (Meta Pixel + Conversions API) — pure domain core.
 *
 * One unified OMA event vocabulary mapped to Meta standard events. The same
 * logical event arriving from the browser (Pixel) and from the server (CAPI)
 * carries the SAME event_id and is stored ONCE (unique tenant+brand+
 * event_name+event_id, Meta's own dedup key) with pixelSeen/capiSeen flags.
 *
 * Safety: nothing here sends anything. The CAPI sender factory takes an
 * injected HTTP poster and only performs a real POST when the explicit live
 * gate is on (env OMA_META_CAPI_LIVE=1) AND a dataset id AND an access token
 * are present AND the brand config is enabled. Every other path returns a
 * clearly-labelled simulation result — never a silent fake "sent".
 */

export const MEASUREMENT_EVENTS = [
  'view_product',
  'add_to_cart',
  'begin_checkout',
  'purchase',
  'lead',
  'whatsapp',
  'booking',
  'call',
] as const;
export type MeasurementEventName = (typeof MEASUREMENT_EVENTS)[number];

/** OMA event → Meta standard event (documented mapping). */
export const META_EVENT_MAP: Record<MeasurementEventName, string> = {
  view_product: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
  lead: 'Lead',
  whatsapp: 'Contact',
  booking: 'Schedule',
  call: 'Contact',
};

/** Events counted as conversions in the spend-vs-conversion board. */
export const MEASUREMENT_CONVERSION_EVENTS: readonly MeasurementEventName[] = [
  'purchase',
  'lead',
  'whatsapp',
  'booking',
  'call',
];

export const MEASUREMENT_SOURCES = ['browser', 'server', 'test', 'demo'] as const;
export type MeasurementSource = (typeof MEASUREMENT_SOURCES)[number];

export function isMeasurementEventName(v: unknown): v is MeasurementEventName {
  return typeof v === 'string' && (MEASUREMENT_EVENTS as readonly string[]).includes(v);
}
export function isMeasurementSource(v: unknown): v is MeasurementSource {
  return typeof v === 'string' && (MEASUREMENT_SOURCES as readonly string[]).includes(v);
}
export function metaEventNameFor(name: MeasurementEventName): string {
  return META_EVENT_MAP[name];
}
export function isConversionEvent(name: string): boolean {
  return (MEASUREMENT_CONVERSION_EVENTS as readonly string[]).includes(name);
}

export type MeasurementInputError = { field: string; code: string };
type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: MeasurementInputError[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
function clean(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}
export function isHttpDestination(v: string): boolean {
  if (v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Event ingestion input
// ---------------------------------------------------------------------------

export type MeasurementEventInput = {
  brandId: string;
  eventName: MeasurementEventName;
  eventId: string;
  source: MeasurementSource;
  value: number | null;
  currency: string | null;
  /** Meta content id (product/content reference); free string, not an FK. */
  contentId: string | null;
  campaignId: string | null;
  adCampaignId: string | null;
  url: string | null;
  utm: Record<string, string>;
};

export function parseMeasurementEventInput(raw: unknown): ParseResult<MeasurementEventInput> {
  const errors: MeasurementInputError[] = [];
  if (!isRecord(raw)) return { ok: false, errors: [{ field: 'body', code: 'invalid' }] };
  const brandId = clean(raw.brand_id ?? raw.brandId, 128);
  if (!brandId) errors.push({ field: 'brand_id', code: 'required' });
  const eventName = raw.event_name ?? raw.eventName;
  if (!isMeasurementEventName(eventName)) errors.push({ field: 'event_name', code: 'invalid' });
  const eventId = clean(raw.event_id ?? raw.eventId, 128);
  if (!eventId) errors.push({ field: 'event_id', code: 'required' });
  const source = raw.source ?? 'server';
  if (!isMeasurementSource(source)) errors.push({ field: 'source', code: 'invalid' });

  let value: number | null = null;
  if (raw.value !== undefined && raw.value !== null) {
    const n = typeof raw.value === 'string' ? Number(raw.value) : raw.value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
      errors.push({ field: 'value', code: 'invalid' });
    } else value = Math.round(n * 100) / 100;
  }
  let currency: string | null = null;
  if (raw.currency !== undefined && raw.currency !== null) {
    const c = clean(raw.currency, 3);
    if (!c || !/^[A-Za-z]{3}$/.test(c)) errors.push({ field: 'currency', code: 'invalid' });
    else currency = c.toUpperCase();
  }
  if (value !== null && !currency) currency = 'USD';
  const url = clean(raw.url, 2048);
  if (url && !isHttpDestination(url)) errors.push({ field: 'url', code: 'invalid' });

  const utm: Record<string, string> = {};
  if (isRecord(raw.utm)) {
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      const v = clean(raw.utm[k] ?? raw.utm[k.replace('utm_', '')], 160);
      if (v) utm[k] = v;
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      brandId: brandId as string,
      eventName: eventName as MeasurementEventName,
      eventId: eventId as string,
      source: source as MeasurementSource,
      value,
      currency,
      contentId: clean(raw.content_id ?? raw.contentId, 256),
      campaignId: clean(raw.campaign_id ?? raw.campaignId, 128),
      adCampaignId: clean(raw.ad_campaign_id ?? raw.adCampaignId, 128),
      url,
      utm,
    },
  };
}

/**
 * Dedup flag transition: browser marks pixelSeen, server marks capiSeen.
 * test/demo mark neither (they must never masquerade as real coverage).
 * `deduped` is true when the row already existed before this arrival.
 */
export function measurementSeenFlags(
  existing: { pixelSeen: boolean; capiSeen: boolean } | null,
  source: MeasurementSource,
): { pixelSeen: boolean; capiSeen: boolean; deduped: boolean } {
  return {
    pixelSeen: Boolean(existing?.pixelSeen) || source === 'browser',
    capiSeen: Boolean(existing?.capiSeen) || source === 'server',
    deduped: existing !== null,
  };
}

// ---------------------------------------------------------------------------
// Config input
// ---------------------------------------------------------------------------

export type MeasurementConfigInput = {
  brandId: string;
  metaDatasetId?: string | null;
  enabled?: boolean;
  testEventCode?: string | null;
  /** Plain token from the request; the API encrypts it or refuses. Never echoed. */
  capiToken?: string | null;
};

export function parseMeasurementConfigInput(raw: unknown): ParseResult<MeasurementConfigInput> {
  const errors: MeasurementInputError[] = [];
  if (!isRecord(raw)) return { ok: false, errors: [{ field: 'body', code: 'invalid' }] };
  const brandId = clean(raw.brand_id ?? raw.brandId, 128);
  if (!brandId) errors.push({ field: 'brand_id', code: 'required' });
  const out: MeasurementConfigInput = { brandId: brandId ?? '' };
  if ('meta_dataset_id' in raw || 'metaDatasetId' in raw) {
    const v = raw.meta_dataset_id ?? raw.metaDatasetId;
    if (v === null || v === '') out.metaDatasetId = null;
    else {
      const c = clean(v, 64);
      if (!c || !/^[A-Za-z0-9_-]+$/.test(c))
        errors.push({ field: 'meta_dataset_id', code: 'invalid' });
      else out.metaDatasetId = c;
    }
  }
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') errors.push({ field: 'enabled', code: 'invalid' });
    else out.enabled = raw.enabled;
  }
  if ('test_event_code' in raw || 'testEventCode' in raw) {
    const v = raw.test_event_code ?? raw.testEventCode;
    out.testEventCode = v === null || v === '' ? null : clean(v, 64);
    if (v && !out.testEventCode) errors.push({ field: 'test_event_code', code: 'invalid' });
  }
  const tokenRaw = raw.meta_capi_token ?? raw.capi_token ?? raw.capiToken;
  if (tokenRaw !== undefined) {
    out.capiToken = tokenRaw === null || tokenRaw === '' ? null : clean(tokenRaw, 1024);
    if (tokenRaw && !out.capiToken) errors.push({ field: 'meta_capi_token', code: 'invalid' });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: out };
}

// ---------------------------------------------------------------------------
// UTM builder + tracked links
// ---------------------------------------------------------------------------

export type UtmParams = {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
  term?: string | null;
  content?: string | null;
};

/** Lowercase hyphen slug for UTM values; keeps Arabic letters readable. */
export function utmSlug(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120);
}

/**
 * Append UTM parameters to a destination URL, preserving existing query
 * params and overwriting any utm_* already present. Returns null for a
 * non-http(s) destination.
 */
export function buildUtmUrl(destinationUrl: string, utm: UtmParams): string | null {
  if (!isHttpDestination(destinationUrl)) return null;
  const url = new URL(destinationUrl);
  const entries: Array<[string, string | null | undefined]> = [
    ['utm_source', utm.source],
    ['utm_medium', utm.medium],
    ['utm_campaign', utm.campaign],
    ['utm_term', utm.term],
    ['utm_content', utm.content],
  ];
  for (const [key, val] of entries) {
    const slug = val ? utmSlug(val) : '';
    if (slug) url.searchParams.set(key, slug);
  }
  return url.toString();
}

export type TrackedLinkInput = {
  brandId: string;
  destinationUrl: string;
  utm: Required<{ [K in keyof UtmParams]: string | null }>;
  contentItemId: string | null;
  campaignId: string | null;
  adCampaignId: string | null;
};

export function parseTrackedLinkInput(raw: unknown): ParseResult<TrackedLinkInput> {
  const errors: MeasurementInputError[] = [];
  if (!isRecord(raw)) return { ok: false, errors: [{ field: 'body', code: 'invalid' }] };
  const brandId = clean(raw.brand_id ?? raw.brandId, 128);
  if (!brandId) errors.push({ field: 'brand_id', code: 'required' });
  const destinationUrl = clean(raw.destination_url ?? raw.destinationUrl, 2048);
  if (!destinationUrl || !isHttpDestination(destinationUrl)) {
    errors.push({ field: 'destination_url', code: 'invalid' });
  }
  // source_medium accepts "facebook/cpc" shorthand.
  let source = clean(raw.utm_source ?? raw.source, 120);
  let medium = clean(raw.utm_medium ?? raw.medium, 120);
  const sourceMedium = clean(raw.source_medium ?? raw.sourceMedium, 240);
  if (sourceMedium) {
    const [s, m] = sourceMedium.split('/');
    if (!source) source = clean(s, 120);
    if (!medium) medium = clean(m, 120);
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      brandId: brandId as string,
      destinationUrl: destinationUrl as string,
      utm: {
        source: source ?? 'oma',
        medium: medium ?? 'referral',
        campaign: clean(raw.campaign_name ?? raw.utm_campaign ?? raw.campaign, 160),
        term: clean(raw.utm_term ?? raw.term, 120),
        content: clean(raw.utm_content ?? raw.utmContent, 160),
      },
      contentItemId: clean(raw.content_id ?? raw.contentItemId, 128),
      campaignId: clean(raw.campaign_id ?? raw.campaignId, 128),
      adCampaignId: clean(raw.ad_campaign_id ?? raw.adCampaignId, 128),
    },
  };
}

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Short tracked-link slug from injected randomness (testable). */
export function trackedLinkSlug(random: () => number = Math.random, length = 8): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SLUG_ALPHABET[Math.floor(random() * SLUG_ALPHABET.length) % SLUG_ALPHABET.length];
  }
  return out;
}
export function isTrackedLinkSlug(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z0-9]{4,32}$/.test(v);
}

// ---------------------------------------------------------------------------
// Meta Pixel snippet / config
// ---------------------------------------------------------------------------

export type MetaPixelConfig = {
  dataset_id: string | null;
  enabled: boolean;
  /** Browser snippet to paste on the brand site; null until a dataset is set. */
  snippet: string | null;
  events: Array<{ oma_event: MeasurementEventName; meta_event: string }>;
  dedup_note: string;
};

export function buildMetaPixelConfig(datasetId: string | null, enabled: boolean): MetaPixelConfig {
  const snippet = datasetId
    ? [
        '<!-- OMA measurement: Meta Pixel (dataset ' + datasetId + ') -->',
        '<script>',
        '!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?',
        'n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;',
        'n.push=n;n.loaded=!0;n.version="2.0";n.queue=[];t=b.createElement(e);t.async=!0;',
        't.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,',
        'document,"script","https://connect.facebook.net/en_US/fbevents.js");',
        `fbq("init","${datasetId}");`,
        'fbq("track","PageView");',
        '// Send the SAME event_id to OMA (source:"browser") and to the server',
        '// (source:"server") so Pixel + Conversions API dedupe into one event:',
        '// fbq("track","Purchase",{value:100,currency:"USD"},{eventID:"<event_id>"});',
        '</script>',
      ].join('\n')
    : null;
  return {
    dataset_id: datasetId,
    enabled,
    snippet,
    events: MEASUREMENT_EVENTS.map((e) => ({ oma_event: e, meta_event: META_EVENT_MAP[e] })),
    dedup_note:
      'Use one event_id per logical event in fbq(...,{eventID}) and in the OMA server event; OMA stores it once with pixel/capi flags and Meta dedupes on event_name+event_id.',
  };
}

// ---------------------------------------------------------------------------
// Conversions API payload + sender
// ---------------------------------------------------------------------------

export type CapiEventLike = {
  eventName: MeasurementEventName;
  eventId: string;
  source: MeasurementSource;
  value?: number | null;
  currency?: string | null;
  contentId?: string | null;
  url?: string | null;
  occurredAt: Date;
};

function capiActionSource(event: CapiEventLike): string {
  if (event.eventName === 'whatsapp') return 'chat';
  if (event.eventName === 'call') return 'phone_call';
  if (event.source === 'test' || event.source === 'demo') return 'system_generated';
  return 'website';
}

export function buildMetaCapiPayload(
  event: CapiEventLike,
  opts: { testEventCode?: string | null } = {},
): Record<string, unknown> {
  const customData: Record<string, unknown> = {};
  if (event.value !== null && event.value !== undefined) customData.value = event.value;
  if (event.currency) customData.currency = event.currency;
  if (event.contentId) {
    customData.content_ids = [event.contentId];
    customData.content_type = 'product';
  }
  const data: Record<string, unknown> = {
    event_name: META_EVENT_MAP[event.eventName],
    event_time: Math.floor(event.occurredAt.getTime() / 1000),
    event_id: event.eventId,
    action_source: capiActionSource(event),
    custom_data: customData,
  };
  if (event.url) data.event_source_url = event.url;
  const payload: Record<string, unknown> = { data: [data] };
  if (opts.testEventCode) payload.test_event_code = opts.testEventCode;
  return payload;
}

/** Explicit live gate: OMA_META_CAPI_LIVE=1 in the environment. Default off. */
export function metaCapiLiveGateFromEnv(env: Record<string, string | undefined>): boolean {
  return (env.OMA_META_CAPI_LIVE ?? '').trim() === '1';
}

export type CapiSendResult = {
  status: 'sent' | 'simulated' | 'failed' | 'skipped';
  /** True when nothing left the building; always labelled as such. */
  simulated: boolean;
  label: string;
  http_status?: number;
  error?: string;
};

export type CapiHttpPost = (
  url: string,
  body: Record<string, unknown>,
) => Promise<{ status: number; body?: unknown }>;

/**
 * Injectable CAPI sender. A real POST happens only when liveGate && enabled
 * && datasetId && accessToken are all present; otherwise the payload is
 * built and returned as a labelled simulation (demo/test traffic included).
 */
export function createMetaCapiSender(deps: {
  httpPost: CapiHttpPost;
  liveGate: boolean;
  graphVersion?: string;
}) {
  return async function sendCapiEvent(input: {
    event: CapiEventLike;
    datasetId: string | null;
    accessToken: string | null;
    enabled: boolean;
    testEventCode?: string | null;
  }): Promise<CapiSendResult & { payload: Record<string, unknown> }> {
    const payload = buildMetaCapiPayload(input.event, {
      testEventCode: input.event.source === 'test' ? input.testEventCode : null,
    });
    const missing: string[] = [];
    if (!deps.liveGate) missing.push('live gate OMA_META_CAPI_LIVE=1 is off');
    if (!input.enabled) missing.push('measurement config is disabled');
    if (!input.datasetId) missing.push('no Meta dataset id configured');
    if (!input.accessToken) missing.push('no CAPI access token configured');
    if (input.event.source === 'demo') missing.push('demo events are never sent');
    if (input.event.source === 'test' && !input.testEventCode) {
      missing.push('test events need a test_event_code to go live');
    }
    if (missing.length) {
      return {
        status: 'simulated',
        simulated: true,
        label: `SIMULATED — not sent to Meta (${missing.join('; ')})`,
        payload,
      };
    }
    const version = deps.graphVersion ?? 'v21.0';
    const url =
      `https://graph.facebook.com/${version}/${encodeURIComponent(input.datasetId as string)}/events` +
      `?access_token=${encodeURIComponent(input.accessToken as string)}`;
    try {
      const res = await deps.httpPost(url, payload);
      if (res.status >= 200 && res.status < 300) {
        return {
          status: 'sent',
          simulated: false,
          label: input.event.source === 'test' ? 'Sent to Meta Test Events' : 'Sent to Meta CAPI',
          http_status: res.status,
          payload,
        };
      }
      return {
        status: 'failed',
        simulated: false,
        label: 'Meta CAPI rejected the event',
        http_status: res.status,
        error: `http_${res.status}`,
        payload,
      };
    } catch (err) {
      return {
        status: 'failed',
        simulated: false,
        label: 'Meta CAPI request failed',
        error: String((err as Error)?.message ?? err).slice(0, 200),
        payload,
      };
    }
  };
}

// ---------------------------------------------------------------------------
// Coverage + broken-tracking alerts
// ---------------------------------------------------------------------------

export type MeasurementAlert = {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message_en: string;
  message_ar: string;
};

export type MeasurementCoverageInput = {
  configured: boolean;
  enabled: boolean;
  datasetId: string | null;
  tokenConfigured: boolean;
  liveGate: boolean;
  /** Latest real (browser/server) event time, null when none ever. */
  lastEventAt: Date | null;
  eventsLast7d: number;
  /** Events in window seen from both pixel and capi. */
  pairedEvents: number;
  totalEventsWindow: number;
  lastSendStatus: string | null;
  now: Date;
  /** Hours without a real event before tracking counts as broken. */
  staleAfterHours?: number;
};

export function assessMeasurementCoverage(input: MeasurementCoverageInput): {
  status: 'not_configured' | 'disabled' | 'broken' | 'warning' | 'healthy';
  alerts: MeasurementAlert[];
  paired_pct: number | null;
} {
  const alerts: MeasurementAlert[] = [];
  const staleAfter = input.staleAfterHours ?? 48;
  if (!input.configured || !input.datasetId) {
    alerts.push({
      code: 'not_configured',
      severity: 'warning',
      message_en: 'Meta dataset is not configured for this brand yet.',
      message_ar: 'لم يتم إعداد مجموعة بيانات Meta لهذه العلامة بعد.',
    });
  }
  if (input.configured && !input.enabled) {
    alerts.push({
      code: 'disabled',
      severity: 'info',
      message_en: 'Measurement is disabled for this brand.',
      message_ar: 'القياس معطّل لهذه العلامة.',
    });
  }
  if (input.datasetId && !input.tokenConfigured) {
    alerts.push({
      code: 'no_token',
      severity: 'warning',
      message_en: 'No Conversions API token configured; server events stay simulated.',
      message_ar: 'لا يوجد رمز Conversions API؛ أحداث الخادم تبقى محاكاة.',
    });
  }
  if (input.enabled && input.datasetId && input.tokenConfigured && !input.liveGate) {
    alerts.push({
      code: 'live_gate_off',
      severity: 'info',
      message_en: 'Live sending gate (OMA_META_CAPI_LIVE=1) is off; sends are simulated.',
      message_ar: 'بوابة الإرسال الحي مغلقة؛ الإرسال محاكاة فقط.',
    });
  }
  let broken = false;
  if (input.enabled && input.datasetId) {
    if (!input.lastEventAt) {
      broken = true;
      alerts.push({
        code: 'no_events_ever',
        severity: 'critical',
        message_en:
          'Measurement is enabled but no real event has ever arrived — tracking may be broken.',
        message_ar: 'القياس مفعّل لكن لم يصل أي حدث حقيقي أبداً — قد يكون التتبع مكسوراً.',
      });
    } else if (input.now.getTime() - input.lastEventAt.getTime() > staleAfter * 3600_000) {
      broken = true;
      alerts.push({
        code: 'no_recent_events',
        severity: 'critical',
        message_en: `No real event in over ${staleAfter} hours — tracking may be broken.`,
        message_ar: `لا أحداث حقيقية منذ أكثر من ${staleAfter} ساعة — قد يكون التتبع مكسوراً.`,
      });
    }
  }
  if (input.lastSendStatus === 'failed') {
    broken = true;
    alerts.push({
      code: 'send_failed',
      severity: 'critical',
      message_en: 'The last Conversions API send failed.',
      message_ar: 'فشل آخر إرسال إلى Conversions API.',
    });
  }
  const pairedPct =
    input.totalEventsWindow > 0
      ? Math.round((input.pairedEvents / input.totalEventsWindow) * 1000) / 10
      : null;
  const status = broken
    ? 'broken'
    : !input.configured || !input.datasetId
      ? 'not_configured'
      : !input.enabled
        ? 'disabled'
        : alerts.some((a) => a.severity === 'warning')
          ? 'warning'
          : 'healthy';
  return { status, alerts, paired_pct: pairedPct };
}

// ---------------------------------------------------------------------------
// Spend vs conversion summary (platform metrics vs OMA events)
// ---------------------------------------------------------------------------

export type MeasurementMetricRow = {
  spend: number;
  conversions: number;
  revenue: number;
  source: string;
};
export type MeasurementEventRow = {
  eventName: string;
  source: string;
  value: number | null;
  pixelSeen: boolean;
  capiSeen: boolean;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function summarizeMeasurement(input: {
  metrics: MeasurementMetricRow[];
  events: MeasurementEventRow[];
  days: number;
}) {
  const spend = round2(input.metrics.reduce((t, m) => t + m.spend, 0));
  const platformConversions = input.metrics.reduce((t, m) => t + m.conversions, 0);
  const platformRevenue = round2(input.metrics.reduce((t, m) => t + m.revenue, 0));
  const demoMetrics = input.metrics.some((m) => m.source === 'demo');

  const real = input.events.filter((e) => e.source === 'browser' || e.source === 'server');
  const demoEvents = input.events.filter((e) => e.source === 'demo').length;
  const testEvents = input.events.filter((e) => e.source === 'test').length;
  const omaConversions = real.filter((e) => isConversionEvent(e.eventName)).length;
  const omaRevenue = round2(
    real.filter((e) => e.eventName === 'purchase').reduce((t, e) => t + (e.value ?? 0), 0),
  );
  const byName: Record<string, number> = {};
  for (const e of real) byName[e.eventName] = (byName[e.eventName] ?? 0) + 1;
  const paired = real.filter((e) => e.pixelSeen && e.capiSeen).length;

  const conversionGap = platformConversions - omaConversions;
  return {
    days: input.days,
    spend,
    platform_conversions: platformConversions,
    platform_revenue: platformRevenue,
    oma_events: real.length,
    oma_conversions: omaConversions,
    oma_revenue: omaRevenue,
    oma_events_by_name: byName,
    paired_pixel_capi_events: paired,
    attribution_gap: {
      conversions: conversionGap,
      revenue: round2(platformRevenue - omaRevenue),
      conversion_gap_pct:
        platformConversions > 0
          ? Math.round((conversionGap / platformConversions) * 1000) / 10
          : null,
      note_en:
        'Platform-reported conversions minus OMA-measured conversions. A positive gap usually means attribution-window or tracking-coverage differences, not necessarily lost sales.',
      note_ar:
        'تحويلات المنصة ناقص تحويلات OMA المقاسة. الفرق الموجب يعني غالباً اختلاف نافذة الإسناد أو تغطية التتبع، وليس بالضرورة مبيعات ضائعة.',
    },
    cost_per_oma_conversion: omaConversions > 0 ? round2(spend / omaConversions) : null,
    roas_oma: spend > 0 ? Math.round((omaRevenue / spend) * 100) / 100 : null,
    demo: {
      labelled: demoMetrics || demoEvents > 0,
      demo_metrics: demoMetrics,
      demo_events: demoEvents,
      test_events: testEvents,
      label_en:
        demoMetrics || demoEvents > 0
          ? 'Includes DEMO data (simulated metrics/events) — not real spend or sales.'
          : null,
      label_ar:
        demoMetrics || demoEvents > 0
          ? 'يشمل بيانات تجريبية (Demo) محاكاة — ليست صرفاً أو مبيعات حقيقية.'
          : null,
    },
  };
}
