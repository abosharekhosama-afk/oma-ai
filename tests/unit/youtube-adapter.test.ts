import { describe, expect, it } from 'vitest';
import {
  classifyInsightsError,
  createSocialAdapter,
  evaluateMediaScheduleBlockers,
  humanizePublishError,
  isYouTubeShort,
  mapYouTubeInsights,
  socialReadiness,
  SocialProviderError,
  validateMediaForNetwork,
  YouTubeAdapter,
  youtubeTags,
  youtubeTitle,
  type FetchLike,
  type PublishablePage,
} from '@oma/domain';
import { oauthRedirectUri } from '../../apps/api/src/social/social.service';
import { authCallbackRedirectUri } from '../../apps/api/src/identity/oauth-providers.service';

type Call = { url: string; init?: RequestInit };
function mockFetch(routes: Array<[RegExp, (c: Call) => Response | Promise<Response>]>) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    const c = { url: String(url), init };
    calls.push(c);
    const r = routes.find(([re]) => re.test(c.url));
    if (!r) throw new Error('unexpected fetch ' + c.url);
    return r[1](c);
  };
  return { fn, calls };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const ENV = { GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret' };
const ALL_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];
const page = (meta: Record<string, unknown> = {}): PublishablePage => ({
  externalId: 'UCabc',
  name: 'My Channel',
  accessToken: 'at',
  refreshToken: 'rt',
  meta: { scopes: ALL_SCOPES, ...meta },
});

describe('YouTube adapter: config + OAuth', () => {
  it('reuses GOOGLE_CLIENT_ID by default and YOUTUBE_CLIENT_ID when set', () => {
    expect(new YouTubeAdapter({}).isConfigured()).toBe(false);
    const a = new YouTubeAdapter(ENV);
    expect(a.isConfigured()).toBe(true);
    expect(a.requiredEnv).toEqual(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
    const b = new YouTubeAdapter({ ...ENV, YOUTUBE_CLIENT_ID: 'yid', YOUTUBE_CLIENT_SECRET: 'ys' });
    expect(b.requiredEnv).toEqual(['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET']);
    const u = new URL(b.authorizeUrl({ state: 's1', redirectUri: 'https://w/cb' }));
    expect(u.searchParams.get('client_id')).toBe('yid');
  });

  it('builds a Google consent URL with offline access and the three scopes', () => {
    const u = new URL(
      new YouTubeAdapter(ENV).authorizeUrl({ state: 'st', redirectUri: 'https://w/cb' }),
    );
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('scope')!.split(' ')).toEqual(ALL_SCOPES);
    expect(u.searchParams.get('state')).toBe('st');
    expect(u.searchParams.get('redirect_uri')).toBe('https://w/cb');
  });

  it('is listed by the registry / readiness with missing env', () => {
    expect(createSocialAdapter('youtube', ENV)).toBeInstanceOf(YouTubeAdapter);
    const r = socialReadiness({}).find((x) => x.network === 'youtube')!;
    expect(r.available).toBe(false);
    expect(r.missing_env).toEqual(
      expect.arrayContaining(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']),
    );
  });

  it('exchanges the code and returns every channel of the account', async () => {
    const { fn, calls } = mockFetch([
      [
        /oauth2\.googleapis\.com\/token/,
        () =>
          json({
            access_token: 'AT',
            refresh_token: 'RT',
            expires_in: 3599,
            scope: ALL_SCOPES.join(' '),
          }),
      ],
      [
        /youtube\/v3\/channels/,
        () =>
          json({
            items: [
              {
                id: 'UC1',
                snippet: {
                  title: 'Brand One',
                  customUrl: '@brandone',
                  thumbnails: { high: { url: 'https://i/1.jpg' } },
                },
                statistics: { subscriberCount: '120' },
                contentDetails: { relatedPlaylists: { uploads: 'UU1' } },
              },
              { id: 'UC2', snippet: { title: 'Brand Two', thumbnails: {} }, statistics: {} },
            ],
          }),
      ],
    ]);
    const accounts = await new YouTubeAdapter(ENV, fn).exchangeCode({
      code: 'c',
      redirectUri: 'https://w/cb',
    });
    expect(accounts.map((a) => a.externalId)).toEqual(['UC1', 'UC2']);
    expect(accounts[0]).toMatchObject({
      name: 'Brand One',
      avatarUrl: 'https://i/1.jpg',
      token: { accessToken: 'AT', refreshToken: 'RT' },
      meta: { channel_id: 'UC1', uploads_playlist_id: 'UU1', username: 'brandone' },
    });
    const tokenBody = new URLSearchParams(String(calls[0]!.init?.body));
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenBody.get('client_secret')).toBe('gsecret');
    expect(calls[1]!.url).toContain('mine=true');
  });

  it('fails clearly when the Google account has no channel or skipped the upload scope', async () => {
    const noChannel = mockFetch([
      [/token/, () => json({ access_token: 'AT', scope: ALL_SCOPES.join(' ') })],
      [/channels/, () => json({ items: [] })],
    ]);
    await expect(
      new YouTubeAdapter(ENV, noChannel.fn).exchangeCode({ code: 'c', redirectUri: 'r' }),
    ).rejects.toThrow(/no_channel/);
    const noUpload = mockFetch([
      [/token/, () => json({ access_token: 'AT', scope: ALL_SCOPES.slice(1).join(' ') })],
    ]);
    await expect(
      new YouTubeAdapter(ENV, noUpload.fn).exchangeCode({ code: 'c', redirectUri: 'r' }),
    ).rejects.toThrow(/scope_missing/);
  });

  it('refresh keeps the stored refresh token (Google does not rotate it)', async () => {
    const { fn } = mockFetch([[/token/, () => json({ access_token: 'NEW', expires_in: 3600 })]]);
    const next = await new YouTubeAdapter(ENV, fn).refresh(page());
    expect(next).toMatchObject({ accessToken: 'NEW', refreshToken: 'rt' });
    expect(next!.expiresAt).toBeInstanceOf(Date);
  });
});

