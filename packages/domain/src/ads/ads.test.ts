import { describe, expect, it } from 'vitest';
import {
  DemoAdProviderAdapter,
  LiveAdProviderAdapter,
  adActiveLimitForPlan,
  adCampaignEditable,
  adTransitionTarget,
  aggregateAdMetrics,
  deriveAdMetrics,
  generateDemoAdMetrics,
  parseAdCampaignInput,
  parseStoredAdAudience,
} from './index';

const validBody = {
  brand_id: 'brand-1',
  name: 'Spring promo',
  platform: 'meta',
  objective: 'sales',
  budget_total: 500,
  budget_daily: 50,
  currency: 'usd',
  start_date: '2026-12-20',
  end_date: '2026-12-31',
  audience: {
    locations: ['Dubai'],
    age_min: 25,
    age_max: 44,
    genders: ['all'],
    interests: ['fitness'],
    languages: ['ar', 'en'],
  },
  destination_url: 'https://example.com/offer',
  creative: { title: 'Offer', caption: 'Save now', image_url: 'https://example.com/a.png' },
};

describe('parseAdCampaignInput', () => {
  it('accepts a valid campaign and normalizes currency', () => {
    const parsed = parseAdCampaignInput(validBody);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.currency).toBe('USD');
      expect(parsed.value.audience.ageMin).toBe(25);
      expect(parsed.value.contentItemId).toBeNull();
    }
  });

  it('rejects non-positive total and daily above total', () => {
    expect(parseAdCampaignInput({ ...validBody, budget_total: 0 }).ok).toBe(false);
    const daily = parseAdCampaignInput({ ...validBody, budget_daily: 501 });
    expect(daily.ok).toBe(false);
    if (!daily.ok) {
      expect(daily.errors).toContainEqual({
        field: 'budget_daily',
        code: 'greater_than_budget_total',
      });
    }
  });

  it('rejects end before start and invalid dates', () => {
    expect(parseAdCampaignInput({ ...validBody, end_date: '2026-12-19' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, start_date: '2026-02-30' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, start_date: '20/12/2026' }).ok).toBe(false);
  });

  it('rejects bad currency and non-http destination', () => {
    expect(parseAdCampaignInput({ ...validBody, currency: 'US' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, currency: 'US1' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, destination_url: 'javascript:alert(1)' }).ok).toBe(
      false,
    );
    expect(parseAdCampaignInput({ ...validBody, destination_url: 'ftp://x.test' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, destination_url: '' }).ok).toBe(true);
  });

  it('enforces audience age bounds 13-65 and min <= max', () => {
    const withAge = (age_min: number, age_max: number) =>
      parseAdCampaignInput({ ...validBody, audience: { ...validBody.audience, age_min, age_max } });
    expect(withAge(12, 44).ok).toBe(false);
    expect(withAge(25, 66).ok).toBe(false);
    expect(withAge(45, 44).ok).toBe(false);
    expect(withAge(13, 65).ok).toBe(true);
  });

  it('caps locations/interests arrays', () => {
    const many = Array.from({ length: 51 }, (_, i) => `place-${i}`);
    const parsed = parseAdCampaignInput({
      ...validBody,
      audience: { ...validBody.audience, locations: many },
    });
    expect(parsed.ok).toBe(false);
    const interests = parseAdCampaignInput({
      ...validBody,
      audience: { ...validBody.audience, interests: many },
    });
    expect(interests.ok).toBe(false);
  });

  it('rejects unknown platform/objective and missing brand/name', () => {
    expect(parseAdCampaignInput({ ...validBody, platform: 'snapchat' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, objective: 'viral' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, brand_id: '' }).ok).toBe(false);
    expect(parseAdCampaignInput({ ...validBody, name: '  ' }).ok).toBe(false);
  });

  it('defaults audience when omitted and round-trips stored JSON', () => {
    const parsed = parseAdCampaignInput({ ...validBody, audience: undefined });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const stored = parseStoredAdAudience(JSON.stringify(parsed.value.audience));
      expect(stored).toEqual(parsed.value.audience);
    }
  });
});

describe('lifecycle', () => {
  it('walks draft -> pending -> paused(approved) -> active -> paused -> active -> completed', () => {
    expect(adTransitionTarget('draft', 'submit')).toBe('pending_approval');
    expect(adTransitionTarget('pending_approval', 'approve')).toBe('paused');
    expect(adTransitionTarget('pending_approval', 'reject')).toBe('draft');
    expect(adTransitionTarget('paused', 'activate')).toBe('active');
    expect(adTransitionTarget('active', 'pause')).toBe('paused');
    expect(adTransitionTarget('paused', 'resume')).toBe('active');
    expect(adTransitionTarget('active', 'complete')).toBe('completed');
    expect(adTransitionTarget('paused', 'complete')).toBe('completed');
  });

  it('rejects invalid transitions and allows duplicate from any status', () => {
    expect(adTransitionTarget('draft', 'activate')).toBeNull();
    expect(adTransitionTarget('draft', 'approve')).toBeNull();
    expect(adTransitionTarget('active', 'submit')).toBeNull();
    expect(adTransitionTarget('completed', 'resume')).toBeNull();
    for (const status of ['draft', 'pending_approval', 'paused', 'active', 'completed'] as const) {
      expect(adTransitionTarget(status, 'duplicate')).toBe('draft');
    }
  });

  it('only draft/paused are editable', () => {
    expect(adCampaignEditable('draft')).toBe(true);
    expect(adCampaignEditable('paused')).toBe(true);
    expect(adCampaignEditable('active')).toBe(false);
    expect(adCampaignEditable('pending_approval')).toBe(false);
    expect(adCampaignEditable('completed')).toBe(false);
  });

  it('plan active limits: starter 3, pro 20, agency unlimited', () => {
    expect(adActiveLimitForPlan('starter')).toBe(3);
    expect(adActiveLimitForPlan('pro')).toBe(20);
    expect(adActiveLimitForPlan('agency')).toBeNull();
  });
});

