import { describe, expect, it } from 'vitest';
import {
  classifyPublishError,
  createSocialAdapter,
  humanizePublishError,
  normalizeSubreddit,
  parseRedditPendingId,
  RedditAdapter,
  redditFullname,
  redditPendingId,
  redditPublishErrorCopy,
  redditTitleAndBody,
  sanitizeRedditOptions,
  socialReadiness,
  SocialProviderError,
  validateMediaForNetwork,
  type FetchLike,
} from '@oma/domain';

type Call = { url: string; init?: RequestInit };
function mockFetch(routes: Array<[RegExp, (c: Call) => Response]>) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    const c = { url: String(url), init };
    calls.push(c);
    const r = routes.find(([re]) => re.test(c.url));
    if (!r) throw new Error(`unexpected fetch ${c.url}`);
    return r[1](c);
  };
  return { fn, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const form = (c: Call) => new URLSearchParams(String(c.init?.body ?? ''));
const header = (c: Call, name: string) =>
  (c.init?.headers as Record<string, string> | undefined)?.[name];

const env = {
  REDDIT_CLIENT_ID: 'cid',
  REDDIT_CLIENT_SECRET: 'csecret',
  REDDIT_USER_AGENT: 'web:oma-test:v1 (by /u/tester)',
};
const page = () => ({
  externalId: 'abc1',
  name: 'u/brand',
  accessToken: 'AT',
  refreshToken: 'RT',
  meta: { username: 'brand', profile_subscribers: 12 } as Record<string, unknown>,
});

describe('Reddit helpers', () => {
  it('normalises subreddit input', () => {
    expect(normalizeSubreddit('r/marketing')).toBe('marketing');
    expect(normalizeSubreddit('/r/Startups/')).toBe('Startups');
    expect(normalizeSubreddit('https://www.reddit.com/r/SaaS/comments/x')).toBe('SaaS');
    expect(normalizeSubreddit('u/brand')).toBe('u_brand');
    expect(normalizeSubreddit('bad name!')).toBeNull();
    expect(normalizeSubreddit('')).toBeNull();
  });
  it('derives the title from the first caption line', () => {
    expect(redditTitleAndBody('Hello world\n\nBody text')).toEqual({
      title: 'Hello world',
      body: 'Body text',
    });
    expect(redditTitleAndBody('Caption', { title: 'Custom' })).toEqual({
      title: 'Custom',
      body: 'Caption',
    });
    const long = redditTitleAndBody('word '.repeat(100));
    expect(long.title.length).toBeLessThanOrEqual(300);
  });
  it('parses fullnames and pending markers', () => {
    expect(redditFullname('t3_AbC')).toBe('t3_abc');
    expect(redditFullname('https://www.reddit.com/r/x/comments/zz9/title/')).toBe('t3_zz9');
    const marker = redditPendingId({ submittedAt: 100, assetId: 'as1', title: 'T', sr: 'pics' });
    expect(parseRedditPendingId(marker)).toEqual({
      submittedAt: 100,
      assetId: 'as1',
      title: 'T',
      sr: 'pics',
    });
    expect(parseRedditPendingId('t3_x')).toBeNull();
  });
  it('validates composer options', () => {
    expect(
      sanitizeRedditOptions({ subreddit: 'r/foo', title: ' T ', nsfw: true, flair_id: 'f1' }),
    ).toEqual({ subreddit: 'foo', title: 'T', nsfw: true, flairId: 'f1' });
    expect(() => sanitizeRedditOptions({ subreddit: 'bad name' })).toThrow('invalid_subreddit');
    expect(() => sanitizeRedditOptions({ kind: 'link' })).toThrow('link_requires_url');
    expect(() => sanitizeRedditOptions({ title: 'x'.repeat(301) })).toThrow('title_too_long');
  });
  it('allows text posts without media and warns on extra images', () => {
    expect(validateMediaForNetwork('reddit', [])).toEqual([]);
    const issues = validateMediaForNetwork('reddit', [
      { mime: 'image/jpeg' },
      { mime: 'image/png' },
    ]);
    expect(issues.find((i) => i.code === 'photo_count')?.severity).toBe('warning');
  });
  it('maps Reddit submit errors to bilingual copy', () => {
    const raw = 'reddit [SUBMIT_VALIDATION_FLAIR_REQUIRED]: Your post must contain post flair.';
    expect(classifyPublishError(raw)).toBe('PROVIDER_REJECTED');
    expect(redditPublishErrorCopy(raw, 'en')).toMatch(/requires post flair/);
    expect(humanizePublishError(raw, 'ar')).toMatch(/وسم/);
    expect(redditPublishErrorCopy('reddit [RATELIMIT]: wait', 'en')).toMatch(/rate-limiting/);
  });
  it('is offered only when Reddit keys are set', () => {
    const off = socialReadiness({ SOCIAL_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64) });
    expect(off.find((r) => r.network === 'reddit')?.available).toBe(false);
    const on = socialReadiness({ ...env, SOCIAL_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64) });
    expect(on.find((r) => r.network === 'reddit')?.available).toBe(true);
    expect(createSocialAdapter('reddit', env)).toBeInstanceOf(RedditAdapter);
  });
});

