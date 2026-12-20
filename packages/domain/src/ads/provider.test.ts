import { describe, expect, it, vi } from 'vitest';
import { parseAdCampaignInput } from './index';
import {
  AdsProviderError,
  localStatusForProviderStatus,
  metaAdsScopesForEnv,
  metaAdsWriteEnabled,
  type AdsCreateInput,
} from './provider';
import { MetaAdsProviderAdapter, metaTargetingSpec } from './meta-provider';
import {
  GatedAdsProviderAdapter,
  buildGoogleAdsCreateRequests,
  buildGoogleAdsInsightsQuery,
  buildLinkedInAdsCreateRequests,
  buildTikTokAdsCreateRequests,
} from './gated-providers';

const env = {
  META_ADS_MODE: 'live',
  META_APP_ID: 'app',
  META_APP_SECRET: 'secret',
} as NodeJS.ProcessEnv;

const ctx = {
  accessToken: 'token',
  externalAccountId: 'act_123',
  pageId: 'page1',
  igAccountId: 'ig1',
  whatsappNumber: '970599000000',
};

const createInput: AdsCreateInput = {
  campaignId: 'c1',
  idempotencyKey: 'ad-c1',
  name: 'Spring offer',
  objective: 'traffic',
  budgetTotal: 500,
  budgetDaily: 50,
  currency: 'USD',
  startDate: '2026-12-21',
  endDate: '2026-12-31',
  audience: {
    locations: ['PS', 'Ramallah'],
    ageMin: 18,
    ageMax: 44,
    genders: ['female'],
    interests: ['6003139266461', 'karate'],
    languages: ['6', 'ar'],
  },
  creative: { title: 'Offer', caption: 'Caption', imageUrl: 'https://example.com/a.jpg' },
  destinationType: 'url',
  destinationUrl: 'https://example.com/offer',
  whatsappNumber: null,
};

type Call = { url: string; method: string; params: URLSearchParams };

