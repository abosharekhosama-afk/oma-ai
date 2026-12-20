/**
 * Ads & Promotion (paid campaigns) — provider-neutral domain core.
 *
 * Distinct from the organic `Campaign` model and from strategy-level
 * `PaidSpendEntry` actuals: an AdCampaign is a promotable paid unit with its
 * own budget, audience, creative snapshot, approval lifecycle and daily
 * metrics. Live delivery is NOT implemented here (DEC-016:
 * product-first, integrations last): the demo adapter produces deterministic
 * simulated metrics, and the live adapter refuses honestly until a connected
 * ad account + provider configuration exist. No real ad spend can happen
 * through this module.
 */

export const AD_PLATFORMS = ['meta', 'google', 'tiktok', 'linkedin'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const AD_OBJECTIVES = ['traffic', 'engagement', 'leads', 'sales', 'awareness'] as const;
export type AdObjective = (typeof AD_OBJECTIVES)[number];

export const AD_CAMPAIGN_STATUSES = [
  'draft',
  'pending_approval',
  'paused',
  'active',
  'completed',
  'archived',
] as const;
export type AdCampaignStatus = (typeof AD_CAMPAIGN_STATUSES)[number];

export const AD_MODES = ['demo', 'live'] as const;
export type AdMode = (typeof AD_MODES)[number];

export const AD_ORIGINS = ['oma', 'platform'] as const;
export type AdOrigin = (typeof AD_ORIGINS)[number];

export const AD_DESTINATION_TYPES = ['url', 'whatsapp'] as const;
export type AdDestinationType = (typeof AD_DESTINATION_TYPES)[number];

export function isAdDestinationType(v: unknown): v is AdDestinationType {
  return typeof v === 'string' && (AD_DESTINATION_TYPES as readonly string[]).includes(v);
}

export const AD_TRANSITION_ACTIONS = [
  'submit',
  'approve',
  'reject',
  'activate',
  'pause',
  'resume',
  'complete',
  'duplicate',
  'archive',
] as const;
export type AdTransitionAction = (typeof AD_TRANSITION_ACTIONS)[number];

export const AD_GENDERS = ['all', 'female', 'male'] as const;
export type AdGender = (typeof AD_GENDERS)[number];

export type AdAudience = {
  locations: string[];
  ageMin: number;
  ageMax: number;
  genders: AdGender[];
  interests: string[];
  languages: string[];
};

export type AdCreative = {
  title: string | null;
  caption: string | null;
  imageUrl: string | null;
};

export type AdCampaignInput = {
  brandId: string;
  contentItemId: string | null;
  name: string;
  platform: AdPlatform;
  objective: AdObjective;
  budgetTotal: number;
  budgetDaily: number | null;
  currency: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD */
  endDate: string;
  audience: AdAudience;
  destinationUrl: string | null;
  destinationType: AdDestinationType;
  /** E.164-ish digits for click-to-WhatsApp; required when destinationType=whatsapp at activation. */
  whatsappNumber: string | null;
  creative: AdCreative;
};

export type AdInputError = { field: string; code: string };

export function isAdPlatform(v: unknown): v is AdPlatform {
  return typeof v === 'string' && (AD_PLATFORMS as readonly string[]).includes(v);
}
export function isAdObjective(v: unknown): v is AdObjective {
  return typeof v === 'string' && (AD_OBJECTIVES as readonly string[]).includes(v);
}
export function isAdCampaignStatus(v: unknown): v is AdCampaignStatus {
  return typeof v === 'string' && (AD_CAMPAIGN_STATUSES as readonly string[]).includes(v);
}
export function isAdMode(v: unknown): v is AdMode {
  return typeof v === 'string' && (AD_MODES as readonly string[]).includes(v);
}
export function isAdTransitionAction(v: unknown): v is AdTransitionAction {
  return typeof v === 'string' && (AD_TRANSITION_ACTIONS as readonly string[]).includes(v);
}

/** Active-campaign allowance per plan code; null = unlimited. */
export const AD_ACTIVE_LIMIT_BY_PLAN: Record<string, number | null> = {
  starter: 3,
  pro: 20,
  agency: null,
};

export function adActiveLimitForPlan(planCode: string): number | null {
  return planCode in AD_ACTIVE_LIMIT_BY_PLAN ? (AD_ACTIVE_LIMIT_BY_PLAN[planCode] ?? null) : 3;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const MAX_NAME = 160;
const MAX_LOCATIONS = 50;
const MAX_INTERESTS = 50;
const MAX_LANGUAGES = 20;
const MAX_GENDERS = 3;
const MAX_ITEM_LENGTH = 120;
const MAX_CREATIVE_TITLE = 200;
const MAX_CREATIVE_CAPTION = 2000;
const MAX_URL_LENGTH = 2048;
export const AD_AGE_MIN = 13;
export const AD_AGE_MAX = 65;

function cleanString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function cleanStringArray(
  v: unknown,
  field: string,
  maxItems: number,
  errors: AdInputError[],
): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    errors.push({ field, code: 'invalid' });
    return [];
  }
  if (v.length > maxItems) errors.push({ field, code: 'too_many' });
  const out: string[] = [];
  for (const item of v.slice(0, maxItems)) {
    const cleaned = cleanString(item, MAX_ITEM_LENGTH);
    if (!cleaned) {
      errors.push({ field, code: 'invalid_item' });
      continue;
    }
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function parseMoney(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

/** Strict YYYY-MM-DD that is also a real calendar date. */
export function isAdDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function isHttpUrl(v: string): boolean {
  if (v.length > MAX_URL_LENGTH) return false;
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function defaultAdAudience(): AdAudience {
  return { locations: [], ageMin: 18, ageMax: 65, genders: ['all'], interests: [], languages: [] };
}

export function parseAdAudience(raw: unknown, errors: AdInputError[]): AdAudience {
  const audience = defaultAdAudience();
  if (raw === undefined || raw === null) return audience;
  if (!isRecord(raw)) {
    errors.push({ field: 'audience', code: 'invalid' });
    return audience;
  }
  audience.locations = cleanStringArray(raw.locations, 'audience.locations', MAX_LOCATIONS, errors);
  audience.interests = cleanStringArray(raw.interests, 'audience.interests', MAX_INTERESTS, errors);
  audience.languages = cleanStringArray(raw.languages, 'audience.languages', MAX_LANGUAGES, errors);

  const ageMinRaw = raw.age_min ?? raw.ageMin;
  const ageMaxRaw = raw.age_max ?? raw.ageMax;
  if (ageMinRaw !== undefined && ageMinRaw !== null) {
    if (typeof ageMinRaw !== 'number' || !Number.isInteger(ageMinRaw)) {
      errors.push({ field: 'audience.age_min', code: 'invalid' });
    } else {
      audience.ageMin = ageMinRaw;
    }
  }
  if (ageMaxRaw !== undefined && ageMaxRaw !== null) {
    if (typeof ageMaxRaw !== 'number' || !Number.isInteger(ageMaxRaw)) {
      errors.push({ field: 'audience.age_max', code: 'invalid' });
    } else {
      audience.ageMax = ageMaxRaw;
    }
  }
  if (audience.ageMin < AD_AGE_MIN || audience.ageMin > AD_AGE_MAX) {
    errors.push({ field: 'audience.age_min', code: 'out_of_range' });
  }
  if (audience.ageMax < AD_AGE_MIN || audience.ageMax > AD_AGE_MAX) {
    errors.push({ field: 'audience.age_max', code: 'out_of_range' });
  }
  if (audience.ageMin > audience.ageMax) {
    errors.push({ field: 'audience.age_min', code: 'greater_than_age_max' });
  }

  if (raw.genders !== undefined && raw.genders !== null) {
    if (!Array.isArray(raw.genders) || raw.genders.length > MAX_GENDERS) {
      errors.push({ field: 'audience.genders', code: 'invalid' });
    } else {
      const genders: AdGender[] = [];
      for (const g of raw.genders) {
        if (typeof g === 'string' && (AD_GENDERS as readonly string[]).includes(g)) {
          if (!genders.includes(g as AdGender)) genders.push(g as AdGender);
        } else {
          errors.push({ field: 'audience.genders', code: 'invalid_item' });
        }
      }
      audience.genders = genders.length ? genders : ['all'];
    }
  }
  return audience;
}

/** Parse a stored audience JSON blob; invalid fields fall back to defaults. */
export function parseStoredAdAudience(raw: unknown): AdAudience {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw || '{}');
    } catch {
      return defaultAdAudience();
    }
  }
  if (!isRecord(value)) return defaultAdAudience();
  // Stored form is camelCase; normalize to the wire shape before parsing.
  return parseAdAudience(
    {
      locations: value.locations,
      age_min: value.ageMin ?? value.age_min,
      age_max: value.ageMax ?? value.age_max,
      genders: value.genders,
      interests: value.interests,
      languages: value.languages,
    },
    [],
  );
}

export function parseAdCreative(raw: unknown, errors: AdInputError[]): AdCreative {
  const creative: AdCreative = { title: null, caption: null, imageUrl: null };
  if (raw === undefined || raw === null) return creative;
  if (!isRecord(raw)) {
    errors.push({ field: 'creative', code: 'invalid' });
    return creative;
  }
  creative.title = cleanString(raw.title, MAX_CREATIVE_TITLE) ?? null;
  creative.caption = cleanString(raw.caption, MAX_CREATIVE_CAPTION) ?? null;
  const imageUrl = cleanString(raw.image_url ?? raw.imageUrl, MAX_URL_LENGTH);
  if (imageUrl) {
    // Same-origin media paths (e.g. /api/v1/media/:id/view) are valid creative images.
    if (isHttpUrl(imageUrl) || imageUrl.startsWith('/')) {
      creative.imageUrl = imageUrl;
    } else {
      errors.push({ field: 'creative.image_url', code: 'invalid_url' });
    }
  }
  return creative;
}

export function parseStoredAdCreative(raw: unknown): AdCreative {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw || '{}');
    } catch {
      return { title: null, caption: null, imageUrl: null };
    }
  }
  if (!isRecord(value)) return { title: null, caption: null, imageUrl: null };
  return parseAdCreative(
    { title: value.title, caption: value.caption, image_url: value.imageUrl ?? value.image_url },
    [],
  );
}

