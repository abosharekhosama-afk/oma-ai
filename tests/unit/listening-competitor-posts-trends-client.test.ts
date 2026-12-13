import { describe, expect, it } from 'vitest';
import {
  collectCompetitorPosts,
  collectXPosts,
  collectYoutubePosts,
  isoDurationSeconds,
  type FetchLike,
} from '../../apps/worker/src/competitor/competitor-posts';
import {
  GoogleTrendsClient,
  RequestSpacer,
  TrendsRateLimitedError,
  type TrendsResponse,
} from '../../apps/worker/src/listening/google-trends';

function jsonRes(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

describe('isoDurationSeconds', () => {
  it('parses ISO-8601 durations', () => {
    expect(isoDurationSeconds('PT45S')).toBe(45);
    expect(isoDurationSeconds('PT1H2M3S')).toBe(3723);
    expect(isoDurationSeconds('P1DT1S')).toBe(86401);
    expect(isoDurationSeconds('nope')).toBeNull();
    expect(isoDurationSeconds(null)).toBeNull();
  });
});

describe('collectYoutubePosts', () => {
  const env = { YOUTUBE_API_KEY: 'yt-key' } as NodeJS.ProcessEnv;
  const route: FetchLike = async (url) => {
    if (url.includes('/channels?')) {
      return jsonRes({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] });
    }
    if (url.includes('/playlistItems?')) {
      return jsonRes({
        items: [{ contentDetails: { videoId: 'v1' } }, { contentDetails: { videoId: 'v2' } }],
      });
    }
    return jsonRes({
      items: [
        {
          id: 'v1',
          snippet: { title: 'Quick tip', description: 'desc', publishedAt: '2026-12-10T10:00:00Z' },
          statistics: { viewCount: '1000', likeCount: '50', commentCount: '5' },
          contentDetails: { duration: 'PT30S' },
        },
        {
          id: 'v2',
          snippet: { title: 'Long review', publishedAt: '2026-12-01T10:00:00Z' },
          statistics: { viewCount: '200' },
          contentDetails: { duration: 'PT12M' },
        },
      ],
    });
  };
  it('stores text, format, time and engagement; shorts are reels', async () => {
    const posts = await collectYoutubePosts('UC1', route, env);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({
      platformPostId: 'v1',
      format: 'REEL',
      views: 1000,
      likes: 50,
      comments: 5,
      shares: null,
    });
    expect(posts[0]!.text).toContain('Quick tip');
    expect(posts[0]!.publishedAt!.toISOString()).toBe('2026-12-10T10:00:00.000Z');
    expect(posts[1]).toMatchObject({ format: 'VIDEO', likes: null });
  });
  it('fails with a config error (not a source error) without a key', async () => {
    await expect(collectYoutubePosts('UC1', route, {} as NodeJS.ProcessEnv)).rejects.toThrow(
      /key_missing/i,
    );
  });
  it('surfaces http errors without leaking the key', async () => {
    const bad: FetchLike = async () => jsonRes({ error: { message: 'quotaExceeded' } }, 403);
    await expect(collectYoutubePosts('UC1', bad, env)).rejects.toThrow('quotaExceeded');
  });
});

describe('collectXPosts', () => {
  const env = { X_BEARER_TOKEN: 'tok' } as NodeJS.ProcessEnv;
  const calls: string[] = [];
  const route: FetchLike = async (url) => {
    calls.push(url);
    if (url.includes('/users/by/username/')) return jsonRes({ data: { id: '42' } });
    return jsonRes({
      data: [
        {
          id: 't1',
          text: 'photo post',
          created_at: '2026-12-11T09:00:00Z',
          attachments: { media_keys: ['m1'] },
          public_metrics: {
            like_count: 10,
            reply_count: 2,
            retweet_count: 3,
            quote_count: 1,
            impression_count: 900,
          },
        },
        {
          id: 't2',
          text: 'plain text',
          created_at: '2026-12-09T09:00:00Z',
          public_metrics: { like_count: 1 },
        },
      ],
      includes: { media: [{ media_key: 'm1', type: 'photo' }] },
    });
  };
  it('resolves handles, detects format from attachments and keeps metrics', async () => {
    const posts = await collectXPosts('@acme', route, env);
    expect(calls[0]).toContain('/users/by/username/acme');
    expect(posts[0]).toMatchObject({
      format: 'IMAGE',
      likes: 10,
      comments: 2,
      shares: 4,
      views: 900,
    });
    expect(posts[0]!.permalink).toBe('https://x.com/acme/status/t1');
    expect(posts[1]).toMatchObject({ format: 'TEXT', views: null });
  });
  it('config error without a token', async () => {
    await expect(collectXPosts('acme', route, {} as NodeJS.ProcessEnv)).rejects.toThrow(
      /token_missing/i,
    );
  });
  it('other platforms are not supported (unavailable)', async () => {
    await expect(collectCompetitorPosts({ platform: 'INSTAGRAM', handle: 'a' })).rejects.toThrow(
      /not_configured/,
    );
  });
});

/* ───────────── Google Trends client ───────────── */
const res = (body: string, status = 200, cookies: string[] = []): TrendsResponse => ({
  ok: status < 400,
  status,
  text: async () => body,
  headers: { get: () => null, getSetCookie: () => cookies },
});
const prefix = ")]}'\n";
const EXPLORE =
  prefix +
  JSON.stringify({
    widgets: [
      { id: 'TIMESERIES', token: 'tok-ts', request: { r: 1 } },
      { id: 'RELATED_QUERIES', token: 'tok-rq', request: { r: 2 } },
    ],
  });