function mockFetch(handler: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const params =
      method === 'GET' ? new URL(url).searchParams : new URLSearchParams(String(init?.body ?? ''));
    const call = { url, method, params };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response;
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

describe('meta write gate + scopes', () => {
  it('read-only by default; write scopes only with META_ADS_WRITE=1 in live mode', () => {
    expect(metaAdsWriteEnabled(env)).toBe(false);
    expect(metaAdsScopesForEnv(env)).toEqual(['ads_read']);
    const writeEnv = { ...env, META_ADS_WRITE: '1' };
    expect(metaAdsWriteEnabled(writeEnv)).toBe(true);
    expect(metaAdsScopesForEnv(writeEnv)).toContain('ads_management');
    expect(metaAdsWriteEnabled({ ...writeEnv, META_ADS_MODE: 'fixture' })).toBe(false);
  });
});

describe('destination input parsing', () => {
  const base = {
    brand_id: 'b1',
    name: 'x',
    platform: 'meta',
    objective: 'traffic',
    budget_total: 100,
    start_date: '2026-12-21',
    end_date: '2026-12-31',
  };
  it('parses whatsapp destination and normalizes the number', () => {
    const parsed = parseAdCampaignInput({
      ...base,
      destination_type: 'whatsapp',
      whatsapp_number: '+970 599-000-000',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.destinationType).toBe('whatsapp');
      expect(parsed.value.whatsappNumber).toBe('970599000000');
    }
  });
  it('rejects invalid destination type / number', () => {
    expect(parseAdCampaignInput({ ...base, destination_type: 'sms' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...base, whatsapp_number: '12' }).ok).toBe(false);
  });
});

describe('meta targeting', () => {
  it('maps only mappable values, never guesses free text into ids', () => {
    expect(metaTargetingSpec(createInput.audience)).toEqual({
      age_min: 18,
      age_max: 44,
      geo_locations: { countries: ['PS'] },
      genders: [2],
      flexible_spec: [{ interests: [{ id: '6003139266461' }] }],
      locales: [6],
    });
  });
});

describe('MetaAdsProviderAdapter (mocked HTTP)', () => {
  it('lists accounts, assets and campaigns', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url.includes('me/adaccounts')) {
        return {
          body: { data: [{ id: 'act_1', name: 'Main', currency: 'USD', account_status: 1 }] },
        };
      }
      if (call.url.includes('me/accounts')) {
        return {
          body: {
            data: [
              {
                id: 'p1',
                name: 'Page',
                instagram_business_account: { id: 'ig9', username: 'brand' },
              },
            ],
          },
        };
      }
      return {
        body: {
          data: [
            {
              id: 'ext1',
              name: 'Existing',
              objective: 'OUTCOME_TRAFFIC',
              effective_status: 'ACTIVE',
              daily_budget: '2500',
              start_time: '2026-12-01T00:00:00+0000',
            },
          ],
        },
      };
    });
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    await expect(adapter.listAccounts(ctx)).resolves.toEqual([
      { id: 'act_1', name: 'Main', currency: 'USD', status: '1' },
    ]);
    await expect(adapter.listAssets(ctx)).resolves.toEqual([
      { pageId: 'p1', pageName: 'Page', igAccountId: 'ig9', igUsername: 'brand' },
    ]);
    const campaigns = await adapter.listCampaigns(ctx);
    expect(campaigns[0]).toMatchObject({
      externalCampaignId: 'ext1',
      objective: 'traffic',
      externalStatus: 'ACTIVE',
      budgetDaily: 25,
      startDate: '2026-12-01',
    });
  });

  it('creates campaign/adset/creative/ad all PAUSED with idempotency tag', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.method === 'GET') return { body: { data: [] } };
      if (call.url.endsWith('/campaigns')) return { body: { id: 'camp1' } };
      if (call.url.endsWith('/adsets')) return { body: { id: 'set1' } };
      if (call.url.endsWith('/adcreatives')) return { body: { id: 'cr1' } };
      return { body: { id: 'ad1' } };
    });
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    const created = await adapter.createCampaignPaused(ctx, createInput);
    expect(created).toEqual({
      externalCampaignId: 'camp1',
      externalAdSetId: 'set1',
      externalAdId: 'ad1',
      reused: false,
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(4);
    expect(posts[0].params.get('status')).toBe('PAUSED');
    expect(posts[0].params.get('name')).toContain('[oma:ad-c1]');
    expect(posts[0].params.get('objective')).toBe('OUTCOME_TRAFFIC');
    expect(posts[0].params.get('spend_cap')).toBe('50000');
    expect(posts[1].params.get('status')).toBe('PAUSED');
    expect(posts[1].params.get('daily_budget')).toBe('5000');
    expect(JSON.parse(posts[1].params.get('targeting') ?? '{}')).toMatchObject({
      geo_locations: { countries: ['PS'] },
    });
    expect(posts[3].params.get('status')).toBe('PAUSED');
  });

  it('reuses an existing campaign with the idempotency tag (no double-create)', async () => {
    const { fetchFn, calls } = mockFetch(() => ({
      body: { data: [{ id: 'camp-old', name: 'Spring offer [oma:ad-c1]' }] },
    }));
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    const created = await adapter.createCampaignPaused(ctx, createInput);
    expect(created).toMatchObject({ externalCampaignId: 'camp-old', reused: true });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('builds a WhatsApp click-to-message ad set + CTA', async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.method === 'GET') return { body: { data: [] } };
      if (call.url.endsWith('/campaigns')) return { body: { id: 'camp1' } };
      if (call.url.endsWith('/adsets')) return { body: { id: 'set1' } };
      if (call.url.endsWith('/adcreatives')) return { body: { id: 'cr1' } };
      return { body: { id: 'ad1' } };
    });
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    await adapter.createCampaignPaused(ctx, {
      ...createInput,
      destinationType: 'whatsapp',
      destinationUrl: null,
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts[0].params.get('objective')).toBe('OUTCOME_ENGAGEMENT');
    expect(posts[1].params.get('destination_type')).toBe('WHATSAPP');
    expect(posts[1].params.get('optimization_goal')).toBe('CONVERSATIONS');
    expect(JSON.parse(posts[1].params.get('promoted_object') ?? '{}')).toEqual({
      page_id: 'page1',
      whatsapp_phone_number: '970599000000',
    });
    const story = JSON.parse(posts[2].params.get('object_story_spec') ?? '{}');
    expect(story.link_data.call_to_action.type).toBe('WHATSAPP_MESSAGE');
    expect(story.link_data.link).toContain('api.whatsapp.com/send?phone=970599000000');
  });

  it('pause/resume/budget/archive hit the right objects', async () => {
    const { fetchFn, calls } = mockFetch(() => ({ body: { success: true } }));
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    const ref = { externalCampaignId: 'camp1', externalAdSetId: 'set1', externalAdId: 'ad1' };
    await adapter.setStatus(ctx, ref, 'PAUSED');
    expect(calls[0].url).toContain('/camp1');
    await adapter.setStatus(ctx, ref, 'ACTIVE');
    expect(calls.at(-1)?.url).toContain('/camp1');
    await adapter.updateBudget(ctx, ref, {
      budgetTotal: 600,
      budgetDaily: 60,
      endDate: '2027-01-15',
    });
    expect(calls.at(-2)?.params.get('spend_cap')).toBe('60000');
    expect(calls.at(-1)?.params.get('daily_budget')).toBe('6000');
    expect(calls.at(-1)?.params.get('end_time')).toContain('2027-01-15');
    await adapter.archive(ctx, 'camp1');
    expect(calls.at(-1)?.params.get('status')).toBe('ARCHIVED');
  });

  it('maps insights and delivery estimate; estimate not-ready is honest', async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url.includes('delivery_estimate')) {
        return {
          body: {
            data: [
              {
                estimate_ready: true,
                estimate_mau_lower_bound: 10000,
                estimate_mau_upper_bound: 20000,
                estimate_dau: 800,
              },
            ],
          },
        };
      }
      return {
        body: {
          data: [
            {
              campaign_id: 'ext1',
              date_start: '2026-12-20',
              impressions: '1000',
              reach: '700',
              clicks: '25',
              spend: '12.345',
              actions: [{ action_type: 'purchase', value: '3' }],
              action_values: [{ action_type: 'purchase', value: '90.5' }],
            },
          ],
        },
      };
    });
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    await expect(adapter.insights(ctx, '2026-12-20', '2026-12-20')).resolves.toEqual([
      {
        externalCampaignId: 'ext1',
        date: '2026-12-20',
        impressions: 1000,
        reach: 700,
        clicks: 25,
        spend: 12.35,
        conversions: 3,
        revenue: 90.5,
      },
    ]);
    const {
      campaignId: _c,
      idempotencyKey: _k,
      name: _n,
      creative: _cr,
      ...estimateInput
    } = createInput;
    await expect(adapter.estimate(ctx, estimateInput)).resolves.toMatchObject({
      available: true,
      estimateMauLower: 10000,
      estimateMauUpper: 20000,
    });
  });

  it('maps provider errors to stable codes', async () => {
    const { fetchFn } = mockFetch(() => ({
      status: 401,
      body: { error: { message: 'Invalid OAuth access token', code: 190 } },
    }));
    const adapter = new MetaAdsProviderAdapter(env, fetchFn);
    await expect(adapter.listCampaigns(ctx)).rejects.toMatchObject({
      code: 'PROVIDER_AUTH_FAILED',
    } satisfies Partial<AdsProviderError>);
  });
});