describe('metrics aggregation', () => {
  it('derives CTR/CPC/CPM/ROAS', () => {
    const summary = deriveAdMetrics({
      impressions: 10000,
      reach: 8000,
      clicks: 200,
      spend: 100,
      conversions: 10,
      revenue: 350,
    });
    expect(summary.ctr).toBeCloseTo(0.02);
    expect(summary.cpc).toBeCloseTo(0.5);
    expect(summary.cpm).toBeCloseTo(10);
    expect(summary.roas).toBeCloseTo(3.5);
  });

  it('is zero-safe and aggregates rows', () => {
    expect(
      deriveAdMetrics({
        impressions: 0,
        reach: 0,
        clicks: 0,
        spend: 0,
        conversions: 0,
        revenue: 0,
      }),
    ).toEqual({
      impressions: 0,
      reach: 0,
      clicks: 0,
      ctr: 0,
      cpc: 0,
      cpm: 0,
      spend: 0,
      conversions: 0,
      revenue: 0,
      roas: 0,
    });
    const total = aggregateAdMetrics([
      {
        date: '2026-12-20',
        impressions: 1000,
        reach: 900,
        clicks: 20,
        spend: 10,
        conversions: 1,
        revenue: 40,
        source: 'demo',
      },
      {
        date: '2026-12-21',
        impressions: 3000,
        reach: 2400,
        clicks: 60,
        spend: 30,
        conversions: 3,
        revenue: 120,
        source: 'demo',
      },
    ]);
    expect(total.impressions).toBe(4000);
    expect(total.spend).toBe(40);
    expect(total.ctr).toBeCloseTo(0.02);
    expect(total.roas).toBeCloseTo(4);
  });
});

describe('demo metrics generator', () => {
  const input = {
    campaignId: 'ad-123',
    platform: 'meta' as const,
    objective: 'sales' as const,
    budgetTotal: 300,
    budgetDaily: 50,
    startDate: '2026-12-20',
    throughDate: '2026-12-31',
  };

  it('is deterministic for the same campaign and dates', () => {
    expect(generateDemoAdMetrics(input)).toEqual(generateDemoAdMetrics(input));
    const other = generateDemoAdMetrics({ ...input, campaignId: 'ad-999' });
    expect(other).not.toEqual(generateDemoAdMetrics(input));
  });

  it('caps daily spend by daily budget and total spend by total budget', () => {
    const rows = generateDemoAdMetrics(input);
    expect(rows).toHaveLength(12);
    for (const row of rows) expect(row.spend).toBeLessThanOrEqual(50);
    const totalSpend = rows.reduce((sum, row) => sum + row.spend, 0);
    expect(totalSpend).toBeLessThanOrEqual(300);
    // Without a daily budget the even split still respects the total.
    const noDaily = generateDemoAdMetrics({ ...input, budgetDaily: null, budgetTotal: 120 });
    expect(noDaily.reduce((sum, row) => sum + row.spend, 0)).toBeLessThanOrEqual(120);
  });

  it('keeps a plausible funnel', () => {
    for (const row of generateDemoAdMetrics(input)) {
      expect(row.reach).toBeLessThanOrEqual(row.impressions);
      expect(row.clicks).toBeLessThanOrEqual(row.impressions);
      expect(row.conversions).toBeLessThanOrEqual(row.clicks);
      expect(row.source).toBe('demo');
    }
  });

  it('returns nothing before the start date', () => {
    expect(generateDemoAdMetrics({ ...input, throughDate: '2026-12-19' })).toEqual([]);
  });
});

describe('provider adapters', () => {
  const campaign = {
    campaignId: 'ad-123',
    platform: 'meta' as const,
    objective: 'traffic' as const,
    budgetTotal: 100,
    budgetDaily: 20,
    startDate: '2026-12-20',
    endDate: '2026-12-31',
  };

  it('demo adapter simulates metrics', async () => {
    const result = await new DemoAdProviderAdapter().activate(campaign, '2026-12-22');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.metrics).toHaveLength(3);
  });

  it('live adapter refuses without a connected account', async () => {
    const adapter = new LiveAdProviderAdapter({
      accountConnected: false,
      providerConfigured: false,
    });
    const result = await adapter.activate(campaign, '2026-12-22');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('AD_ACCOUNT_NOT_CONNECTED');
  });

  it('live adapter refuses when provider env is missing even with an account', async () => {
    const adapter = new LiveAdProviderAdapter({
      accountConnected: true,
      providerConfigured: false,
    });
    const result = await adapter.syncMetrics(campaign, '2026-12-22');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('AD_PROVIDER_NOT_CONFIGURED');
  });
});