describe('Reddit adapter', () => {
  it('builds a permanent authorize URL with publishing scopes', () => {
    const a = new RedditAdapter(env);
    const u = new URL(a.authorizeUrl({ state: 's1', redirectUri: 'https://web/cb' }));
    expect(u.origin + u.pathname).toBe('https://www.reddit.com/api/v1/authorize');
    expect(u.searchParams.get('duration')).toBe('permanent');
    expect(u.searchParams.get('scope')).toBe('identity submit read history mysubreddits flair');
    expect(u.searchParams.get('redirect_uri')).toBe('https://web/cb');
  });

  it('exchanges the code with basic auth + UA and stores username, karma, avatar', async () => {
    const { fn, calls } = mockFetch([
      [
        /access_token/,
        () =>
          json({
            access_token: 'AT',
            refresh_token: 'RT',
            expires_in: 86400,
            scope: 'identity submit',
          }),
      ],
      [
        /api\/v1\/me/,
        () =>
          json({
            id: 'abc1',
            name: 'brand',
            icon_img: 'https://styles.redditmedia.com/a.png?width=256&amp;s=1',
            total_karma: 321,
            subreddit: { display_name: 'u_brand', subscribers: 12 },
          }),
      ],
    ]);
    const [acc] = await new RedditAdapter(env, fn).exchangeCode({
      code: 'c',
      redirectUri: 'https://web/cb',
    });
    expect(acc!.externalId).toBe('abc1');
    expect(acc!.name).toBe('u/brand');
    expect(acc!.avatarUrl).toBe('https://styles.redditmedia.com/a.png');
    expect(acc!.meta).toMatchObject({
      username: 'brand',
      total_karma: 321,
      profile_subscribers: 12,
    });
    expect(acc!.token.refreshToken).toBe('RT');
    expect(header(calls[0]!, 'authorization')).toBe(
      'Basic ' + Buffer.from('cid:csecret').toString('base64'),
    );
    expect(header(calls[0]!, 'user-agent')).toBe(env.REDDIT_USER_AGENT);
    expect(form(calls[0]!).get('grant_type')).toBe('authorization_code');
    expect(header(calls[1]!, 'user-agent')).toBe(env.REDDIT_USER_AGENT);
  });

  it('keeps the refresh token on refresh (Reddit does not rotate it)', async () => {
    const { fn } = mockFetch([
      [/access_token/, () => json({ access_token: 'AT2', expires_in: 3600 })],
    ]);
    const next = await new RedditAdapter(env, fn).refresh(page());
    expect(next).toMatchObject({ accessToken: 'AT2', refreshToken: 'RT' });
  });

  it('marks invalid_grant on refresh as reauth', async () => {
    const { fn } = mockFetch([[/access_token/, () => json({ error: 'invalid_grant' }, 400)]]);
    const err = await new RedditAdapter(env, fn).refresh(page()).catch((e) => e);
    expect(err).toBeInstanceOf(SocialProviderError);
    expect(err.opts.reauth).toBe(true);
  });

  it('submits a text post to the chosen subreddit with flair + flags', async () => {
    const { fn, calls } = mockFetch([
      [
        /api\/submit/,
        () =>
          json({
            json: {
              errors: [],
              data: { name: 't3_new1', url: 'https://www.reddit.com/r/foo/comments/new1/x/' },
            },
          }),
      ],
    ]);
    const res = await new RedditAdapter(env, fn).publish(page(), {
      text: 'My title\nBody here',
      options: { subreddit: 'r/foo', flairId: 'fl1', nsfw: true, spoiler: true },
    });
    expect(res).toEqual({
      externalId: 't3_new1',
      url: 'https://www.reddit.com/r/foo/comments/new1/x/',
    });
    const f = form(calls[0]!);
    expect(f.get('sr')).toBe('foo');
    expect(f.get('kind')).toBe('self');
    expect(f.get('title')).toBe('My title');
    expect(f.get('text')).toBe('Body here');
    expect(f.get('flair_id')).toBe('fl1');
    expect(f.get('nsfw')).toBe('true');
    expect(f.get('spoiler')).toBe('true');
    expect(header(calls[0]!, 'authorization')).toBe('Bearer AT');
  });

  it('posts to the user profile when no subreddit is set and supports link posts', async () => {
    const { fn, calls } = mockFetch([
      [/api\/submit/, () => json({ json: { errors: [], data: { name: 't3_l', url: 'u' } } })],
    ]);
    await new RedditAdapter(env, fn).publish(page(), {
      text: 'Read this',
      options: { url: 'https://oma.example/post' },
    });
    const f = form(calls[0]!);
    expect(f.get('sr')).toBe('u_brand');
    expect(f.get('kind')).toBe('link');
    expect(f.get('url')).toBe('https://oma.example/post');
  });

  it('maps flair-required (non-retryable) and RATELIMIT (retryable)', async () => {
    const run = async (errors: unknown) => {
      const { fn } = mockFetch([[/api\/submit/, () => json({ json: { errors } })]]);
      return new RedditAdapter(env, fn)
        .publish(page(), { text: 'T', options: { subreddit: 'foo' } })
        .catch((e) => e);
    };
    const flair = await run([
      ['SUBMIT_VALIDATION_FLAIR_REQUIRED', 'Your post must contain post flair.', 'flair'],
    ]);
    expect(flair).toBeInstanceOf(SocialProviderError);
    expect(flair.message).toMatch(/^reddit \[SUBMIT_VALIDATION_FLAIR_REQUIRED\]/);
    expect(flair.opts.retryable).toBe(false);
    const rl = await run([['RATELIMIT', 'Take a break for 5 minutes', 'ratelimit']]);
    expect(rl.opts.retryable).toBe(true);
    expect(rl.opts.providerCode).toBe('RATELIMIT');
  });

  it('refreshes the token once on a 401 and retries', async () => {
    let n = 0;
    const { fn } = mockFetch([
      [/access_token/, () => json({ access_token: 'AT-NEW', expires_in: 3600 })],
      [
        /api\/submit/,
        (c) => {
          n++;
          return header(c, 'authorization') === 'Bearer AT-NEW'
            ? json({ json: { errors: [], data: { name: 't3_r', url: 'u' } } })
            : json({ message: 'Unauthorized' }, 401);
        },
      ],
    ]);
    const p = page();
    const res = await new RedditAdapter(env, fn).publish(p, { text: 'T' });
    expect(res.externalId).toBe('t3_r');
    expect(p.accessToken).toBe('AT-NEW');
    expect(n).toBe(2);
  });

  it('uploads an image and resolves the async image post from submissions', async () => {
    const created = Math.floor(Date.now() / 1000) + 1;
    const { fn, calls } = mockFetch([
      [
        /cdn\.oma\/img\.jpg/,
        () =>
          new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } }),
      ],
      [
        /media\/asset\.json/,
        () =>
          json({
            args: {
              action: '//reddit-uploaded-media.s3.amazonaws.com',
              fields: [{ name: 'key', value: 'rte_images/as1' }],
            },
            asset: { asset_id: 'as1' },
          }),
      ],
      [/reddit-uploaded-media/, () => new Response('', { status: 201 })],
      [
        /api\/submit/,
        () =>
          json({
            json: { errors: [], data: { user_submitted_page: 'x', websocket_url: 'wss://x' } },
          }),
      ],
      [
        /submitted/,
        () =>
          json({
            data: {
              children: [
                {
                  data: {
                    name: 't3_img',
                    title: 'Pic',
                    subreddit: 'pics',
                    created_utc: created,
                    url: 'https://i.redd.it/as1.jpg',
                    permalink: '/r/pics/comments/img/pic/',
                  },
                },
              ],
            },
          }),
      ],
    ]);
    const a = new RedditAdapter(env, fn);
    a.pendingLookupDelayMs = 0;
    const res = await a.publish(page(), {
      text: 'Pic',
      media: [{ url: 'https://cdn.oma/img.jpg', mime: 'image/jpeg' }],
      options: { subreddit: 'pics' },
    });
    expect(res).toEqual({
      externalId: 't3_img',
      url: 'https://www.reddit.com/r/pics/comments/img/pic/',
    });
    const submit = calls.find((c) => /api\/submit/.test(c.url))!;
    expect(form(submit).get('kind')).toBe('image');
    expect(form(submit).get('url')).toBe(
      'https://reddit-uploaded-media.s3.amazonaws.com/rte_images/as1',
    );
  });

  it('returns a pending marker when the image post is not visible yet', async () => {
    const { fn } = mockFetch([
      [
        /cdn\.oma/,
        () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }),
      ],
      [
        /media\/asset\.json/,
        () =>
          json({
            args: { action: 'https://up.example', fields: [{ name: 'key', value: 'k' }] },
            asset: { asset_id: 'as9' },
          }),
      ],
      [/up\.example/, () => new Response(null, { status: 204 })],
      [/api\/submit/, () => json({ json: { errors: [], data: {} } })],
      [/submitted/, () => json({ data: { children: [] } })],
    ]);
    const a = new RedditAdapter(env, fn);
    a.pendingLookupDelayMs = 0;
    const res = await a.publish(page(), { text: 'Pic', mediaUrls: ['https://cdn.oma/a.png'] });
    expect(res.pending).toBe(true);
    expect(parseRedditPendingId(res.externalId)?.assetId).toBe('as9');
    expect(await a.fetchPublishStatus(page(), res.externalId)).toEqual({ status: 'PENDING' });
  });

  it('reads per-post engagement from /api/info', async () => {
    const { fn, calls } = mockFetch([
      [
        /api\/info/,
        () =>
          json({
            data: {
              children: [
                {
                  data: {
                    score: 40,
                    ups: 44,
                    upvote_ratio: 0.91,
                    num_comments: 7,
                    num_crossposts: 2,
                    view_count: null,
                  },
                },
              ],
            },
          }),
      ],
    ]);
    const ins = await new RedditAdapter(env, fn).fetchInsights(page(), 't3_abc');
    expect(ins).toMatchObject({ likes: 44, comments: 7, shares: 2, score: 40, upvoteRatio: 0.91 });
    expect(ins?.views).toBeUndefined();
    expect(calls[0]!.url).toContain('id=t3_abc');
  });

  it('throws account-level insight errors (429) so the scheduler backs off', async () => {
    const { fn } = mockFetch([[/api\/info/, () => json({ message: 'Too Many Requests' }, 429)]]);
    const err = await new RedditAdapter(env, fn)
      .fetchInsights({ ...page(), refreshToken: null }, 't3_a')
      .catch((e) => e);
    expect(err.opts.retryable).toBe(true);
  });

  it('snapshots karma and profile followers', async () => {
    const { fn } = mockFetch([
      [
        /api\/v1\/me/,
        () => json({ name: 'brand', total_karma: 500, subreddit: { subscribers: 33 } }),
      ],
    ]);
    const s = await new RedditAdapter(env, fn).fetchAccountInsights(page());
    expect(s).toMatchObject({ followers: 33, karma: 500 });
  });

  it('lists subreddits (profile first) and flairs', async () => {
    const { fn } = mockFetch([
      [
        /mine\/moderator/,
        () =>
          json({
            data: {
              children: [
                {
                  data: {
                    display_name: 'brandsub',
                    title: 'Brand',
                    subscribers: 5,
                    submission_type: 'any',
                  },
                },
              ],
            },
          }),
      ],
      [
        /mine\/subscriber/,
        () =>
          json({
            data: {
              children: [
                {
                  data: {
                    display_name: 'marketing',
                    title: 'Marketing',
                    subscribers: 900,
                    submission_type: 'self',
                  },
                },
                { data: { display_name: 'brandsub' } },
              ],
            },
          }),
      ],
      [/link_flair_v2/, () => json([{ id: 'f1', text: 'Question', text_editable: false }])],
      [/post_requirements/, () => json({ is_flair_required: true, title_text_max_length: 200 })],
    ]);
    const a = new RedditAdapter(env, fn);
    const subs = await a.listSubreddits(page());
    expect(subs.map((s) => s.name)).toEqual(['u_brand', 'brandsub', 'marketing']);
    expect(subs[1]!.moderator).toBe(true);
    expect(subs[2]!.submissionType).toBe('self');
    expect(await a.listFlairs(page(), 'marketing')).toEqual([
      { id: 'f1', text: 'Question', textEditable: false },
    ]);
    expect(await a.postRequirements(page(), 'marketing')).toMatchObject({
      flairRequired: true,
      titleMaxLength: 200,
    });
    expect(await a.listFlairs(page(), 'u_brand')).toEqual([]);
  });

  it('lists recent submissions and top-level comments', async () => {
    const { fn } = mockFetch([
      [
        /submitted/,
        () =>
          json({
            data: {
              children: [
                {
                  data: {
                    name: 't3_a',
                    created_utc: 1700000000,
                    permalink: '/r/x/comments/a/',
                    ups: 3,
                    num_comments: 1,
                  },
                },
              ],
            },
          }),
      ],
      [
        /comments\/a/,
        () =>
          json([
            { data: { children: [] } },
            {
              data: {
                children: [
                  {
                    kind: 't1',
                    data: {
                      name: 't1_c',
                      author: 'someone',
                      body: 'Nice!',
                      created_utc: 1700000100,
                    },
                  },
                  { kind: 'more', data: {} },
                ],
              },
            },
          ]),
      ],
    ]);
    const a = new RedditAdapter(env, fn);
    const posts = await a.listRecentPosts(page());
    expect(posts[0]).toMatchObject({
      externalPostId: 't3_a',
      url: 'https://www.reddit.com/r/x/comments/a/',
    });
    const comments = await a.listComments(page(), 't3_a');
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ id: 't1_c', author: 'someone', body: 'Nice!' });
  });
});
