/**
 * Ads & Promotion API client (snake_case contract, /api/v1/ads/*).
 * Demo campaigns carry simulated metrics; live activation without a connected
 * ad account returns 409 with message_key errors.ads.account_not_connected.
 */
import { api } from './api';

export type AdsPlatform = 'meta' | 'google' | 'tiktok' | 'linkedin';
export type AdsObjective = 'traffic' | 'engagement' | 'leads' | 'sales' | 'awareness';
export type AdsStatus =
  'draft' | 'pending_approval' | 'paused' | 'active' | 'completed' | 'failed' | 'archived';
export type AdsMode = 'demo' | 'live';
export type AdsOrigin = 'oma' | 'platform';
export type AdsDestinationType = 'url' | 'whatsapp';
export type AdsTransitionAction =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'activate'
  | 'pause'
  | 'resume'
  | 'complete'
  | 'duplicate'
  | 'archive';
export type AdsManageAction = 'pause' | 'resume' | 'budget' | 'end_date' | 'archive';

export const ADS_PLATFORMS: AdsPlatform[] = ['meta', 'google', 'tiktok', 'linkedin'];
export const ADS_OBJECTIVES: AdsObjective[] = [
  'traffic',
  'engagement',
  'leads',
  'sales',
  'awareness',
];
export const ADS_STATUSES: AdsStatus[] = [
  'draft',
  'pending_approval',
  'paused',
  'active',
  'completed',
  'failed',
  'archived',
];

export type AdsAudience = {
  locations: string[];
  age_min: number | null;
  age_max: number | null;
  genders: string[];
  interests: string[];
  languages: string[];
};

export type AdsCreative = {
  title: string | null;
  caption: string | null;
  image_url: string | null;
};

export type AdsMetricsSummary = {
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  cpc: number;
  cpm: number;
  spend: number;
  conversions: number;
  revenue: number;
  roas: number;
};

export type AdsCampaign = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  content_item_id: string | null;
  name: string;
  platform: AdsPlatform;
  objective: AdsObjective;
  status: AdsStatus;
  mode: AdsMode | null;
  budget_total: number;
  budget_daily: number | null;
  currency: string;
  start_date: string;
  end_date: string;
  audience: AdsAudience;
  destination_url: string | null;
  destination_type: AdsDestinationType;
  whatsapp_number: string | null;
  origin: AdsOrigin;
  external_campaign_id: string | null;
  external_ad_set_id: string | null;
  external_ad_id: string | null;
  external_status: string | null;
  last_synced_at: string | null;
  archived_at: string | null;
  creative: AdsCreative | null;
  blocked_reason: string | null;
  created_at: string;
  updated_at: string;
  metrics_summary: AdsMetricsSummary;
};

export type AdsDailyMetric = AdsMetricsSummary & {
  date: string;
  source: string;
};

export type AdsListSummary = {
  campaigns: number;
  active: number;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cpc: number;
  roas: number;
};

export type AdsPlan = {
  ads_enabled: boolean;
  plan_code: string;
  active_limit: number | null;
};

export type AdsListResponse = {
  data: AdsCampaign[];
  summary: AdsListSummary;
  plan: AdsPlan;
};

export type AdsDetailResponse = {
  data: AdsCampaign;
  metrics: AdsDailyMetric[];
  summary: AdsMetricsSummary;
};

export type CreateAdsCampaignInput = {
  brand_id: string;
  content_item_id?: string;
  name: string;
  platform: AdsPlatform;
  objective: AdsObjective;
  budget_total: number;
  budget_daily?: number;
  currency: string;
  start_date: string;
  end_date: string;
  audience: AdsAudience;
  destination_url?: string;
  destination_type?: AdsDestinationType;
  whatsapp_number?: string;
  creative?: { title?: string; caption?: string; image_url?: string };
};

export type UpdateAdsCampaignInput = Partial<
  Pick<
    CreateAdsCampaignInput,
    | 'name'
    | 'budget_total'
    | 'budget_daily'
    | 'currency'
    | 'start_date'
    | 'end_date'
    | 'destination_url'
    | 'destination_type'
    | 'whatsapp_number'
    | 'audience'
    | 'creative'
  >
>;

