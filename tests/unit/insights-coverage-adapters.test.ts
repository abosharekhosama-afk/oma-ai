import { describe, expect, it } from 'vitest';
import {
  LinkedInAdapter,
  MetaAdapter,
  SocialProviderError,
  TikTokAdapter,
  XAdapter,
} from '@oma/domain';
import {
  resolveChannelAnalyticsStatus,
  insightsHealthView,
} from '../../apps/api/src/content/channel-analytics';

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
const pg = { externalId: 'p1', name: 'P', accessToken: 't', meta: {} };

describe('insights adapters surface account-level errors', () => {
  it('Meta: expired token (code 190) throws reauth instead of returning null', async () => {
    const m = mockFetch([[/graph/, () => json({ error: { code: 190, message: 'expired' } }, 400)]]);
    const err = await new MetaAdapter('instagram', {}, m.fn)
      .fetchInsights(pg, 'm1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(SocialProviderError);
    expect(err.opts.reauth).toBe(true);
  });

  it('Meta: rate limit (code 4) throws; invalid metric still falls through', async () => {
    const m = mockFetch([
      [
        /graph/,
        () => json({ error: { code: 4, message: 'Application request limit reached' } }, 400),
      ],
    ]);
    await expect(
      new MetaAdapter('facebook', {}, m.fn).fetchInsights(pg, 'p9'),
    ).rejects.toBeInstanceOf(SocialProviderError);
    const ok = mockFetch([
      [
        /\/m1\/insights\?.*metric=views%2Creach%2Clikes%2Ccomments%2Csaved%2Cshares%2Ctotal_interactions/,
        () => json({ error: { code: 100, message: 'invalid metric' } }, 400),
      ],
      [
        /\/m1\/insights\?/,
        () =>
          json({
            data: [
              { name: 'views', values: [{ value: 300 }] },
              { name: 'reach', values: [{ value: 200 }] },
              { name: 'saved', values: [{ value: 7 }] },
            ],
          }),
      ],
      [/\/m1\?/, () => json({ like_count: 12, comments_count: 3 })],
    ]);
    const res = await new MetaAdapter('instagram', {}, ok.fn).fetchInsights(pg, 'm1');
    expect(res).toMatchObject({
      views: 300,
      reach: 200,
      impressions: 300,
      likes: 12,
      comments: 3,
      saves: 7,
    });
  });

  it('Instagram stories use the story metric set and skip like_count', async () => {
    const m = mockFetch([
      [
        /\/s1\/insights\?/,
        () =>
          json({
            data: [
              { name: 'reach', values: [{ value: 80 }] },
              { name: 'replies', values: [{ value: 4 }] },
              { name: 'views', values: [{ value: 120 }] },
            ],
          }),
      ],
    ]);
    const res = await new MetaAdapter('instagram', {}, m.fn).fetchInsights(pg, 's1', {
      contentType: 'STORY',
    });
    expect(res).toMatchObject({ reach: 80, comments: 4, views: 120 });
    expect(m.calls[0]).toContain('replies');
    expect(m.calls.some((c) => c.includes('like_count'))).toBe(false);
  });

  it('X / TikTok / LinkedIn: 401 and 429 throw, other errors return null', async () => {
    const x401 = mockFetch([[/api\.x\.com/, () => json({ title: 'Unauthorized' }, 401)]]);
    await expect(new XAdapter({}, x401.fn).fetchInsights(pg, '1')).rejects.toMatchObject({
      opts: { reauth: true },
    });
    const tt429 = mockFetch([
      [/tiktok/, () => json({ error: { code: 'rate_limit_exceeded' } }, 429)],
    ]);
    await expect(new TikTokAdapter({}, tt429.fn).fetchInsights(pg, 'v1')).rejects.toMatchObject({
      opts: { status: 429 },
    });
    const li404 = mockFetch([[/linkedin/, () => json({ message: 'not found' }, 404)]]);
    await expect(
      new LinkedInAdapter({}, li404.fn).fetchInsights(pg, 'urn:li:share:1'),
    ).resolves.toBeNull();
  });

  it('LinkedIn organization posts add impressions from share statistics', async () => {
    const m = mockFetch([
      [
        /socialActions/,
        () =>
          json({
            likesSummary: { totalLikes: 3 },
            commentsSummary: { totalFirstLevelComments: 1 },
          }),
      ],
      [
        /organizationalEntityShareStatistics/,
        () =>
          json({
            elements: [
              {
                totalShareStatistics: {
                  impressionCount: 900,
                  uniqueImpressionsCount: 700,
                  shareCount: 2,
                  clickCount: 15,
                  likeCount: 4,
                  commentCount: 1,
                },
              },
            ],
          }),
      ],
    ]);
    const res = await new LinkedInAdapter({}, m.fn).fetchInsights(
      { ...pg, externalId: 'urn:li:organization:42' },
      'urn:li:share:7',
    );
    expect(res).toMatchObject({
      impressions: 900,
      reach: 700,
      shares: 2,
      clicks: 15,
      likes: 4,
      comments: 1,
    });
  });
});

describe('channel analytics surfaces fetch health', () => {
  it('shows needs_reconnect / fetch_failed when there are no metrics yet', () => {
    const base = {
      isPublished: true,
      platformConnected: true,
      pageStatus: 'CONNECTED',
      externalPostId: 'x',
      hasLiveInsights: false,
    };
    expect(resolveChannelAnalyticsStatus({ ...base, insightsStatus: 'reauth' })).toBe(
      'needs_reconnect',
    );
    expect(resolveChannelAnalyticsStatus({ ...base, insightsStatus: 'permission' })).toBe(
      'needs_reconnect',
    );
    expect(resolveChannelAnalyticsStatus({ ...base, insightsStatus: 'failed' })).toBe(
      'fetch_failed',
    );
    expect(resolveChannelAnalyticsStatus({ ...base, insightsStatus: 'scheduled' })).toBe(
      'no_data_yet',
    );
    expect(
      resolveChannelAnalyticsStatus({ ...base, hasLiveInsights: true, insightsStatus: 'failed' }),
    ).toBe('ready');
  });
  it('health view flags attention and reconnect', () => {
    expect(
      insightsHealthView({ insightsStatus: 'reauth', lastInsightsError: 'expired' }),
    ).toMatchObject({
      insights_attention: true,
      insights_reconnect: true,
      insights_error: 'expired',
    });
    expect(
      insightsHealthView({
        insightsStatus: 'ok',
        nextInsightsAt: new Date('2026-12-10T00:00:00Z'),
      }),
    ).toMatchObject({
      insights_attention: false,
      next_insights_at: '2026-12-10T00:00:00.000Z',
    });
  });
});
