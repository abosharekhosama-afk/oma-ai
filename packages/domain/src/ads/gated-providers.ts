/**
 * Google / TikTok / LinkedIn ads adapters: same AdsProviderAdapter interface,
 * env-gated honest refusal. Request-shape builders are real and unit-tested
 * (they are what the live implementation will send), but no HTTP call is made
 * and nothing is fabricated until the owner completes each platform's app
 * review / developer-token steps and the adapter is live-verified
 * (docs/ADS_PROMOTION_PLAN.md rollout). Refusal is always
 * PROVIDER_NOT_CONFIGURED with a message naming the missing env / step.
 */
import type { AdPlatform } from './index';
import {
  AdsProviderError,
  type AdsConnectionContext,
  type AdsCreateInput,
  type AdsCreatedRef,
  type AdsDeliveryEstimate,
  type AdsEstimateInput,
  type AdsProviderAccount,
  type AdsProviderAdapter,
  type AdsProviderAsset,
  type AdsProviderCampaign,
  type AdsProviderInsightRow,
} from './provider';

export const GATED_ADS_ENV: Record<
  Exclude<AdPlatform, 'meta'>,
  { required: string[]; label: string; ownerStep: string }
> = {
  google: {
    required: ['GOOGLE_ADS_DEVELOPER_TOKEN', 'GOOGLE_ADS_CLIENT_ID', 'GOOGLE_ADS_CLIENT_SECRET'],
    label: 'Google Ads',
    ownerStep: 'Google Ads API developer token + OAuth client',
  },
  tiktok: {
    required: ['TIKTOK_ADS_APP_ID', 'TIKTOK_ADS_APP_SECRET'],
    label: 'TikTok Ads',
    ownerStep: 'TikTok Marketing API app + review',
  },
  linkedin: {
    required: ['LINKEDIN_ADS_CLIENT_ID', 'LINKEDIN_ADS_CLIENT_SECRET'],
    label: 'LinkedIn Ads',
    ownerStep: 'LinkedIn Marketing Developer Platform access',
  },
};

export function gatedAdsMissingEnv(
  platform: Exclude<AdPlatform, 'meta'>,
  env: NodeJS.ProcessEnv,
): string[] {
  return GATED_ADS_ENV[platform].required.filter((name) => !env[name]);
}

// --- Request-shape builders (tested; sent only by a future live adapter) ---

/** Google Ads API mutate payloads: campaign budget → campaign (PAUSED) → ad group. */
export function buildGoogleAdsCreateRequests(customerId: string, input: AdsCreateInput) {
  const cid = customerId.replace(/-/g, '');
  const micros = (amount: number) => String(Math.round(amount * 1_000_000));
  const channelByObjective: Record<string, string> = {
    traffic: 'SEARCH',
    engagement: 'DISPLAY',
    leads: 'SEARCH',
    sales: 'SEARCH',
    awareness: 'DISPLAY',
  };
  return {
    customerId: cid,
    operations: [
      {
        campaignBudgetOperation: {
          create: {
            resourceName: `customers/${cid}/campaignBudgets/-1`,
            name: `${input.name} budget [oma:${input.idempotencyKey}]`,
            amountMicros: micros(input.budgetDaily ?? input.budgetTotal),
            deliveryMethod: 'STANDARD',
            explicitlyShared: false,
          },
        },
      },
      {
        campaignOperation: {
          create: {
            name: `${input.name} [oma:${input.idempotencyKey}]`,
            status: 'PAUSED',
            advertisingChannelType: channelByObjective[input.objective] ?? 'SEARCH',
            campaignBudget: `customers/${cid}/campaignBudgets/-1`,
            startDate: input.startDate.replace(/-/g, ''),
            endDate: input.endDate.replace(/-/g, ''),
          },
        },
      },
    ],
  };
}

export function buildGoogleAdsInsightsQuery(since: string, until: string): string {
  return [
    'SELECT campaign.id, campaign.name, campaign.status, metrics.impressions,',
    'metrics.clicks, metrics.cost_micros, metrics.conversions, segments.date',
    `FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'`,
  ].join(' ');
}