export async function listAdsCampaigns(query: {
  brandId?: string;
  status?: string;
  platform?: string;
  q?: string;
  origin?: AdsOrigin | '';
  includeArchived?: boolean;
}): Promise<AdsListResponse> {
  const params = new URLSearchParams();
  if (query.brandId) params.set('brand_id', query.brandId);
  if (query.status) params.set('status', query.status);
  if (query.platform) params.set('platform', query.platform);
  if (query.q) params.set('q', query.q);
  if (query.origin) params.set('origin', query.origin);
  if (query.includeArchived) params.set('include_archived', '1');
  const qs = params.toString();
  return api<AdsListResponse>(`/api/v1/ads/campaigns${qs ? `?${qs}` : ''}`, {
    cache: 'no-store',
  });
}

export async function createAdsCampaign(
  input: CreateAdsCampaignInput,
): Promise<{ data: AdsCampaign }> {
  return api<{ data: AdsCampaign }>('/api/v1/ads/campaigns', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getAdsCampaign(id: string): Promise<AdsDetailResponse> {
  return api<AdsDetailResponse>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}`, {
    cache: 'no-store',
  });
}

export async function updateAdsCampaign(
  id: string,
  input: UpdateAdsCampaignInput,
): Promise<{ data: AdsCampaign }> {
  return api<{ data: AdsCampaign }>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export type AdsTransitionResponse = {
  data: AdsCampaign;
  /** Live activation creates the provider objects PAUSED; resume goes live. */
  provider?: { created_paused: boolean; external_campaign_id: string | null };
};

export async function transitionAdsCampaign(
  id: string,
  action: AdsTransitionAction,
  mode?: AdsMode,
): Promise<AdsTransitionResponse> {
  return api<AdsTransitionResponse>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}/transition`, {
    method: 'POST',
    body: JSON.stringify(mode ? { action, mode } : { action }),
  });
}