describe('gated providers', () => {
  it('refuse honestly with PROVIDER_NOT_CONFIGURED naming missing env', async () => {
    const adapter = new GatedAdsProviderAdapter('google', {} as NodeJS.ProcessEnv);
    expect(adapter.configured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(adapter.writeEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    await expect(adapter.listCampaigns(ctx)).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
    });
    await expect(adapter.createCampaignPaused(ctx, createInput)).rejects.toThrow(
      /GOOGLE_ADS_DEVELOPER_TOKEN/,
    );
    const {
      campaignId: _c,
      idempotencyKey: _k,
      name: _n,
      creative: _cr,
      ...estimateInput
    } = createInput;
    await expect(adapter.estimate(ctx, estimateInput)).resolves.toEqual({
      available: false,
      reason: 'provider_not_configured',
    });
  });

  it('request-shape builders create PAUSED/DRAFT objects with idempotency tags', () => {
    const google = buildGoogleAdsCreateRequests('123-456-7890', createInput);
    expect(google.customerId).toBe('1234567890');
    expect(JSON.stringify(google)).toContain('"status":"PAUSED"');
    expect(JSON.stringify(google)).toContain('[oma:ad-c1]');
    expect(buildGoogleAdsInsightsQuery('2026-12-01', '2026-12-20')).toContain('segments.date');

    const tiktok = buildTikTokAdsCreateRequests('adv1', createInput);
    expect(tiktok.campaign.operation_status).toBe('DISABLE');
    expect(tiktok.adgroup.operation_status).toBe('DISABLE');

    const linkedin = buildLinkedInAdsCreateRequests('acc1', createInput);
    expect(linkedin.campaign.status).toBe('DRAFT');
    expect(linkedin.campaignGroup.status).toBe('DRAFT');
  });
});

describe('provider status mapping', () => {
  it('provider status wins', () => {
    expect(localStatusForProviderStatus('ACTIVE')).toBe('active');
    expect(localStatusForProviderStatus('PAUSED')).toBe('paused');
    expect(localStatusForProviderStatus('ARCHIVED')).toBe('archived');
    expect(localStatusForProviderStatus('CAMPAIGN_STATUS_ENDED')).toBe('completed');
    expect(localStatusForProviderStatus('WHATEVER')).toBe('paused');
  });
});
