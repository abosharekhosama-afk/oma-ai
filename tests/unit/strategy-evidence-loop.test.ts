import { describe, expect, it } from 'vitest';
import {
  LinkedInAdapter,
  MetaAdapter,
  SocialProviderError,
  monthlyReviewFindings,
  type BrandContext,
} from '@oma/domain';
import { buildStrategyPlanPrompt, buildStrategyProposePrompt } from '@oma/ai';
import { buildSocialOverview, followerGrowth } from '../../apps/api/src/analytics/analytics-social';

type Route = [RegExp, (url: string) => Response];
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
function mockFetch(routes: Route[]) {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    for (const [re, h] of routes) if (re.test(url)) return h(url);
    return json({ error: { message: 'no route' } }, 404);
  };
  return { fn: fn as unknown as typeof fetch, calls };
}
const pg = (externalId: string) => ({ externalId, name: 'P', accessToken: 't', meta: {} });

describe('account insights adapters', () => {
  it('Instagram: followers, reach and profile views (total_value)', async () => {
    const m = mockFetch([
      [/\/ig1\?fields=followers_count/, () => json({ followers_count: 5400 })],
      [
        /metric=reach&/,
        () => json({ data: [{ name: 'reach', values: [{ value: 10 }, { value: 320 }] }] }),
      ],
      [
        /metric=profile_views/,
        () => json({ data: [{ name: 'profile_views', total_value: { value: 41 } }] }),
      ],
      [/metric=views/, () => json({ error: { code: 100, message: 'invalid metric' } }, 400)],
    ]);
    const out = await new MetaAdapter('instagram', {}, m.fn).fetchAccountInsights(pg('ig1'));
    expect(out).toMatchObject({ followers: 5400, reach: 320, profileViews: 41 });
    expect(out!.impressions).toBeUndefined();
  });

  it('Facebook: falls back to fan_count and older metric names', async () => {
    const m = mockFetch([
      [/\/p1\?fields=followers_count%2Cfan_count/, () => json({ fan_count: 800 })],
      [
        /metric=page_total_media_view_unique/,
        () => json({ error: { code: 100, message: 'x' } }, 400),
      ],
      [
        /metric=page_impressions_unique/,
        () => json({ data: [{ name: 'page_impressions_unique', values: [{ value: 77 }] }] }),
      ],
      [
        /metric=page_views_total/,
        () => json({ data: [{ name: 'page_views_total', values: [{ value: 5 }] }] }),
      ],
    ]);
    const out = await new MetaAdapter('facebook', {}, m.fn).fetchAccountInsights(pg('p1'));
    expect(out).toMatchObject({ followers: 800, reach: 77, profileViews: 5 });
  });

  it('Meta: expired token propagates as reauth', async () => {
    const m = mockFetch([[/graph/, () => json({ error: { code: 190, message: 'expired' } }, 400)]]);
    const err = await new MetaAdapter('instagram', {}, m.fn)
      .fetchAccountInsights(pg('ig1'))
      .catch((e) => e);
    expect(err).toBeInstanceOf(SocialProviderError);
    expect(err.opts.reauth).toBe(true);
  });

  it('LinkedIn: organizations only; followers + page views + unique impressions', async () => {
    const li = (fn: typeof fetch) => new LinkedInAdapter({}, fn);
    const none = mockFetch([]);
    expect(await li(none.fn).fetchAccountInsights(pg('urn:li:person:1'))).toBeNull();
    expect(none.calls).toHaveLength(0);
    const m = mockFetch([
      [/networkSizes/, () => json({ firstDegreeSize: 1500 })],
      [
        /organizationPageStatistics/,
        () =>
          json({
            elements: [{ totalPageStatistics: { views: { allPageViews: { pageViews: 33 } } } }],
          }),
      ],
      [
        /organizationalEntityShareStatistics/,
        () =>
          json({
            elements: [
              { totalShareStatistics: { uniqueImpressionsCount: 900, impressionCount: 1200 } },
            ],
          }),
      ],
    ]);
    const out = await li(m.fn).fetchAccountInsights(pg('urn:li:organization:42'));
    expect(out).toMatchObject({ followers: 1500, profileViews: 33, reach: 900, impressions: 1200 });
    const limited = mockFetch([[/networkSizes/, () => json({ message: 'throttled' }, 429)]]);
    await expect(
      li(limited.fn).fetchAccountInsights(pg('urn:li:organization:42')),
    ).rejects.toBeInstanceOf(SocialProviderError);
  });
});