export async function syncAdsMetrics(id: string): Promise<AdsDetailResponse> {
  return api<AdsDetailResponse>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}/metrics/sync`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function adsExportCsvPath(id: string): string {
  return `/api/v1/ads/campaigns/${encodeURIComponent(id)}/export.csv`;
}

/** True when the API refused live activation because no ad account is connected. */
export function isAdsAccountNotConnected(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: string;
    data?: { error?: { code?: string; message_key?: string } };
  };
  return (
    e.data?.error?.message_key === 'errors.ads.account_not_connected' ||
    e.data?.error?.code === 'AD_ACCOUNT_NOT_CONNECTED' ||
    e.data?.error?.code === 'ADS_ACCOUNT_NOT_CONNECTED' ||
    e.code === 'AD_ACCOUNT_NOT_CONNECTED' ||
    e.code === 'ADS_ACCOUNT_NOT_CONNECTED'
  );
}

/** Lifecycle actions the UI offers per status (server stays authoritative). */
export function adsActionsFor(
  campaign: Pick<AdsCampaign, 'status' | 'mode'>,
): Array<{ action: AdsTransitionAction; mode?: AdsMode; labelKey: string; primary?: boolean }> {
  switch (campaign.status) {
    case 'draft':
      return [
        { action: 'submit', labelKey: 'ads.action.submit', primary: true },
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
        { action: 'archive', labelKey: 'ads.action.archive' },
      ];
    case 'pending_approval':
      return [
        { action: 'approve', labelKey: 'ads.action.approve', primary: true },
        { action: 'reject', labelKey: 'ads.action.reject' },
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
        { action: 'archive', labelKey: 'ads.action.archive' },
      ];
    case 'paused':
      return campaign.mode
        ? [
            { action: 'resume', labelKey: 'ads.action.resume', primary: true },
            { action: 'complete', labelKey: 'ads.action.complete' },
            { action: 'duplicate', labelKey: 'ads.action.duplicate' },
            { action: 'archive', labelKey: 'ads.action.archive' },
          ]
        : [
            {
              action: 'activate',
              mode: 'demo',
              labelKey: 'ads.action.activateDemo',
              primary: true,
            },
            { action: 'activate', mode: 'live', labelKey: 'ads.action.activateLive' },
            { action: 'complete', labelKey: 'ads.action.complete' },
            { action: 'duplicate', labelKey: 'ads.action.duplicate' },
            { action: 'archive', labelKey: 'ads.action.archive' },
          ];
    case 'active':
      return [
        { action: 'pause', labelKey: 'ads.action.pause', primary: true },
        { action: 'complete', labelKey: 'ads.action.complete' },
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
        { action: 'archive', labelKey: 'ads.action.archive' },
      ];
    case 'completed':
      return [
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
        { action: 'archive', labelKey: 'ads.action.archive' },
      ];
    case 'archived':
      return [];
    default:
      return [];
  }
}

export function formatAdsNumber(value: number | null | undefined, locale: string): string {
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
    maximumFractionDigits: 0,
  }).format(value ?? 0);
}

export function formatAdsMoney(
  value: number | null | undefined,
  currency: string,
  locale: string,
): string {
  try {
    return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 2,
    }).format(value ?? 0);
  } catch {
    return `${(value ?? 0).toFixed(2)} ${currency || 'USD'}`;
  }
}

/** CTR arrives as a ratio (0..1) or a percent; normalise for display. */
export function formatAdsCtr(value: number | null | undefined, locale: string): string {
  const pct = (value ?? 0) <= 1 ? (value ?? 0) * 100 : (value ?? 0);
  return `${new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
    maximumFractionDigits: 2,
  }).format(pct)}%`;
}

export function formatAdsRatio(value: number | null | undefined, locale: string): string {
  return `${new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
    maximumFractionDigits: 2,
  }).format(value ?? 0)}×`;
}

export function formatAdsDate(value: string | null | undefined, locale: string): string {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

// ---------------------------------------------------------------------------
// Provider connections, manage, estimate, kill-switch (/api/v1/ads/*)
// ---------------------------------------------------------------------------

export type AdsConnection = {
  platform: AdsPlatform;
  brand_id: string;
  status: string;
  connected: boolean;
  configured: boolean;
  write_enabled: boolean;
  missing_env: string[];
  scopes: string[];
  external_account_id: string | null;
  external_account_name: string | null;
  currency: string | null;
  page_id: string | null;
  ig_account_id: string | null;
  whatsapp_number: string | null;
  token_expires_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
};

export type AdsProviderAccount = {
  id: string;
  name: string;
  currency: string | null;
  status: string | number | null;
};

export type AdsProviderAsset = {
  pageId: string;
  pageName: string | null;
  igAccountId: string | null;
  igUsername: string | null;
};

export type AdsConnectResponse = {
  data: {
    authorize_url?: string;
    scopes?: string[];
    write_enabled?: boolean;
    connected?: boolean;
    mode?: string;
  };
};

export type AdsConnectionSyncResult = {
  ok: boolean;
  platform: AdsPlatform;
  imported: number;
  updated: number;
  metricRows: number;
  alerts: number;
  days: number;
};

export type AdsEstimate =
  | {
      available: true;
      estimateMauLower: number | null;
      estimateMauUpper: number | null;
      estimateDau: number | null;
      currency: string | null;
      platform: AdsPlatform;
    }
  | { available: false; reason: string; platform: AdsPlatform };

export type AdsKillSwitchResult = {
  paused: string[];
  failed: Array<{ id: string; code: string; message: string }>;
};

function adsPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

export async function listAdsConnections(brandId: string): Promise<{ data: AdsConnection[] }> {
  return api<{ data: AdsConnection[] }>(
    `/api/v1/ads/connections?brand_id=${encodeURIComponent(brandId)}`,
    { cache: 'no-store' },
  );
}

export async function connectAdsPlatform(
  platform: AdsPlatform,
  brandId: string,
): Promise<AdsConnectResponse> {
  return adsPost<AdsConnectResponse>(`/api/v1/ads/connections/${platform}/connect`, {
    brand_id: brandId,
  });
}

export async function listAdsProviderAccounts(
  platform: AdsPlatform,
  brandId: string,
): Promise<{ data: AdsProviderAccount[] }> {
  return api<{ data: AdsProviderAccount[] }>(
    `/api/v1/ads/connections/${platform}/accounts?brand_id=${encodeURIComponent(brandId)}`,
    { cache: 'no-store' },
  );
}

export async function listAdsProviderAssets(
  platform: AdsPlatform,
  brandId: string,
): Promise<{ data: AdsProviderAsset[] }> {
  return api<{ data: AdsProviderAsset[] }>(
    `/api/v1/ads/connections/${platform}/assets?brand_id=${encodeURIComponent(brandId)}`,
    { cache: 'no-store' },
  );
}

export async function selectAdsConnection(
  platform: AdsPlatform,
  input: {
    brand_id: string;
    ad_account_id?: string;
    page_id?: string;
    ig_account_id?: string;
    whatsapp_number?: string;
  },
): Promise<{ data: AdsConnection }> {
  return adsPost<{ data: AdsConnection }>(`/api/v1/ads/connections/${platform}/select`, input);
}

export async function disconnectAdsConnection(
  platform: AdsPlatform,
  brandId: string,
): Promise<unknown> {
  return adsPost(`/api/v1/ads/connections/${platform}/disconnect`, {
    brand_id: brandId,
  });
}

export async function syncAdsConnection(
  platform: AdsPlatform,
  brandId: string,
  days?: number,
): Promise<{ data: AdsConnectionSyncResult }> {
  return adsPost<{ data: AdsConnectionSyncResult }>(
    `/api/v1/ads/connections/${platform}/sync`,
    days ? { brand_id: brandId, days } : { brand_id: brandId },
  );
}

/** Sync one external/live campaign's connection now (status + metrics). */
export async function syncAdsCampaignNow(id: string): Promise<AdsDetailResponse> {
  return adsPost<AdsDetailResponse>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}/sync-now`, {});
}