const TIMELINE =
  prefix +
  JSON.stringify({
    default: {
      timelineData: [
        { time: '1', value: [10] },
        { time: '2', value: [20] },
      ],
    },
  });
const RELATED =
  prefix +
  JSON.stringify({
    default: {
      rankedList: [
        { rankedKeyword: [] },
        { rankedKeyword: [{ query: 'new thing', value: 300, formattedValue: '+300%' }] },
      ],
    },
  });

function client(handler: (url: string) => TrendsResponse, env: NodeJS.ProcessEnv = {}) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const c = new GoogleTrendsClient({
    env,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    fetch: async (url) => {
      urls.push(url);
      return handler(url);
    },
  });
  return { c, urls, sleeps };
}

describe('GoogleTrendsClient (free endpoints)', () => {
  it('fetches interest over time and rising related queries', async () => {
    const { c, urls } = client((url) => {
      if (url.includes('/api/explore')) return res(EXPLORE);
      if (url.includes('multiline')) return res(TIMELINE);
      if (url.includes('relatedsearches')) return res(RELATED);
      return res('', 200, ['NID=abc; path=/']);
    });
    const out = await c.fetchTerm('running shoes', 'SA');
    expect(out.provider).toBe('google_explore');
    expect(out.points).toHaveLength(2);
    expect(out.rising[0]).toMatchObject({ query: 'new thing', value: 300 });
    expect(urls.some((u) => u.includes('geo%22%3A%22SA'))).toBe(true);
  });
  it('spaces requests', async () => {
    const { c, sleeps } = client((url) =>
      url.includes('/api/explore')
        ? res(EXPLORE)
        : url.includes('multiline')
          ? res(TIMELINE)
          : url.includes('relatedsearches')
            ? res(RELATED)
            : res(''),
    );
    await c.fetchTerm('x', '');
    expect(sleeps.filter((s) => s >= 2000).length).toBeGreaterThanOrEqual(2);
  });
  it('backs off on 429 then succeeds', async () => {
    let first = true;
    const { c, sleeps } = client((url) => {
      if (url.includes('/api/explore')) {
        if (first) {
          first = false;
          return res('', 429);
        }
        return res(EXPLORE);
      }
      if (url.includes('multiline')) return res(TIMELINE);
      if (url.includes('relatedsearches')) return res(RELATED);
      return res('');
    });
    const out = await c.fetchTerm('x', '');
    expect(out.points).toHaveLength(2);
    expect(sleeps).toContain(4000);
  });
  it('keeps going without related queries when only that call fails', async () => {
    const { c } = client((url) => {
      if (url.includes('/api/explore')) return res(EXPLORE);
      if (url.includes('multiline')) return res(TIMELINE);
      if (url.includes('relatedsearches')) return res('', 500);
      return res('');
    });
    const out = await c.fetchTerm('x', '');
    expect(out.points).toHaveLength(2);
    expect(out.rising).toEqual([]);
  });
  it('persistent 429 raises TrendsRateLimitedError after the backoff ladder', async () => {
    const { c, sleeps } = client(() => res('', 429));
    await expect(c.fetchTerm('x', '')).rejects.toBeInstanceOf(TrendsRateLimitedError);
    expect(sleeps).toEqual(expect.arrayContaining([4000, 15000, 45000]));
  });
  it('a non-retryable status fails without leaking a url', async () => {
    const { c } = client(() => res('', 404));
    await expect(c.fetchTerm('x', '')).rejects.toThrow('google_trends_http_404');
  });
  it('missing widgets is a clean failure', async () => {
    const { c } = client((url) => (url.includes('/api/explore') ? res(prefix + '{}') : res('')));
    await expect(c.fetchTerm('x', '')).rejects.toThrow('google_trends_no_widgets');
  });
});

describe('GoogleTrendsClient (SerpAPI)', () => {
  const env = { SERPAPI_KEY: 'serp-key' } as NodeJS.ProcessEnv;
  it('uses SerpAPI when the key is set', async () => {
    const { c, urls } = client(
      (url) =>
        url.includes('RELATED_QUERIES')
          ? res(
              JSON.stringify({
                related_queries: { rising: [{ query: 'a', extracted_value: 200 }] },
              }),
            )
          : res(
              JSON.stringify({
                interest_over_time: {
                  timeline_data: [{ timestamp: '1', values: [{ extracted_value: 5 }] }],
                },
              }),
            ),
      env,
    );
    const out = await c.fetchTerm('x', 'AE');
    expect(out.provider).toBe('serpapi');
    expect(out.points).toHaveLength(1);
    expect(out.rising[0]!.query).toBe('a');
    expect(urls.every((u) => u.startsWith('https://serpapi.com/'))).toBe(true);
    expect(urls[0]).toContain('geo=AE');
  });
  it('falls back to the free endpoints when SerpAPI fails', async () => {
    const { c } = client((url) => {
      if (url.includes('serpapi.com')) return res('', 401);
      if (url.includes('/api/explore')) return res(EXPLORE);
      if (url.includes('multiline')) return res(TIMELINE);
      if (url.includes('relatedsearches')) return res(RELATED);
      return res('');
    }, env);
    expect((await c.fetchTerm('x', '')).provider).toBe('google_explore');
  });
});

describe('RequestSpacer', () => {
  it('delays back-to-back requests', async () => {
    const sleeps: number[] = [];
    let t = 1000;
    const sp = new RequestSpacer(
      2000,
      () => t,
      async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    );
    await sp.wait();
    await sp.wait();
    expect(sleeps).toEqual([2000]);
  });
});