describe('YouTube adapter: publish', () => {
  const uploadRoutes = (
    videoResponse: unknown = { id: 'VID1', status: { privacyStatus: 'public' } },
  ) =>
    mockFetch([
      [
        /media\.example\/v\.mp4/,
        () =>
          new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'video/mp4' } }),
      ],
      [/media\.example\/t\.jpg/, () => new Response(new Uint8Array([9, 9]))],
      [
        /upload\/youtube\/v3\/videos\?uploadType=resumable/,
        () =>
          new Response(null, {
            status: 200,
            headers: { location: 'https://upload.example/session1' },
          }),
      ],
      [/upload\.example\/session1/, () => json(videoResponse)],
      [/thumbnails\/set/, () => json({ items: [] })],
    ]);

  it('uploads via a resumable session with title, tags, privacy and madeForKids=false', async () => {
    const { fn, calls } = uploadRoutes();
    const p = page();
    const res = await new YouTubeAdapter(ENV, fn).publish(p, {
      text: 'Summer sale is here!\nBig discounts all week #sale #Summer',
      media: [
        { url: 'https://media.example/v.mp4', mime: 'video/mp4', sizeBytes: 4 },
        { url: 'https://media.example/t.jpg', mime: 'image/jpeg' },
      ],
      contentType: 'VIDEO',
    });
    expect(res).toEqual({ externalId: 'VID1', url: 'https://www.youtube.com/watch?v=VID1' });
    const init = calls.find((c) => c.url.includes('uploadType=resumable'))!;
    const meta = JSON.parse(String(init.init?.body));
    expect(meta.snippet.title).toBe('Summer sale is here!');
    expect(meta.snippet.tags).toEqual(['sale', 'Summer']);
    expect(meta.snippet.categoryId).toBe('22');
    expect(meta.status).toMatchObject({ privacyStatus: 'public', selfDeclaredMadeForKids: false });
    const headers = init.init?.headers as Record<string, string>;
    expect(headers['x-upload-content-type']).toBe('video/mp4');
    expect(headers['x-upload-content-length']).toBe('4');
    expect(headers.authorization).toBe('Bearer at');
    const put = calls.find((c) => c.url.includes('session1'))!;
    expect(put.init?.method).toBe('PUT');
    expect(calls.some((c) => c.url.includes('thumbnails/set?videoId=VID1'))).toBe(true);
    expect(p.meta.youtube_last_video_id).toBe('VID1');
  });

  it('marks Reels as Shorts and honours YOUTUBE_PRIVACY_STATUS', async () => {
    const { fn, calls } = uploadRoutes({ id: 'S1', status: { privacyStatus: 'unlisted' } });
    const res = await new YouTubeAdapter(
      { ...ENV, YOUTUBE_PRIVACY_STATUS: 'unlisted' },
      fn,
    ).publish(page(), {
      text: 'Quick tip',
      mediaUrls: ['https://media.example/v.mp4'],
      contentType: 'REEL',
    });
    expect(res.url).toBe('https://www.youtube.com/shorts/S1');
    const meta = JSON.parse(String(calls.find((c) => c.url.includes('resumable'))!.init?.body));
    expect(meta.snippet.title).toBe('Quick tip #Shorts');
    expect(meta.status.privacyStatus).toBe('unlisted');
  });

  it('flags the unverified-project private lock as a warning', async () => {
    const { fn } = uploadRoutes({ id: 'P1', status: { privacyStatus: 'private' } });
    const p = page();
    const res = await new YouTubeAdapter(ENV, fn).publish(p, {
      text: 'Hello',
      mediaUrls: ['https://media.example/v.mp4'],
    });
    expect(res.warnings).toContain('private_lock');
    expect(p.meta.youtube_private_lock).toBe(true);
  });

  it('requires a video with a clear bilingual error', async () => {
    const { fn } = mockFetch([]);
    const err = await new YouTubeAdapter(ENV, fn)
      .publish(page(), {
        text: 'Photo only',
        media: [{ url: 'https://media.example/p.jpg', mime: 'image/jpeg' }],
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(SocialProviderError);
    expect(err.message).toMatch(/video_required/);
    expect(err.opts.retryable).toBe(false);
    expect(humanizePublishError(err.message, 'ar')).toContain('يوتيوب يتطلب ملف فيديو');
  });

  it('maps quotaExceeded to a non-retryable, non-reauth error', async () => {
    const { fn } = mockFetch([
      [
        /media\.example/,
        () => new Response(new Uint8Array([1]), { headers: { 'content-length': '1' } }),
      ],
      [
        /resumable/,
        () =>
          json(
            { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } },
            403,
          ),
      ],
    ]);
    const err = await new YouTubeAdapter(ENV, fn)
      .publish(page(), { text: 'x', mediaUrls: ['https://media.example/v.mp4'] })
      .catch((e) => e);
    expect(err.message).toMatch(/youtube \[quotaExceeded\]/);
    expect(err.opts).toMatchObject({
      retryable: false,
      reauth: false,
      providerCode: 'quotaExceeded',
    });
    expect(humanizePublishError(err.message, 'en')).toMatch(/daily quota/);
    expect(classifyInsightsError(err).kind).toBe('rate_limited');
  });

  it('asks to reconnect when the upload scope is missing', async () => {
    const err = await new YouTubeAdapter(ENV, mockFetch([]).fn)
      .publish(page({ scopes: ALL_SCOPES.slice(1) }), {
        text: 'x',
        mediaUrls: ['https://media.example/v.mp4'],
      })
      .catch((e) => e);
    expect(err.opts).toMatchObject({ reauth: true, providerCode: 'scope_missing' });
  });
});