describe('analytics overview: measured social metrics', () => {
  const range = {
    from: new Date('2026-12-01T00:00:00Z'),
    to: new Date('2026-12-03T23:59:59Z'),
    days: 3,
    bucket: 'day' as const,
    tz: 'UTC',
  };
  const postRow = (day: string, reach: number, likes: number, network = 'instagram') => ({
    publishedAt: new Date(day + 'T10:00:00Z'),
    network,
    reach,
    impressions: reach * 2,
    likes,
    comments: 0,
    shares: 0,
    views: null,
  });

  it('computes reach, engagements, engagement rate and a per-day series from snapshots', () => {
    const out = buildSocialOverview({
      range,
      granularity: 'day',
      posts: [
        postRow('2026-12-01', 1000, 50),
        postRow('2026-12-03', 3000, 150, 'facebook'),
        postRow('2026-11-29', 500, 10), // previous period
      ],
      accounts: [
        {
          socialPageId: 'a',
          network: 'instagram',
          day: '2026-12-01',
          followers: 1000,
          profileViews: 3,
        },
        {
          socialPageId: 'a',
          network: 'instagram',
          day: '2026-12-03',
          followers: 1100,
          profileViews: 4,
        },
        {
          socialPageId: 'b',
          network: 'facebook',
          day: '2026-12-02',
          followers: 500,
          profileViews: null,
        },
      ],
      connectedAccounts: 2,
    });
    expect(out.connected).toBe(true);
    expect(out.posts_measured).toBe(2);
    expect(out.kpis.reach).toMatchObject({ value: 4000, previous: 500 });
    expect(out.kpis.engagements.value).toBe(200);
    expect(out.kpis.engagement_rate.value).toBe(0.05);
    expect(out.kpis.followers.value).toBe(1600);
    expect(out.kpis.follower_growth.value).toBe(100);
    expect(out.kpis.profile_views.value).toBe(7);
    expect(out.series.map((s) => s.reach)).toEqual([1000, 0, 3000]);
    // Followers carry forward per account and sum across accounts.
    expect(out.series.map((s) => s.followers)).toEqual([1000, 1500, 1600]);
    expect(out.unavailable).toEqual(['views']);
    expect(out.by_network[0]).toMatchObject({ network: 'facebook', reach: 3000, followers: 500 });
  });

  it('reports metrics as unavailable (never estimated) without data', () => {
    const out = buildSocialOverview({
      range,
      granularity: 'day',
      posts: [],
      accounts: [],
      connectedAccounts: 0,
    });
    expect(out.connected).toBe(false);
    expect(out.kpis.reach.value).toBeNull();
    expect(out.kpis.engagement_rate.value).toBeNull();
    expect(out.series.every((s) => s.reach === null && s.followers === null)).toBe(true);
    expect(out.unavailable).toContain('followers');
    expect(out.unavailable).toContain('engagement_rate');
  });

  it('follower growth needs two readings per account', () => {
    expect(
      followerGrowth([
        { socialPageId: 'a', network: 'x', day: '2026-12-01', followers: 10, profileViews: null },
      ]),
    ).toEqual({ start: 10, end: 10, growth: null });
  });
});

describe('monthly review uses D7 scores when present', () => {
  it('reports the D7 score in performance findings', () => {
    const findings = monthlyReviewFindings({
      month: '2026-11',
      kpis: [],
      channels: [],
      pillars: [],
      flights: [],
      experiments: [],
      performance: {
        formats: [
          {
            key: 'REEL',
            posts: 3,
            avg_engagement_rate: 0.04,
            vs_brand_avg_pct: 60,
            avg_score: 160,
          },
          {
            key: 'STATIC',
            posts: 3,
            avg_engagement_rate: 0.01,
            vs_brand_avg_pct: -45,
            avg_score: 55,
          },
        ],
      },
    });
    const top = findings.find((f) => f.code === 'PERFORMANCE_TOP_FORMAT')!;
    const weak = findings.find((f) => f.code === 'PERFORMANCE_WEAK_FORMAT')!;
    expect(top.facts).toMatchObject({ d7_score: 160, vs_brand_avg_pct: 60 });
    expect(weak.facts).toMatchObject({ d7_score: 55 });
  });
});

describe('prompts carry the evidence pack only when present', () => {
  const brand = {
    compactText: 'Brand: Test',
    languages: ['en'],
  } as unknown as BrandContext;
  const evidence =
    'Measured evidence, last 60 days (6 posts scored). Formats — best: REEL 300 (2 posts)';

  it('strategy propose prompt', () => {
    const base = {
      language: 'en' as const,
      brand,
      organicEnabled: true,
      paidEnabled: false,
      sourceVersion: 'v1',
      foundation: {},
      organic: null,
      paid: null,
      audiences: [],
      kpis: [],
    };
    const without = buildStrategyProposePrompt(base);
    expect(without.system).not.toContain('MEASURED EVIDENCE');
    expect(without.user).not.toContain('measured_evidence');
    const withEv = buildStrategyProposePrompt({ ...base, performanceEvidence: evidence });
    expect(withEv.system).toContain('MEASURED EVIDENCE');
    expect(withEv.user).toContain('measured_evidence');
    expect(withEv.user).toContain('best: REEL 300');
  });

  it('strategy plan / monthly review prompt', () => {
    const base = {
      language: 'en' as const,
      brand,
      organicEnabled: true,
      paidEnabled: false,
      foundation: {},
      currentPlan: {},
    };
    expect(buildStrategyPlanPrompt({ ...base, performanceEvidence: '  ' }).user).not.toContain(
      'measured_evidence',
    );
    const p = buildStrategyPlanPrompt({
      ...base,
      performanceEvidence: evidence,
      reviewFindings: [{ code: 'PERFORMANCE_TOP_FORMAT' }],
    });
    expect(p.system).toContain('MEASURED EVIDENCE');
    expect(p.system).toContain('MONTHLY REVIEW REVISION');
    expect(p.user).toContain('measured_evidence');
    expect(p.estimatedTokens).toBeLessThan(2000);
  });
});
