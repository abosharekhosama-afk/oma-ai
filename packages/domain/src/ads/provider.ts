/**
 * Ads & Promotion — provider-neutral adapter interface (docs/ADS_PROMOTION_PLAN.md).
 *
 * Meta is the real reference implementation (meta-provider.ts). Google /
 * TikTok / LinkedIn implement the same interface behind env gates and refuse
 * honestly (PROVIDER_NOT_CONFIGURED) until configured + live-verified
 * (gated-providers.ts) — they never fabricate accounts, campaigns or metrics.
 *
 * Safety invariants every adapter must keep:
 * - Provider objects are always created PAUSED; going live is a separate
 *   explicit setStatus(ACTIVE) after human approval upstream.
 * - Create carries an idempotency key; a retry must not double-create.
 * - Errors map to stable AdsProviderError codes, never raw provider payloads
 *   with tokens.
 */
import type { AdAudience, AdCreative, AdDestinationType, AdObjective, AdPlatform } from './index';

export const ADS_PROVIDER_ERROR_CODES = [
  'PROVIDER_NOT_CONFIGURED',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_PERMISSION_DENIED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_VALIDATION',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_ERROR',
] as const;
export type AdsProviderErrorCode = (typeof ADS_PROVIDER_ERROR_CODES)[number];

export class AdsProviderError extends Error {
  readonly code: AdsProviderErrorCode;
  readonly status: number | null;
  readonly providerCode: string | null;
  constructor(
    code: AdsProviderErrorCode,
    message: string,
    opts: { status?: number | null; providerCode?: string | number | null } = {},
  ) {
    super(message);
    this.name = 'AdsProviderError';
    this.code = code;
    this.status = opts.status ?? null;
    this.providerCode = opts.providerCode == null ? null : String(opts.providerCode);
  }
}

export function isAdsProviderError(v: unknown): v is AdsProviderError {
  return v instanceof AdsProviderError;
}

/** Map an HTTP status + provider error code to a stable code. */
export function adsProviderErrorCodeFor(
  status: number,
  providerCode?: string | number | null,
): AdsProviderErrorCode {
  const code = providerCode == null ? '' : String(providerCode);
  if (status === 401 || code === '190' || code === '102' || code === 'UNAUTHENTICATED') {
    return 'PROVIDER_AUTH_FAILED';
  }
  if (status === 403 || code === '200' || code === '10' || code === 'PERMISSION_DENIED') {
    return 'PROVIDER_PERMISSION_DENIED';
  }
  if (status === 429 || code === '17' || code === '613' || code === 'RESOURCE_EXHAUSTED') {
    return 'PROVIDER_RATE_LIMITED';
  }
  if (status === 400 || status === 422) return 'PROVIDER_VALIDATION';
  if (status >= 500) return 'PROVIDER_UNAVAILABLE';
  return 'PROVIDER_ERROR';
}

/** Decrypted connection context handed to an adapter (never persisted/logged). */
export type AdsConnectionContext = {
  accessToken: string;
  /** Provider ad account id (Meta: act_<id>). */
  externalAccountId: string;
  pageId?: string | null;
  igAccountId?: string | null;
  whatsappNumber?: string | null;
};

export type AdsProviderAccount = {
  id: string;
  name: string;
  currency: string;
  status: string;
};

export type AdsProviderAsset = {
  pageId: string;
  pageName: string;
  igAccountId: string | null;
  igUsername: string | null;
};

export type AdsProviderCampaign = {
  externalCampaignId: string;
  name: string;
  objective: AdObjective | string;
  /** Provider status verbatim (ACTIVE/PAUSED/ARCHIVED/...). */
  externalStatus: string;
  budgetTotal: number | null;
  budgetDaily: number | null;
  currency: string | null;
  startDate: string | null;
  endDate: string | null;
};

export type AdsProviderInsightRow = {
  externalCampaignId: string;
  /** YYYY-MM-DD */
  date: string;
  impressions: number;
  reach: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
};

export type AdsCreateInput = {
  /** Local AdCampaign id; also the default idempotency key. */
  campaignId: string;
  idempotencyKey: string;
  name: string;
  objective: AdObjective;
  budgetTotal: number;
  budgetDaily: number | null;
  currency: string;
  startDate: string;
  endDate: string;
  audience: AdAudience;
  creative: AdCreative;
  destinationType: AdDestinationType;
  destinationUrl: string | null;
  whatsappNumber: string | null;
};