describe('YouTube adapter: metrics', () => {
  it('maps Data API stats + Analytics into PostInsights', async () => {
    const { fn, calls } = mockFetch([
      [
        /youtube\/v3\/videos\?part=statistics/,
        () =>
          json({
            items: [
              {
                statistics: {
                  viewCount: '1000',
                  likeCount: '50',
                  commentCount: '7',
                  favoriteCount: '0',
                },
              },
            ],
          }),
      ],
      [
        /youtubeanalytics.*videoThumbnailImpressions/,
        () =>
          json({
            columnHeaders: [
              { name: 'videoThumbnailImpressions' },
              { name: 'videoThumbnailImpressionsClickRate' },
            ],
            rows: [[8000, 6.5]],
          }),
      ],
      [
        /youtubeanalytics/,
        () =>
          json({
            columnHeaders: [
              { name: 'views' },
              { name: 'estimatedMinutesWatched' },
              { name: 'averageViewDuration' },
              { name: 'averageViewPercentage' },
              { name: 'subscribersGained' },
              { name: 'shares' },
            ],
            rows: [[990, 1500, 90, 42.5, 12, 9]],
          }),
      ],
    ]);
    const ins = await new YouTubeAdapter(ENV, fn).fetchInsights(page(), 'VID1');
    expect(ins).toMatchObject({
      views: 1000,
      likes: 50,
      comments: 7,
      shares: 9,
      impressions: 8000,
      watchTimeMinutes: 1500,
      avgViewDurationSec: 90,
      avgViewPercentage: 42.5,
      subscribersGained: 12,
      impressionsCtr: 6.5,
    });
    const analyticsUrl = new URL(calls.find((c) => c.url.includes('youtubeanalytics'))!.url);
    expect(analyticsUrl.searchParams.get('filters')).toBe('video==VID1');
    expect(analyticsUrl.searchParams.get('ids')).toBe('channel==MINE');
  });

  it('still returns Data API stats when YouTube Analytics fails', async () => {
    const { fn } = mockFetch([
      [
        /youtube\/v3\/videos/,
        () => json({ items: [{ statistics: { viewCount: '10', likeCount: '1' } }] }),
      ],
      [/youtubeanalytics/, () => json({ error: { code: 403 } }, 403)],
    ]);
    const ins = await new YouTubeAdapter(ENV, fn).fetchInsights(page(), 'V');
    expect(ins).toMatchObject({ views: 10, likes: 1, comments: 0, impressions: 10 });
    expect(ins!.watchTimeMinutes).toBeUndefined();
  });

  it('throws account-level errors so the scheduler flags the account', async () => {
    const { fn } = mockFetch([
      [
        /youtube\/v3\/videos/,
        () => json({ error: { code: 401, errors: [{ reason: 'authError' }] } }, 401),
      ],
      [/token/, () => json({ error: 'invalid_grant' }, 400)],
    ]);
    const err = await new YouTubeAdapter(ENV, fn).fetchInsights(page(), 'V').catch((e) => e);
    expect(err).toBeInstanceOf(SocialProviderError);
    expect(classifyInsightsError(err).kind).toBe('reauth');
  });

  it('daily channel snapshot reads subscribers and yesterday views', async () => {
    const { fn } = mockFetch([
      [
        /youtube\/v3\/channels/,
        () =>
          json({
            items: [
              { statistics: { subscriberCount: '321', viewCount: '9000', videoCount: '12' } },
            ],
          }),
      ],
      [/youtubeanalytics/, () => json({ columnHeaders: [{ name: 'views' }], rows: [[77]] })],
    ]);
    const acc = await new YouTubeAdapter(ENV, fn).fetchAccountInsights(page());
    expect(acc).toMatchObject({
      followers: 321,
      impressions: 77,
      totalViews: 9000,
      videoCount: 12,
    });
  });

  it('lists recent uploads for historical import', async () => {
    const { fn } = mockFetch([
      [
        /playlistItems/,
        () =>
          json({
            items: [{ contentDetails: { videoId: 'A' } }, { contentDetails: { videoId: 'B' } }],
          }),
      ],
      [
        /youtube\/v3\/videos/,
        () =>
          json({
            items: [
              {
                id: 'A',
                snippet: { publishedAt: '2026-12-01T10:00:00Z' },
                statistics: { viewCount: '5' },
              },
              {
                id: 'B',
                snippet: { publishedAt: '2026-12-02T10:00:00Z' },
                statistics: { viewCount: '6' },
              },
            ],
          }),
      ],
    ]);
    const posts = await new YouTubeAdapter(ENV, fn).listRecentPosts(page());
    expect(posts.map((p) => p.externalPostId)).toEqual(['A', 'B']);
    expect(posts[0]!.insights?.views).toBe(5);
  });

  it('mapYouTubeInsights falls back to views for impressions', () => {
    expect(mapYouTubeInsights({ viewCount: '3' }, null)).toMatchObject({
      views: 3,
      impressions: 3,
    });
  });
});

