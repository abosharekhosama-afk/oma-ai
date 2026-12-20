/**
 * Meta Marketing API adapter (Graph). Real HTTP implementation; tests mock
 * fetch. Creates campaign → ad set → creative → ad, ALL PAUSED. Going live
 * is the separate setStatus(ACTIVE) call after human approval.
 *
 * Notes / honest limits:
 * - Meta has no idempotency-key header for campaign creation, so the key is
 *   embedded as a `[oma:<key>]` name tag and create first searches for an
 *   existing campaign with that tag and reuses it (retry-safe).
 * - Audience locations map only when they are ISO country codes; interests /
 *   languages map only when stored as provider ids (numeric strings) —
 *   free-text names are NOT guessed into provider ids.
 * - Sales/leads optimisation falls back to LINK_CLICKS without a pixel /
 *   lead form configured on the account (documented, not fabricated).
 * - WhatsApp click-to-message: OUTCOME_ENGAGEMENT + destination_type
 *   WHATSAPP + promoted_object whatsapp number + WHATSAPP_MESSAGE CTA.
 */
import type { AdAudience, AdObjective } from './index';
import {
  AdsProviderError,
  adsProviderErrorCodeFor,
  metaAdsWriteEnabled,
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

const GRAPH = 'https://graph.facebook.com';

export const META_OBJECTIVE_BY_AD_OBJECTIVE: Record<AdObjective, string> = {
  traffic: 'OUTCOME_TRAFFIC',
  engagement: 'OUTCOME_ENGAGEMENT',
  leads: 'OUTCOME_LEADS',
  sales: 'OUTCOME_SALES',
  awareness: 'OUTCOME_AWARENESS',
};

export function adObjectiveForMetaObjective(objective: string): AdObjective | string {
  const entry = Object.entries(META_OBJECTIVE_BY_AD_OBJECTIVE).find(([, v]) => v === objective);
  if (entry) return entry[0];
  const legacy: Record<string, AdObjective> = {
    LINK_CLICKS: 'traffic',
    POST_ENGAGEMENT: 'engagement',
    LEAD_GENERATION: 'leads',
    CONVERSIONS: 'sales',
    REACH: 'awareness',
    BRAND_AWARENESS: 'awareness',
  };
  return legacy[objective] ?? objective.toLowerCase();
}

function optimizationGoal(input: { objective: AdObjective; destinationType: string }): string {
  if (input.destinationType === 'whatsapp') return 'CONVERSATIONS';
  switch (input.objective) {
    case 'awareness':
      return 'REACH';
    case 'engagement':
      return 'POST_ENGAGEMENT';
    default:
      // traffic / leads / sales without pixel or lead form: link clicks.
      return 'LINK_CLICKS';
  }
}

/** OMA audience → Meta targeting_spec. Unmappable free text is dropped, never guessed. */
export function metaTargetingSpec(audience: AdAudience): Record<string, unknown> {
  const countries = audience.locations
    .map((l) => l.trim().toUpperCase())
    .filter((l) => /^[A-Z]{2}$/.test(l));
  const spec: Record<string, unknown> = {
    age_min: audience.ageMin,
    age_max: audience.ageMax,
  };
  if (countries.length) spec.geo_locations = { countries };
  const genders: number[] = [];
  if (audience.genders.includes('male')) genders.push(1);
  if (audience.genders.includes('female')) genders.push(2);
  if (genders.length && !audience.genders.includes('all')) spec.genders = genders;
  const interestIds = audience.interests.filter((i) => /^\d+$/.test(i.trim()));
  if (interestIds.length) {
    spec.flexible_spec = [{ interests: interestIds.map((id) => ({ id: id.trim() })) }];
  }
  const localeIds = audience.languages
    .filter((l) => /^\d+$/.test(l.trim()))
    .map((l) => Number(l.trim()));
  if (localeIds.length) spec.locales = localeIds;
  return spec;
}

function cents(amount: number): string {
  return String(Math.max(1, Math.round(amount * 100)));
}

export function metaIdempotencyTag(idempotencyKey: string): string {
  return `[oma:${idempotencyKey}]`;
}

type FetchLike = typeof fetch;

export class MetaAdsProviderAdapter implements AdsProviderAdapter {
  readonly platform = 'meta' as const;

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  configured(env: NodeJS.ProcessEnv): boolean {
    return Boolean(env.META_APP_ID && env.META_APP_SECRET);
  }

  writeEnabled(env: NodeJS.ProcessEnv): boolean {
    return metaAdsWriteEnabled(env);
  }

  private get version(): string {
    return this.env.META_GRAPH_VERSION || 'v21.0';
  }

  private act(accountId: string): string {
    return accountId.startsWith('act_') ? accountId : `act_${accountId}`;
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const url = path.startsWith('https://') ? path : `${GRAPH}/${this.version}/${path}`;
    const init: RequestInit =
      method === 'GET'
        ? { method }
        : {
            method,
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(params).toString(),
          };
    const fullUrl =
      method === 'GET' && !path.startsWith('https://')
        ? `${url}?${new URLSearchParams(params)}`
        : url;
    let res: Response;
    try {
      res = await this.fetchFn(fullUrl, init);
    } catch (err) {
      throw new AdsProviderError(
        'PROVIDER_UNAVAILABLE',
        `Meta Ads request failed: ${String((err as Error)?.message ?? err).slice(0, 200)}`,
      );
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const err = (body.error ?? {}) as { message?: string; code?: number };
      throw new AdsProviderError(
        adsProviderErrorCodeFor(res.status, err.code),
        `Meta Ads ${res.status}: ${(err.message ?? 'request failed').slice(0, 300)}`,
        { status: res.status, providerCode: err.code ?? null },
      );
    }
    return body;
  }

  private async paged(
    path: string,
    params: Record<string, string>,
  ): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    let body = await this.request('GET', path, params);
    for (let page = 0; page < 20; page += 1) {
      rows.push(...((body.data as Array<Record<string, unknown>>) ?? []));
      const next = (body.paging as { next?: string } | undefined)?.next;
      if (!next) break;
      body = await this.request('GET', next, {});
    }
    return rows;
  }

  async listAccounts(ctx: AdsConnectionContext): Promise<AdsProviderAccount[]> {
    const rows = await this.paged('me/adaccounts', {
      access_token: ctx.accessToken,
      fields: 'id,name,currency,account_status',
      limit: '100',
    });
    return rows.map((a) => ({
      id: String(a.id),
      name: String(a.name ?? a.id),
      currency: String(a.currency ?? 'USD').toUpperCase(),
      status: String(a.account_status ?? ''),
    }));
  }

  async listAssets(ctx: AdsConnectionContext): Promise<AdsProviderAsset[]> {
    const rows = await this.paged('me/accounts', {
      access_token: ctx.accessToken,
      fields: 'id,name,instagram_business_account{id,username}',
      limit: '100',
    });
    return rows.map((p) => {
      const ig = (p.instagram_business_account ?? null) as {
        id?: string;
        username?: string;
      } | null;
      return {
        pageId: String(p.id),
        pageName: String(p.name ?? p.id),
        igAccountId: ig?.id ? String(ig.id) : null,
        igUsername: ig?.username ? String(ig.username) : null,
      };
    });
  }

  async listCampaigns(ctx: AdsConnectionContext): Promise<AdsProviderCampaign[]> {
    const rows = await this.paged(`${this.act(ctx.externalAccountId)}/campaigns`, {
      access_token: ctx.accessToken,
      fields:
        'id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time',
      limit: '200',
    });
    return rows.map((c) => ({
      externalCampaignId: String(c.id),
      name: String(c.name ?? c.id),
      objective: adObjectiveForMetaObjective(String(c.objective ?? '')),
      externalStatus: String(c.effective_status ?? c.status ?? 'PAUSED'),
      budgetTotal: c.lifetime_budget != null ? Number(c.lifetime_budget) / 100 : null,
      budgetDaily: c.daily_budget != null ? Number(c.daily_budget) / 100 : null,
      currency: null,
      startDate: c.start_time ? String(c.start_time).slice(0, 10) : null,
      endDate: c.stop_time ? String(c.stop_time).slice(0, 10) : null,
    }));
  }

  async insights(
    ctx: AdsConnectionContext,
    since: string,
    until: string,
  ): Promise<AdsProviderInsightRow[]> {
    const rows = await this.paged(`${this.act(ctx.externalAccountId)}/insights`, {
      access_token: ctx.accessToken,
      level: 'campaign',
      time_increment: '1',
      fields: 'campaign_id,impressions,reach,clicks,spend,actions,action_values,date_start',
      time_range: JSON.stringify({ since, until }),
      limit: '500',
    });
    return rows.map((r) => mapMetaInsightRow(r)).filter((r) => r.externalCampaignId && r.date);
  }

  async createCampaignPaused(
    ctx: AdsConnectionContext,
    input: AdsCreateInput,
  ): Promise<AdsCreatedRef> {
    const act = this.act(ctx.externalAccountId);
    const tag = metaIdempotencyTag(input.idempotencyKey);
    // Idempotency: reuse a campaign already created for this key.
    const existing = await this.paged(`${act}/campaigns`, {
      access_token: ctx.accessToken,
      fields: 'id,name',
      filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: tag }]),
      limit: '10',
    }).catch(() => [] as Array<Record<string, unknown>>);
    const reused = existing.find((c) => String(c.name ?? '').includes(tag));
    if (reused) {
      return {
        externalCampaignId: String(reused.id),
        externalAdSetId: null,
        externalAdId: null,
        reused: true,
      };
    }

    const isWhatsapp = input.destinationType === 'whatsapp';
    const whatsappNumber = input.whatsappNumber ?? ctx.whatsappNumber ?? null;
    if (isWhatsapp && !whatsappNumber) {
      throw new AdsProviderError(
        'PROVIDER_VALIDATION',
        'WhatsApp destination needs a WhatsApp number on the campaign or connection.',
      );
    }
    if (!ctx.pageId) {
      throw new AdsProviderError(
        'PROVIDER_VALIDATION',
        'Select a Facebook Page for this ad account before creating campaigns.',
      );
    }

    const campaign = await this.request('POST', `${act}/campaigns`, {
      access_token: ctx.accessToken,
      name: `${input.name} ${tag}`.slice(0, 400),
      objective: isWhatsapp
        ? 'OUTCOME_ENGAGEMENT'
        : META_OBJECTIVE_BY_AD_OBJECTIVE[input.objective],
      status: 'PAUSED',
      special_ad_categories: '[]',
      spend_cap: cents(input.budgetTotal),
    });
    const externalCampaignId = String(campaign.id);

    const adSetParams: Record<string, string> = {
      access_token: ctx.accessToken,
      name: `${input.name} — ad set`.slice(0, 400),
      campaign_id: externalCampaignId,
      status: 'PAUSED',
      billing_event: 'IMPRESSIONS',
      optimization_goal: optimizationGoal(input),
      targeting: JSON.stringify(metaTargetingSpec(input.audience)),
      start_time: `${input.startDate}T00:00:00Z`,
      end_time: `${input.endDate}T23:59:59Z`,
    };
    if (input.budgetDaily != null) adSetParams.daily_budget = cents(input.budgetDaily);
    else adSetParams.lifetime_budget = cents(input.budgetTotal);
    if (isWhatsapp) {
      adSetParams.destination_type = 'WHATSAPP';
      adSetParams.promoted_object = JSON.stringify({
        page_id: ctx.pageId,
        whatsapp_phone_number: whatsappNumber,
      });
    } else if (ctx.pageId) {
      adSetParams.promoted_object = JSON.stringify({ page_id: ctx.pageId });
    }
    const adSet = await this.request('POST', `${act}/adsets`, adSetParams);
    const externalAdSetId = String(adSet.id);

    const link = isWhatsapp
      ? `https://api.whatsapp.com/send?phone=${whatsappNumber}`
      : (input.destinationUrl ?? '');
    const linkData: Record<string, unknown> = {
      message: input.creative.caption ?? input.name,
      name: input.creative.title ?? input.name,
    };
    if (link) linkData.link = link;
    if (input.creative.imageUrl && /^https?:\/\//.test(input.creative.imageUrl)) {
      linkData.picture = input.creative.imageUrl;
    }
    if (isWhatsapp) {
      linkData.call_to_action = {
        type: 'WHATSAPP_MESSAGE',
        value: { app_destination: 'WHATSAPP' },
      };
    }
    const storySpec: Record<string, unknown> = { page_id: ctx.pageId, link_data: linkData };
    if (ctx.igAccountId) storySpec.instagram_actor_id = ctx.igAccountId;
    const creative = await this.request('POST', `${act}/adcreatives`, {
      access_token: ctx.accessToken,
      name: `${input.name} — creative`.slice(0, 400),
      object_story_spec: JSON.stringify(storySpec),
    });

    const ad = await this.request('POST', `${act}/ads`, {
      access_token: ctx.accessToken,
      name: `${input.name} — ad`.slice(0, 400),
      adset_id: externalAdSetId,
      creative: JSON.stringify({ creative_id: String(creative.id) }),
      status: 'PAUSED',
    });

    return {
      externalCampaignId,
      externalAdSetId,
      externalAdId: String(ad.id),
      reused: false,
    };
  }

  async setStatus(
    ctx: AdsConnectionContext,
    ref: {
      externalCampaignId: string;
      externalAdSetId?: string | null;
      externalAdId?: string | null;
    },
    status: 'ACTIVE' | 'PAUSED',
  ): Promise<void> {
    // Campaign first when pausing (stops spend even if children fail);
    // children first when activating so the campaign flip is the live switch.
    const ids =
      status === 'PAUSED'
        ? [ref.externalCampaignId, ref.externalAdSetId, ref.externalAdId]
        : [ref.externalAdSetId, ref.externalAdId, ref.externalCampaignId];
    for (const id of ids) {
      if (!id) continue;
      await this.request('POST', id, { access_token: ctx.accessToken, status });
    }
  }

  async updateBudget(
    ctx: AdsConnectionContext,
    ref: { externalCampaignId: string; externalAdSetId?: string | null },
    input: { budgetTotal?: number; budgetDaily?: number | null; endDate?: string },
  ): Promise<void> {
    if (input.budgetTotal != null) {
      await this.request('POST', ref.externalCampaignId, {
        access_token: ctx.accessToken,
        spend_cap: cents(input.budgetTotal),
      });
    }
    if (ref.externalAdSetId && (input.budgetDaily !== undefined || input.endDate)) {
      const params: Record<string, string> = { access_token: ctx.accessToken };
      if (input.budgetDaily != null) params.daily_budget = cents(input.budgetDaily);
      if (input.endDate) params.end_time = `${input.endDate}T23:59:59Z`;
      await this.request('POST', ref.externalAdSetId, params);
    }
  }

  async archive(ctx: AdsConnectionContext, externalCampaignId: string): Promise<void> {
    await this.request('POST', externalCampaignId, {
      access_token: ctx.accessToken,
      status: 'ARCHIVED',
    });
  }

  async estimate(ctx: AdsConnectionContext, input: AdsEstimateInput): Promise<AdsDeliveryEstimate> {
    const body = await this.request('GET', `${this.act(ctx.externalAccountId)}/delivery_estimate`, {
      access_token: ctx.accessToken,
      optimization_goal: optimizationGoal(input),
      targeting_spec: JSON.stringify(metaTargetingSpec(input.audience)),
      ...(input.budgetDaily != null ? { daily_budget: cents(input.budgetDaily) } : {}),
    });
    const row = ((body.data as Array<Record<string, unknown>>) ?? [])[0];
    if (!row || row.estimate_ready === false) {
      return { available: false, reason: 'provider_estimate_not_ready' };
    }
    const num = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return {
      available: true,
      estimateMauLower: num(row.estimate_mau_lower_bound),
      estimateMauUpper: num(row.estimate_mau_upper_bound),
      estimateDau: num(row.estimate_dau),
      currency: input.currency,
    };
  }
}

const CONVERSION_ACTIONS = [
  'purchase',
  'offsite_conversion.fb_pixel_purchase',
  'lead',
  'complete_registration',
  'onsite_conversion.messaging_conversation_started_7d',
];

export function mapMetaInsightRow(r: Record<string, unknown>): AdsProviderInsightRow {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const actions = (r.actions as Array<{ action_type: string; value: string }>) ?? [];
  const values = (r.action_values as Array<{ action_type: string; value: string }>) ?? [];
  const sumFor = (list: Array<{ action_type: string; value: string }>) =>
    list
      .filter((a) => CONVERSION_ACTIONS.includes(a.action_type))
      .reduce((t, a) => t + (Number(a.value) || 0), 0);
  return {
    externalCampaignId: String(r.campaign_id ?? ''),
    date: String(r.date_start ?? '').slice(0, 10),
    impressions: Math.round(num(r.impressions)),
    reach: Math.round(num(r.reach)),
    clicks: Math.round(num(r.clicks)),
    spend: Math.round(num(r.spend) * 100) / 100,
    conversions: Math.round(sumFor(actions)),
    revenue: Math.round(sumFor(values) * 100) / 100,
  };
}