export type AdsCreatedRef = {
  externalCampaignId: string;
  externalAdSetId: string | null;
  externalAdId: string | null;
  /** True when an existing provider object was reused via the idempotency tag. */
  reused: boolean;
};

export type AdsEstimateInput = Omit<
  AdsCreateInput,
  'campaignId' | 'idempotencyKey' | 'name' | 'creative'
>;

export type AdsDeliveryEstimate =
  | {
      available: true;
      /** Provider-reported monthly/daily audience bounds; null when not reported. */
      estimateMauLower: number | null;
      estimateMauUpper: number | null;
      estimateDau: number | null;
      currency: string | null;
    }
  | { available: false; reason: string };

export interface AdsProviderAdapter {
  readonly platform: AdPlatform;
  /** Server env for this provider is present (app credentials etc.). */
  configured(env: NodeJS.ProcessEnv): boolean;
  /** Write operations allowed (Meta: META_ADS_WRITE=1 + live mode). */
  writeEnabled(env: NodeJS.ProcessEnv): boolean;
  listAccounts(ctx: AdsConnectionContext): Promise<AdsProviderAccount[]>;
  listAssets(ctx: AdsConnectionContext): Promise<AdsProviderAsset[]>;
  listCampaigns(ctx: AdsConnectionContext): Promise<AdsProviderCampaign[]>;
  /** Daily campaign-level insights in [since, until] inclusive. */
  insights(
    ctx: AdsConnectionContext,
    since: string,
    until: string,
  ): Promise<AdsProviderInsightRow[]>;
  /** Create campaign → ad set/group → ad, all PAUSED. Idempotent per key. */
  createCampaignPaused(ctx: AdsConnectionContext, input: AdsCreateInput): Promise<AdsCreatedRef>;
  setStatus(
    ctx: AdsConnectionContext,
    ref: {
      externalCampaignId: string;
      externalAdSetId?: string | null;
      externalAdId?: string | null;
    },
    status: 'ACTIVE' | 'PAUSED',
  ): Promise<void>;
  updateBudget(
    ctx: AdsConnectionContext,
    ref: { externalCampaignId: string; externalAdSetId?: string | null },
    input: { budgetTotal?: number; budgetDaily?: number | null; endDate?: string },
  ): Promise<void>;
  archive(ctx: AdsConnectionContext, externalCampaignId: string): Promise<void>;
  estimate(ctx: AdsConnectionContext, input: AdsEstimateInput): Promise<AdsDeliveryEstimate>;
}

/** Provider status → local AdCampaign status. Provider wins on sync. */
export function localStatusForProviderStatus(
  externalStatus: string,
): 'active' | 'paused' | 'completed' | 'archived' {
  const s = externalStatus.toUpperCase();
  if (s === 'ACTIVE' || s === 'ENABLED' || s === 'CAMPAIGN_STATUS_ACTIVE') return 'active';
  if (s === 'ARCHIVED' || s === 'DELETED' || s === 'REMOVED') return 'archived';
  if (s === 'COMPLETED' || s === 'ENDED' || s === 'CAMPAIGN_STATUS_ENDED') return 'completed';
  return 'paused';
}

/** Meta write gate: live mode + explicit META_ADS_WRITE=1 (read-only default unchanged). */
export function metaAdsWriteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    (env.META_ADS_MODE ?? '').trim().toLowerCase() === 'live' &&
    (env.META_ADS_WRITE ?? '').trim() === '1' &&
    Boolean(env.META_APP_ID && env.META_APP_SECRET)
  );
}

/**
 * OAuth scopes for the Meta ads connection. Read-only (`ads_read`) by
 * default — existing behaviour unchanged. Write scopes are requested only
 * when META_ADS_WRITE=1 in live mode (App Review for ads_management is an
 * owner step; see docs/ADS_PROMOTION_PLAN.md).
 */
export function metaAdsScopesForEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!metaAdsWriteEnabled(env)) return ['ads_read'];
  return [
    'ads_management',
    'ads_read',
    'pages_read_engagement',
    'instagram_basic',
    'business_management',
  ];
}