/** Manage an on-provider campaign; applied to the provider first. */
export async function manageAdsCampaign(
  id: string,
  input: {
    action: AdsManageAction;
    budget_total?: number;
    budget_daily?: number | null;
    end_date?: string;
  },
): Promise<{ data: AdsCampaign }> {
  return adsPost<{ data: AdsCampaign }>(
    `/api/v1/ads/campaigns/${encodeURIComponent(id)}/manage`,
    input,
  );
}

export async function estimateAdsDelivery(input: {
  brand_id: string;
  platform: AdsPlatform;
  objective: AdsObjective;
  budget_total: number;
  budget_daily?: number;
  currency: string;
  start_date: string;
  end_date: string;
  audience: AdsAudience;
  destination_type: AdsDestinationType;
  whatsapp_number?: string;
}): Promise<{ data: AdsEstimate }> {
  return adsPost<{ data: AdsEstimate }>('/api/v1/ads/estimate', input);
}

export async function killSwitchAds(brandId?: string): Promise<{ data: AdsKillSwitchResult }> {
  return adsPost<{ data: AdsKillSwitchResult }>(
    '/api/v1/ads/kill-switch',
    brandId ? { brand_id: brandId } : {},
  );
}

const ADS_ERROR_CODE_KEYS: Record<string, string> = {
  PROVIDER_NOT_CONFIGURED: 'errors.ads.provider_not_configured',
  PROVIDER_AUTH_FAILED: 'errors.ads.provider_auth_failed',
  PROVIDER_PERMISSION_DENIED: 'errors.ads.provider_permission_denied',
  PROVIDER_RATE_LIMITED: 'errors.ads.provider_rate_limited',
  PROVIDER_VALIDATION: 'errors.ads.provider_validation',
  PROVIDER_UNAVAILABLE: 'errors.ads.provider_unavailable',
  PROVIDER_ERROR: 'errors.ads.provider_error',
  AD_ACCOUNT_NOT_CONNECTED: 'errors.ads.account_not_connected',
  ADS_ACCOUNT_NOT_CONNECTED: 'errors.ads.account_not_connected',
  AD_NOT_ON_PROVIDER: 'errors.ads.not_on_provider',
  NOT_ON_PROVIDER: 'errors.ads.not_on_provider',
};

/**
 * Localized provider/ads error text. The API client already maps message_key
 * to the catalog; this also covers raw codes (e.g. kill-switch failures).
 */
export function adsErrorMessage(
  err: unknown,
  t: (key: string) => string,
  fallbackKey = 'ads.toast.failed',
): string {
  const e = (err ?? {}) as {
    code?: string;
    message?: string;
    data?: { error?: { code?: string; message_key?: string } };
  };
  const messageKey = e.data?.error?.message_key;
  if (messageKey && t(messageKey) !== messageKey) return t(messageKey);
  const code = e.data?.error?.code ?? e.code;
  const codeKey = code ? ADS_ERROR_CODE_KEYS[code] : undefined;
  if (codeKey && t(codeKey) !== codeKey) return t(codeKey);
  if (err instanceof Error && err.message) return err.message;
  if (typeof e.message === 'string' && e.message) return e.message;
  return t(fallbackKey);
}

/** Localized label for a kill-switch failure code. */
export function adsFailureCodeLabel(code: string, t: (key: string) => string): string {
  const key = ADS_ERROR_CODE_KEYS[code] ?? `errors.ads.${code.toLowerCase()}`;
  return t(key) !== key ? t(key) : t('errors.ads.provider_error');
}

export function formatAdsDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