describe('YouTube helpers + validation', () => {
  it('titles: first non-hashtag line, ≤100 chars, no angle brackets', () => {
    expect(youtubeTitle('#promo\n<New> drop!\nmore')).toBe('New drop!');
    expect(youtubeTitle('', 'Fallback')).toBe('Fallback');
    expect(Array.from(youtubeTitle('x'.repeat(300))).length).toBe(100);
  });
  it('tags from hashtags without duplicates or #Shorts', () => {
    expect(youtubeTags('#a #b #A #shorts #عروض')).toEqual(['a', 'b', 'عروض']);
  });
  it('Shorts detection', () => {
    expect(isYouTubeShort('REEL')).toBe(true);
    expect(
      isYouTubeShort('VIDEO', {
        url: 'u',
        mime: 'video/mp4',
        width: 1080,
        height: 1920,
        durationSec: 30,
      }),
    ).toBe(true);
    expect(
      isYouTubeShort('VIDEO', {
        url: 'u',
        mime: 'video/mp4',
        width: 1920,
        height: 1080,
        durationSec: 30,
      }),
    ).toBe(false);
  });
  it('composer validation requires a video for YouTube', () => {
    expect(validateMediaForNetwork('youtube', []).map((i) => i.code)).toEqual([
      'youtube_requires_video',
    ]);
    expect(
      validateMediaForNetwork('youtube', [{ mime: 'image/jpeg' }]).map((i) => i.code),
    ).toContain('youtube_requires_video');
    expect(
      validateMediaForNetwork('youtube', [{ mime: 'video/mp4' }, { mime: 'image/jpeg' }]).filter(
        (i) => i.severity === 'error',
      ),
    ).toEqual([]);
  });
  it('schedule readiness blocks a YouTube target without video', () => {
    const blockers = evaluateMediaScheduleBlockers({
      channel: 'youtube',
      targets: [{ socialPageId: 'p', network: 'YOUTUBE', status: 'CONNECTED' }],
      contentType: 'POST',
      media: [{ mime: 'image/png' }],
    });
    expect(blockers).toContainEqual(
      expect.objectContaining({
        code: 'MEDIA_POLICY',
        network: 'youtube',
        issue_code: 'youtube_requires_video',
      }),
    );
  });
});