/**
 * Validate a create payload (snake_case wire shape). PATCH merges with the
 * stored row first, then runs this same full validation.
 */
export function parseAdCampaignInput(
  body: Record<string, unknown>,
): { ok: true; value: AdCampaignInput } | { ok: false; errors: AdInputError[] } {
  const errors: AdInputError[] = [];

  const brandId = cleanString(body.brand_id, 128);
  if (!brandId) errors.push({ field: 'brand_id', code: 'required' });
  const contentItemId = cleanString(body.content_item_id, 128) ?? null;
  const name = cleanString(body.name, MAX_NAME);
  if (!name) errors.push({ field: 'name', code: 'required' });

  if (!isAdPlatform(body.platform)) errors.push({ field: 'platform', code: 'invalid' });
  if (!isAdObjective(body.objective)) errors.push({ field: 'objective', code: 'invalid' });

  const budgetTotal = parseMoney(body.budget_total);
  if (budgetTotal === null || budgetTotal <= 0) {
    errors.push({ field: 'budget_total', code: 'must_be_positive' });
  }
  let budgetDaily: number | null = null;
  if (body.budget_daily !== undefined && body.budget_daily !== null && body.budget_daily !== '') {
    budgetDaily = parseMoney(body.budget_daily);
    if (budgetDaily === null || budgetDaily <= 0) {
      errors.push({ field: 'budget_daily', code: 'must_be_positive' });
      budgetDaily = null;
    } else if (budgetTotal !== null && budgetTotal > 0 && budgetDaily > budgetTotal) {
      errors.push({ field: 'budget_daily', code: 'greater_than_budget_total' });
    }
  }

  const currencyRaw = cleanString(body.currency, 8);
  const currency = currencyRaw ? currencyRaw.toUpperCase() : 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) errors.push({ field: 'currency', code: 'invalid' });

  const startDate = body.start_date;
  const endDate = body.end_date;
  if (!isAdDateString(startDate)) errors.push({ field: 'start_date', code: 'invalid' });
  if (!isAdDateString(endDate)) errors.push({ field: 'end_date', code: 'invalid' });
  if (isAdDateString(startDate) && isAdDateString(endDate) && startDate > endDate) {
    errors.push({ field: 'end_date', code: 'before_start_date' });
  }

  let destinationUrl: string | null = null;
  const destinationRaw = cleanString(body.destination_url, MAX_URL_LENGTH);
  if (destinationRaw) {
    if (isHttpUrl(destinationRaw)) destinationUrl = destinationRaw;
    else errors.push({ field: 'destination_url', code: 'invalid_url' });
  }

  let destinationType: AdDestinationType = 'url';
  if (body.destination_type !== undefined && body.destination_type !== null) {
    if (isAdDestinationType(body.destination_type)) destinationType = body.destination_type;
    else errors.push({ field: 'destination_type', code: 'invalid' });
  }
  let whatsappNumber: string | null = null;
  const whatsappRaw = cleanString(body.whatsapp_number, 32);
  if (whatsappRaw) {
    const digits = whatsappRaw.replace(/[^0-9]/g, '');
    if (digits.length >= 7 && digits.length <= 15) whatsappNumber = digits;
    else errors.push({ field: 'whatsapp_number', code: 'invalid' });
  }
  // WhatsApp number may come from connected assets; activation enforces presence.
  const audience = parseAdAudience(body.audience, errors);
  const creative = parseAdCreative(body.creative, errors);

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      brandId: brandId!,
      contentItemId,
      name: name!,
      platform: body.platform as AdPlatform,
      objective: body.objective as AdObjective,
      budgetTotal: budgetTotal!,
      budgetDaily,
      currency,
      startDate: startDate as string,
      endDate: endDate as string,
      audience,
      destinationUrl,
      destinationType,
      whatsappNumber,
      creative,
    },
  };
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Server-authoritative transitions. `approve` lands on `paused` (approved and
 * ready, never auto-spending); activation is a separate explicit step so the
 * mode (demo vs live) and account checks happen at spend time. `duplicate`
 * is allowed from any status and produces a new draft (handled by the API).
 */