/** TikTok Marketing API create payloads: campaign → adgroup → ad, all DISABLE (paused). */
export function buildTikTokAdsCreateRequests(advertiserId: string, input: AdsCreateInput) {
  const objectiveByAdObjective: Record<string, string> = {
    traffic: 'TRAFFIC',
    engagement: 'ENGAGEMENT',
    leads: 'LEAD_GENERATION',
    sales: 'WEB_CONVERSIONS',
    awareness: 'REACH',
  };
  return {
    campaign: {
      advertiser_id: advertiserId,
      campaign_name: `${input.name} [oma:${input.idempotencyKey}]`,
      objective_type: objectiveByAdObjective[input.objective] ?? 'TRAFFIC',
      budget_mode: input.budgetDaily != null ? 'BUDGET_MODE_DAY' : 'BUDGET_MODE_TOTAL',
      budget: input.budgetDaily ?? input.budgetTotal,
      operation_status: 'DISABLE',
    },
    adgroup: {
      advertiser_id: advertiserId,
      adgroup_name: `${input.name} — ad group`,
      budget_mode: input.budgetDaily != null ? 'BUDGET_MODE_DAY' : 'BUDGET_MODE_TOTAL',
      budget: input.budgetDaily ?? input.budgetTotal,
      schedule_type: 'SCHEDULE_START_END',
      schedule_start_time: `${input.startDate} 00:00:00`,
      schedule_end_time: `${input.endDate} 23:59:59`,
      age_groups: [],
      operation_status: 'DISABLE',
    },
  };
}

/** LinkedIn Marketing API create payloads: campaign group → campaign (PAUSED/DRAFT). */
export function buildLinkedInAdsCreateRequests(accountId: string, input: AdsCreateInput) {
  const objectiveByAdObjective: Record<string, string> = {
    traffic: 'WEBSITE_VISITS',
    engagement: 'ENGAGEMENT',
    leads: 'LEAD_GENERATION',
    sales: 'WEBSITE_CONVERSIONS',
    awareness: 'BRAND_AWARENESS',
  };
  return {
    campaignGroup: {
      account: `urn:li:sponsoredAccount:${accountId}`,
      name: `${input.name} [oma:${input.idempotencyKey}]`,
      status: 'DRAFT',
      totalBudget: { amount: String(input.budgetTotal), currencyCode: input.currency },
      runSchedule: {
        start: Date.parse(`${input.startDate}T00:00:00Z`),
        end: Date.parse(`${input.endDate}T23:59:59Z`),
      },
    },
    campaign: {
      account: `urn:li:sponsoredAccount:${accountId}`,
      name: input.name,
      status: 'DRAFT',
      type: 'SPONSORED_UPDATES',
      objectiveType: objectiveByAdObjective[input.objective] ?? 'WEBSITE_VISITS',
      ...(input.budgetDaily != null
        ? { dailyBudget: { amount: String(input.budgetDaily), currencyCode: input.currency } }
        : {}),
      totalBudget: { amount: String(input.budgetTotal), currencyCode: input.currency },
    },
  };
}

// --- Refusing adapter ---

export class GatedAdsProviderAdapter implements AdsProviderAdapter {
  constructor(
    readonly platform: Exclude<AdPlatform, 'meta'>,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  configured(env: NodeJS.ProcessEnv): boolean {
    return gatedAdsMissingEnv(this.platform, env).length === 0;
  }

  writeEnabled(_env: NodeJS.ProcessEnv): boolean {
    return false;
  }

  private refusal(): AdsProviderError {
    const missing = gatedAdsMissingEnv(this.platform, this.env);
    const { label, ownerStep } = GATED_ADS_ENV[this.platform];
    return new AdsProviderError(
      'PROVIDER_NOT_CONFIGURED',
      missing.length
        ? `${label} is not configured (missing ${missing.join(', ')}; owner step: ${ownerStep}).`
        : `${label} credentials are present but live delivery is not enabled yet (pending live verification).`,
    );
  }

  async listAccounts(_ctx: AdsConnectionContext): Promise<AdsProviderAccount[]> {
    throw this.refusal();
  }
  async listAssets(_ctx: AdsConnectionContext): Promise<AdsProviderAsset[]> {
    throw this.refusal();
  }
  async listCampaigns(_ctx: AdsConnectionContext): Promise<AdsProviderCampaign[]> {
    throw this.refusal();
  }
  async insights(
    _ctx: AdsConnectionContext,
    _since: string,
    _until: string,
  ): Promise<AdsProviderInsightRow[]> {
    throw this.refusal();
  }
  async createCampaignPaused(
    _ctx: AdsConnectionContext,
    _input: AdsCreateInput,
  ): Promise<AdsCreatedRef> {
    throw this.refusal();
  }
  async setStatus(): Promise<void> {
    throw this.refusal();
  }
  async updateBudget(): Promise<void> {
    throw this.refusal();
  }
  async archive(): Promise<void> {
    throw this.refusal();
  }
  async estimate(
    _ctx: AdsConnectionContext,
    _input: AdsEstimateInput,
  ): Promise<AdsDeliveryEstimate> {
    // Estimate is an honest unavailable state, not an error, for gated platforms.
    return { available: false, reason: 'provider_not_configured' };
  }
}