describe('YouTube / Google OAuth redirect URIs', () => {
  it('prefers YOUTUBE_REDIRECT_URI, then the web base', () => {
    expect(
      oauthRedirectUri('youtube', {
        YOUTUBE_REDIRECT_URI: 'https://x.example/api/v1/social/oauth/youtube/callback',
        WEB_BASE_URL: 'https://wrong.example',
      }),
    ).toBe('https://x.example/api/v1/social/oauth/youtube/callback');
    expect(oauthRedirectUri('youtube', { WEB_BASE_URL: 'https://oma-ai-ecru.vercel.app/' })).toBe(
      'https://oma-ai-ecru.vercel.app/api/v1/social/oauth/youtube/callback',
    );
  });
  it('uses WEB_ORIGIN before the Render API host when WEB_BASE_URL is missing', () => {
    const env = {
      WEB_ORIGIN: 'https://oma-ai-ecru.vercel.app',
      API_PUBLIC_URL: 'https://oma-ai.onrender.com',
    };
    expect(oauthRedirectUri('youtube', env)).toBe(
      'https://oma-ai-ecru.vercel.app/api/v1/social/oauth/youtube/callback',
    );
    expect(authCallbackRedirectUri('google', env)).toBe(
      'https://oma-ai-ecru.vercel.app/api/v1/auth/oauth/google/callback',
    );
  });
});