export const AD_TRANSITIONS: Record<
  AdTransitionAction,
  { from: AdCampaignStatus[]; to: AdCampaignStatus }
> = {
  submit: { from: ['draft'], to: 'pending_approval' },
  approve: { from: ['pending_approval'], to: 'paused' },
  reject: { from: ['pending_approval'], to: 'draft' },
  activate: { from: ['paused'], to: 'active' },
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  complete: { from: ['active', 'paused'], to: 'completed' },
  duplicate: {
    from: ['draft', 'pending_approval', 'paused', 'active', 'completed'],
    to: 'draft',
  },
  archive: {
    from: ['draft', 'pending_approval', 'paused', 'active', 'completed'],
    to: 'archived',
  },
};

export function adTransitionTarget(
  status: AdCampaignStatus,
  action: AdTransitionAction,
): AdCampaignStatus | null {
  const rule = AD_TRANSITIONS[action];
  return rule.from.includes(status) ? rule.to : null;
}

/** Editing is allowed only before approval completes or while paused. */
export function adCampaignEditable(status: AdCampaignStatus): boolean {
  return status === 'draft' || status === 'paused';
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export type AdMetricRow = {
  /** YYYY-MM-DD */
  date: string;
  impressions: number;
  reach: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
  source: string;
};

export type AdMetricsSummary = {
  impressions: number;
  reach: number;
  clicks: number;
  /** clicks / impressions, 0..1 */
  ctr: number;
  /** spend / clicks */
  cpc: number;
  /** spend / impressions * 1000 */
  cpm: number;
  spend: number;
  conversions: number;
  revenue: number;
  /** revenue / spend */
  roas: number;
};

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export function deriveAdMetrics(input: {
  impressions: number;
  reach: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}): AdMetricsSummary {
  const { impressions, reach, clicks, spend, conversions, revenue } = input;
  return {
    impressions,
    reach,
    clicks,
    ctr: impressions > 0 ? round(clicks / impressions, 6) : 0,
    cpc: clicks > 0 ? round(spend / clicks, 4) : 0,
    cpm: impressions > 0 ? round((spend / impressions) * 1000, 4) : 0,
    spend: round(spend, 2),
    conversions,
    revenue: round(revenue, 2),
    roas: spend > 0 ? round(revenue / spend, 4) : 0,
  };
}

export function aggregateAdMetrics(rows: AdMetricRow[]): AdMetricsSummary {
  const totals = { impressions: 0, reach: 0, clicks: 0, spend: 0, conversions: 0, revenue: 0 };
  for (const row of rows) {
    totals.impressions += row.impressions;
    totals.reach += row.reach;
    totals.clicks += row.clicks;
    totals.spend += row.spend;
    totals.conversions += row.conversions;
    totals.revenue += row.revenue;
  }
  return deriveAdMetrics(totals);
}

// ---------------------------------------------------------------------------
// Deterministic demo metrics
// ---------------------------------------------------------------------------

/** FNV-1a hash → stable seed for (campaign, date) demo generation. */
function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32 PRNG: tiny, deterministic, good enough for simulated metrics. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function adDateRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  while (cursor.getTime() <= end.getTime() && dates.length < 366) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

const PLATFORM_CPM: Record<AdPlatform, number> = {
  meta: 9,
  google: 14,
  tiktok: 6,
  linkedin: 32,
};
const OBJECTIVE_CTR: Record<AdObjective, number> = {
  traffic: 0.021,
  engagement: 0.034,
  leads: 0.014,
  sales: 0.016,
  awareness: 0.008,
};
const OBJECTIVE_CONVERSION_RATE: Record<AdObjective, number> = {
  traffic: 0.02,
  engagement: 0.01,
  leads: 0.09,
  sales: 0.045,
  awareness: 0.004,
};

/**
 * Deterministic simulated daily metrics for demo mode. Same campaign + dates
 * always produce the same rows (sync is idempotent), daily spend never
 * exceeds the daily budget (or the even split of the total when no daily
 * budget is set) and cumulative spend never exceeds the total budget. The
 * funnel stays plausible: reach <= impressions, clicks <= impressions,
 * conversions <= clicks.
 */
export function generateDemoAdMetrics(input: {
  campaignId: string;
  platform: AdPlatform;
  objective: AdObjective;
  budgetTotal: number;
  budgetDaily: number | null;
  startDate: string;
  /** Inclusive last day to generate (already clamped to min(today, end)). */
  throughDate: string;
}): AdMetricRow[] {
  if (input.throughDate < input.startDate) return [];
  const dates = adDateRange(input.startDate, input.throughDate);
  const dailyCap =
    input.budgetDaily ?? Math.max(0.01, input.budgetTotal / Math.max(1, dates.length));
  const rows: AdMetricRow[] = [];
  let spentSoFar = 0;
  for (const date of dates) {
    const remaining = input.budgetTotal - spentSoFar;
    if (remaining <= 0) {
      rows.push({
        date,
        impressions: 0,
        reach: 0,
        clicks: 0,
        spend: 0,
        conversions: 0,
        revenue: 0,
        source: 'demo',
      });
      continue;
    }
    const rand = seededRandom(hashSeed(`${input.campaignId}:${date}`));
    // Spend 55–100% of the daily cap, never past the remaining total.
    const spend = round(Math.min(dailyCap * (0.55 + rand() * 0.45), remaining), 2);
    spentSoFar = round(spentSoFar + spend, 2);
    const cpm = PLATFORM_CPM[input.platform] * (0.75 + rand() * 0.6);
    const impressions = Math.max(0, Math.round((spend / cpm) * 1000));
    const reach = Math.min(impressions, Math.round(impressions * (0.62 + rand() * 0.3)));
    const ctr = OBJECTIVE_CTR[input.objective] * (0.7 + rand() * 0.7);
    const clicks = Math.min(impressions, Math.round(impressions * ctr));
    const conversionRate = OBJECTIVE_CONVERSION_RATE[input.objective] * (0.6 + rand() * 0.9);
    const conversions = Math.min(clicks, Math.round(clicks * conversionRate));
    const revenuePerConversion = 18 + rand() * 90;
    const revenue = round(conversions * revenuePerConversion, 2);
    rows.push({ date, impressions, reach, clicks, spend, conversions, revenue, source: 'demo' });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Provider adapters
// ---------------------------------------------------------------------------

export type AdProviderCampaignRef = {
  campaignId: string;
  platform: AdPlatform;
  objective: AdObjective;
  budgetTotal: number;
  budgetDaily: number | null;
  startDate: string;
  endDate: string;
};

export type AdProviderResult =
  | { ok: true; mode: AdMode; metrics: AdMetricRow[] }
  | { ok: false; code: 'AD_ACCOUNT_NOT_CONNECTED' | 'AD_PROVIDER_NOT_CONFIGURED'; message: string };

/**
 * Port for ad-platform delivery/metrics. The demo adapter simulates; the
 * live adapter refuses until the final integration phase wires a real
 * provider (DEC-016). Implementations must never spend without a connected
 * account and explicit human approval upstream.
 */
export interface AdProviderAdapter {
  readonly mode: AdMode;
  activate(campaign: AdProviderCampaignRef, throughDate: string): Promise<AdProviderResult>;
  syncMetrics(campaign: AdProviderCampaignRef, throughDate: string): Promise<AdProviderResult>;
}

export class DemoAdProviderAdapter implements AdProviderAdapter {
  readonly mode = 'demo' as const;

  async activate(campaign: AdProviderCampaignRef, throughDate: string): Promise<AdProviderResult> {
    return { ok: true, mode: 'demo', metrics: this.metrics(campaign, throughDate) };
  }

  async syncMetrics(
    campaign: AdProviderCampaignRef,
    throughDate: string,
  ): Promise<AdProviderResult> {
    return { ok: true, mode: 'demo', metrics: this.metrics(campaign, throughDate) };
  }

  private metrics(campaign: AdProviderCampaignRef, throughDate: string): AdMetricRow[] {
    return generateDemoAdMetrics({
      campaignId: campaign.campaignId,
      platform: campaign.platform,
      objective: campaign.objective,
      budgetTotal: campaign.budgetTotal,
      budgetDaily: campaign.budgetDaily,
      startDate: campaign.startDate,
      throughDate,
    });
  }
}

export class LiveAdProviderAdapter implements AdProviderAdapter {
  readonly mode = 'live' as const;

  constructor(
    private readonly context: {
      /** Whether a connected ad account exists for this brand/platform. */
      accountConnected: boolean;
      /** Provider env (tokens/app ids) present on the server. */
      providerConfigured: boolean;
    },
  ) {}

  private refusal(): AdProviderResult {
    if (!this.context.accountConnected) {
      return {
        ok: false,
        code: 'AD_ACCOUNT_NOT_CONNECTED',
        message: 'Connect an ad account for this brand before activating a live campaign.',
      };
    }
    return {
      ok: false,
      code: 'AD_PROVIDER_NOT_CONFIGURED',
      message: 'Live ad delivery is not configured yet. Use demo mode to preview performance.',
    };
  }

  async activate(
    _campaign: AdProviderCampaignRef,
    _throughDate: string,
  ): Promise<AdProviderResult> {
    return this.refusal();
  }

  async syncMetrics(
    _campaign: AdProviderCampaignRef,
    _throughDate: string,
  ): Promise<AdProviderResult> {
    return this.refusal();
  }
}
