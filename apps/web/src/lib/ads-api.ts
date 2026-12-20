/**
 * Ads & Promotion API client (snake_case contract, /api/v1/ads/*).
 * Demo campaigns carry simulated metrics; live activation without a connected
 * ad account returns 409 with message_key errors.ads.account_not_connected.
 */
import { api } from './api';

export type AdsPlatform = 'meta' | 'google' | 'tiktok' | 'linkedin';
export type AdsObjective = 'traffic' | 'engagement' | 'leads' | 'sales' | 'awareness';
export type AdsStatus = 'draft' | 'pending_approval' | 'paused' | 'active' | 'completed' | 'failed';
export type AdsMode = 'demo' | 'live';
export type AdsTransitionAction =
  'submit' | 'approve' | 'reject' | 'activate' | 'pause' | 'resume' | 'complete' | 'duplicate';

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
    | 'audience'
    | 'creative'
  >
>;

export async function listAdsCampaigns(query: {
  brandId?: string;
  status?: string;
  platform?: string;
  q?: string;
}): Promise<AdsListResponse> {
  const params = new URLSearchParams();
  if (query.brandId) params.set('brand_id', query.brandId);
  if (query.status) params.set('status', query.status);
  if (query.platform) params.set('platform', query.platform);
  if (query.q) params.set('q', query.q);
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

export async function transitionAdsCampaign(
  id: string,
  action: AdsTransitionAction,
  mode?: AdsMode,
): Promise<{ data: AdsCampaign }> {
  return api<{ data: AdsCampaign }>(`/api/v1/ads/campaigns/${encodeURIComponent(id)}/transition`, {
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
      ];
    case 'pending_approval':
      return [
        { action: 'approve', labelKey: 'ads.action.approve', primary: true },
        { action: 'reject', labelKey: 'ads.action.reject' },
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
      ];
    case 'paused':
      return campaign.mode
        ? [
            { action: 'resume', labelKey: 'ads.action.resume', primary: true },
            { action: 'complete', labelKey: 'ads.action.complete' },
            { action: 'duplicate', labelKey: 'ads.action.duplicate' },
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
          ];
    case 'active':
      return [
        { action: 'pause', labelKey: 'ads.action.pause', primary: true },
        { action: 'complete', labelKey: 'ads.action.complete' },
        { action: 'duplicate', labelKey: 'ads.action.duplicate' },
      ];
    case 'completed':
      return [{ action: 'duplicate', labelKey: 'ads.action.duplicate' }];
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
