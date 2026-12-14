import { publishMediaUrls } from '../time/publish-media';
import {
  expiresIn,
  httpError,
  readJson,
  SocialProviderError,
  type AccountInsights,
  type ConnectedAccount,
  type FetchLike,
  type PostInsights,
  type PublishablePage,
  type PublishInput,
  type PublishResult,
  type RecentNetworkPost,
  type SocialProviderAdapter,
  type TokenSet,
} from './adapter';

type Env = {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  /** public | unlisted | private (default public). */
  YOUTUBE_PRIVACY_STATUS?: string;
  /** YouTube video category id (default 22 = People & Blogs). */
  YOUTUBE_CATEGORY_ID?: string;
  /** caption (default: first caption line) | title (the post title). */
  YOUTUBE_TITLE_SOURCE?: string;
};

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATA_API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/youtube/v3';
const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2/reports';

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
] as const;

const VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo',
  'video/mpeg',
  'video/3gpp',
  'video/x-matroska',
]);
const THUMB_MIMES = new Set(['image/jpeg', 'image/png']);
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const PRIVACY = new Set(['public', 'unlisted', 'private']);
const SHORTS_CONTENT_TYPES = new Set(['REEL', 'STORY', 'SHORT', 'SHORTS']);

type MediaItem = {
  url: string;
  mime: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  durationSec?: number;
};

function inferMime(url: string): string {
  try {
    const outer = new URL(url);
    const source = outer.searchParams.get('url') ?? url;
    const path = new URL(source).pathname.toLowerCase();
    if (path.endsWith('.mp4') || path.endsWith('.m4v')) return 'video/mp4';
    if (path.endsWith('.mov')) return 'video/quicktime';
    if (path.endsWith('.webm')) return 'video/webm';
    if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
    if (path.endsWith('.png')) return 'image/png';
    if (path.endsWith('.webp')) return 'image/webp';
  } catch {
    /* invalid URL: the fetch below fails with a clear error */
  }
  return 'application/octet-stream';
}

const normMime = (m: string) => m.toLowerCase().split(';')[0]!.trim();
const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== '' && Number.isFinite(n) ? n : undefined;
};

/** YouTube titles: ≤100 chars, no angle brackets, never empty. */
export function youtubeTitle(text: string, fallback = 'Video'): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.replace(/#[\p{L}\p{N}_]+/gu, '').trim().length > 0) ?? '';
  const clean = firstLine.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  const base = clean || fallback.replace(/[<>]/g, '').trim() || 'Video';
  return Array.from(base).slice(0, 100).join('').trim();
}

/** Hashtags in the caption become tags (without #, ≤500 chars total, YouTube's limit). */
export function youtubeTags(text: string): string[] {
  const out: string[] = [];
  let total = 0;
  for (const m of text.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = m[1]!;
    if (out.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
    if (tag.toLowerCase() === 'shorts') continue;
    const cost = tag.length + (out.length ? 1 : 0);
    if (total + cost > 500) break;
    out.push(tag);
    total += cost;
  }
  return out;
}

/** Shorts: Reel/Story content type, or a known vertical video of ≤60s (3 min is allowed since 2024, we keep 60s). */
export function isYouTubeShort(contentType: string | null | undefined, video?: MediaItem): boolean {
  if (SHORTS_CONTENT_TYPES.has(String(contentType || '').toUpperCase())) return true;
  if (video?.width && video?.height && video.durationSec !== undefined) {
    return video.height > video.width && video.durationSec <= 60;
  }
  return false;
}

/** Map a YouTube/Google error body to a SocialProviderError with a clear, actionable message. */
export function youtubeError(res: Response, body: Record<string, unknown>): SocialProviderError {
  const err = (body.error ?? {}) as {
    errors?: Array<{ reason?: string; message?: string }>;
    message?: string;
    status?: string;
  };
  const reason =
    err.errors?.find((e) => typeof e.reason === 'string')?.reason ??
    (typeof body.error === 'string' ? body.error : undefined);
  const known: Record<string, { message: string; retryable: boolean; reauth?: boolean }> = {
    quotaExceeded: {
      message:
        'YouTube API daily quota is used up (an upload costs ~1600 units of the default 10,000/day). It resets at midnight Pacific time; publish again later or request a quota increase in Google Cloud. / انتهت حصة YouTube API اليومية، أعد المحاولة بعد منتصف الليل بتوقيت المحيط الهادئ.',
      retryable: false,
    },
    dailyLimitExceeded: {
      message:
        'YouTube API daily limit reached. Try again tomorrow. / تم بلوغ الحد اليومي لـ YouTube API.',
      retryable: false,
    },
    uploadLimitExceeded: {
      message:
        'This YouTube channel reached its upload limit for now. Try again in 24 hours. / وصلت القناة لحد الرفع، أعد المحاولة بعد 24 ساعة.',
      retryable: false,
    },
    rateLimitExceeded: { message: 'YouTube rate limit, retrying.', retryable: true },
    userRateLimitExceeded: { message: 'YouTube rate limit, retrying.', retryable: true },
    youtubeSignupRequired: {
      message:
        'This Google account has no YouTube channel. Create a channel, then reconnect. / هذا الحساب لا يملك قناة يوتيوب.',
      retryable: false,
      reauth: true,
    },
    forbidden: {
      message:
        'YouTube refused the request (missing permission). Reconnect the channel and approve all permissions. / أعد ربط القناة ووافق على كل الصلاحيات.',
      retryable: false,
    },
    insufficientPermissions: {
      message:
        'The YouTube connection is missing a permission. Reconnect the channel and approve all permissions. / أعد ربط القناة ووافق على كل الصلاحيات.',
      retryable: false,
      reauth: true,
    },
    invalid_grant: {
      message: 'YouTube access was revoked or expired. Reconnect the channel. / أعد ربط القناة.',
      retryable: false,
      reauth: true,
    },
    authError: {
      message: 'YouTube access expired. Reconnect the channel. / أعد ربط القناة.',
      retryable: false,
      reauth: true,
    },
    invalidTitle: {
      message: 'YouTube rejected the video title. / رفض يوتيوب عنوان الفيديو.',
      retryable: false,
    },
    invalidDescription: {
      message: 'YouTube rejected the video description. / رفض يوتيوب وصف الفيديو.',
      retryable: false,
    },
    invalidTags: { message: 'YouTube rejected the video tags.', retryable: false },
    invalidCategoryId: {
      message: 'Invalid YOUTUBE_CATEGORY_ID for this channel.',
      retryable: false,
    },
  };
  const hit = reason ? known[reason] : undefined;
  if (hit) {
    return new SocialProviderError('youtube [' + reason + ']: ' + hit.message, {
      retryable: hit.retryable,
      reauth: hit.reauth ?? res.status === 401,
      status: res.status,
      providerCode: reason,
      providerMessage: err.message,
    });
  }
  const base = httpError('youtube', res, body);
  return new SocialProviderError(base.message, {
    ...base.opts,
    providerCode: reason ?? base.opts.providerCode,
  });
}

/**
 * YouTube Data API v3 (channel connect, resumable uploads, video stats) + YouTube Analytics API
 * (watch time, subscribers gained, shares). OAuth via Google; reuses GOOGLE_CLIENT_ID/SECRET
 * unless YOUTUBE_CLIENT_ID/SECRET are set.
 */
export class YouTubeAdapter implements SocialProviderAdapter {
  readonly network = 'youtube' as const;
  readonly usesPkce = false;
  constructor(
    private readonly env: Env = process.env,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  private get useOwnClient() {
    return Boolean(this.env.YOUTUBE_CLIENT_ID?.trim());
  }
  get requiredEnv(): readonly string[] {
    return this.useOwnClient
      ? ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET']
      : ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
  }
  private get clientId() {
    return (
      (this.useOwnClient ? this.env.YOUTUBE_CLIENT_ID : this.env.GOOGLE_CLIENT_ID)?.trim() ?? ''
    );
  }
  private get clientSecret() {
    return (
      (this.useOwnClient
        ? this.env.YOUTUBE_CLIENT_SECRET
        : this.env.GOOGLE_CLIENT_SECRET
      )?.trim() ?? ''
    );
  }

  isConfigured() {
    return Boolean(this.clientId && this.clientSecret);
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: YOUTUBE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return AUTH_URL + '?' + q.toString();
  }

  private async token(params: Record<string, string>): Promise<TokenSet> {
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }).toString(),
    });
    const b = await readJson(res);
    if (!res.ok || !b.access_token) throw youtubeError(res, b);
    return {
      accessToken: String(b.access_token),
      refreshToken: typeof b.refresh_token === 'string' ? b.refresh_token : null,
      expiresAt: expiresIn(b.expires_in),
      scopes: typeof b.scope === 'string' ? b.scope.split(/\s+/).filter(Boolean) : [],
    };
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const token = await this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const missing = YOUTUBE_SCOPES.filter((s) => token.scopes?.length && !token.scopes.includes(s));
    if (missing.includes('https://www.googleapis.com/auth/youtube.upload')) {
      throw new SocialProviderError(
        'youtube [scope_missing]: the upload permission was not granted. Reconnect and tick every permission on the Google screen. / لم يتم منح صلاحية الرفع، أعد الربط ووافق على كل الصلاحيات.',
        { retryable: false, providerCode: 'scope_missing' },
      );
    }
    const res = await this.fetchFn(
      DATA_API + '/channels?part=snippet,statistics,contentDetails&mine=true&maxResults=50',
      { headers: { authorization: 'Bearer ' + token.accessToken } },
    );
    const b = await readJson(res);
    if (!res.ok) throw youtubeError(res, b);
    const items = (Array.isArray(b.items) ? b.items : []) as Array<Record<string, unknown>>;
    if (!items.length) {
      throw new SocialProviderError(
        'youtube [no_channel]: this Google account has no YouTube channel. Create one on youtube.com, then connect again (for a Brand Account, pick it on the Google screen). / هذا الحساب لا يملك قناة يوتيوب.',
        { retryable: false, providerCode: 'no_channel' },
      );
    }
    return items.map((ch): ConnectedAccount => {
      const sn = (ch.snippet ?? {}) as Record<string, unknown>;
      const thumbs = (sn.thumbnails ?? {}) as Record<string, { url?: string }>;
      const stats = (ch.statistics ?? {}) as Record<string, unknown>;
      const details = (ch.contentDetails ?? {}) as { relatedPlaylists?: { uploads?: string } };
      const customUrl = typeof sn.customUrl === 'string' ? sn.customUrl : undefined;
      return {
        externalId: String(ch.id),
        name: String(sn.title ?? 'YouTube'),
        avatarUrl: thumbs.high?.url ?? thumbs.medium?.url ?? thumbs.default?.url ?? null,
        token,
        meta: {
          channel_id: String(ch.id),
          channel_title: String(sn.title ?? ''),
          thumbnail_url: thumbs.high?.url ?? thumbs.default?.url ?? null,
          ...(customUrl ? { custom_url: customUrl, username: customUrl.replace(/^@/, '') } : {}),
          ...(details.relatedPlaylists?.uploads
            ? { uploads_playlist_id: details.relatedPlaylists.uploads }
            : {}),
          ...(num(stats.subscriberCount) !== undefined
            ? { subscribers_at_connect: num(stats.subscriberCount) }
            : {}),
          scopes: token.scopes ?? [],
        },
      };
    });
  }

  async refresh(page: PublishablePage): Promise<TokenSet | null> {
    if (!page.refreshToken) return null;
    const next = await this.token({
      grant_type: 'refresh_token',
      refresh_token: page.refreshToken,
    });
    // Google does not rotate refresh tokens on refresh: keep the stored one.
    return { ...next, refreshToken: next.refreshToken || page.refreshToken };
  }

  /** Authorized call; on 401 refreshes once in-memory (the token tick persists refreshes). */
  private async call(
    page: PublishablePage,
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const doFetch = () =>
      this.fetchFn(url, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: 'Bearer ' + page.accessToken,
        },
      });
    let res = await doFetch();
    if (res.status === 401 && page.refreshToken && !init.body) {
      const next = await this.refresh(page);
      if (next) {
        page.accessToken = next.accessToken;
        res = await doFetch();
      }
    }
    return res;
  }

  private privacyStatus() {
    const p = (this.env.YOUTUBE_PRIVACY_STATUS || 'public').trim().toLowerCase();
    return PRIVACY.has(p) ? p : 'public';
  }

  async publish(page: PublishablePage, post: PublishInput): Promise<PublishResult> {
    const scopes = Array.isArray(page.meta.scopes) ? (page.meta.scopes as string[]) : [];
    if (scopes.length && !scopes.includes('https://www.googleapis.com/auth/youtube.upload')) {
      throw new SocialProviderError(
        'youtube [scope_missing]: the upload permission is missing. Reconnect the channel. / صلاحية الرفع غير موجودة، أعد ربط القناة.',
        { retryable: false, reauth: true, providerCode: 'scope_missing' },
      );
    }
    const media: MediaItem[] = (
      post.media?.length
        ? post.media
        : publishMediaUrls(post).map((url) => ({ url, mime: inferMime(url) }))
    ).map((m) => ({ ...(m as MediaItem), mime: normMime(m.mime || inferMime(m.url)) }));
    const resolved = media.map((m) =>
      m.mime === 'application/octet-stream' ? { ...m, mime: inferMime(m.url) } : m,
    );
    const videos = resolved.filter((m) => m.mime.startsWith('video/'));
    if (!videos.length) {
      throw new SocialProviderError(
        'youtube [video_required]: YouTube needs a video file (MP4/MOV/WebM). Attach a video to this post. / يوتيوب يتطلب ملف فيديو، أرفق فيديو بالمنشور.',
        { retryable: false, providerCode: 'video_required' },
      );
    }
    if (videos.length > 1) {
      throw new SocialProviderError(
        'youtube [video_count_exceeded]: one video per YouTube post. / فيديو واحد فقط لكل منشور يوتيوب.',
        { retryable: false, providerCode: 'video_count_exceeded' },
      );
    }
    const video = videos[0]!;
    if (!VIDEO_MIMES.has(video.mime)) {
      throw new SocialProviderError(
        'youtube [file_format_check_failed]: unsupported video type ' +
          video.mime +
          '. Use MP4, MOV or WebM.',
        { retryable: false, providerCode: 'file_format_check_failed' },
      );
    }
    const thumb = resolved.find((m) => THUMB_MIMES.has(m.mime));

    const short = isYouTubeShort(post.contentType, video);
    const titleSource = (this.env.YOUTUBE_TITLE_SOURCE || 'caption').toLowerCase();
    let title =
      titleSource === 'title' && post.title?.trim()
        ? youtubeTitle(post.title)
        : youtubeTitle(post.text, post.title || 'Video');
    let description = post.text.replace(/[<>]/g, '');
    if (short && !/#shorts\b/i.test(title + ' ' + description)) {
      if (Array.from(title).length <= 92) title = title + ' #Shorts';
      else description = (description + '\n\n#Shorts').trim();
    }
    description = Array.from(description).slice(0, 4900).join('');
    const privacyStatus = this.privacyStatus();
    const metadata = {
      snippet: {
        title,
        description,
        tags: youtubeTags(post.text),
        categoryId: (this.env.YOUTUBE_CATEGORY_ID || '22').trim(),
      },
      status: {
        privacyStatus,
        selfDeclaredMadeForKids: false,
        embeddable: true,
      },
    };

    // Source bytes (public / proxied media URL).
    const src = await this.fetchFn(video.url);
    if (!src.ok) {
      throw new SocialProviderError(
        'youtube [video_pull_failed]: could not download the video file (HTTP ' + src.status + ').',
        { retryable: src.status >= 500 || src.status === 429, providerCode: 'video_pull_failed' },
      );
    }
    const lenHeader = Number(src.headers.get('content-length') || 0);
    const length =
      lenHeader > 0 ? lenHeader : video.sizeBytes && video.sizeBytes > 0 ? video.sizeBytes : 0;
    const stream = lenHeader > 0 && src.body ? src.body : null;
    const bytes = stream ? null : new Uint8Array(await src.arrayBuffer());
    const uploadLength = stream ? length : bytes!.byteLength;
    if (!uploadLength) {
      throw new SocialProviderError('youtube [video_empty]: the video file is empty.', {
        retryable: false,
        providerCode: 'video_empty',
      });
    }

    // 1) Start a resumable upload session.
    const init = await this.call(
      page,
      UPLOAD_API + '/videos?uploadType=resumable&part=snippet,status&notifySubscribers=true',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-type': video.mime,
          'x-upload-content-length': String(uploadLength),
        },
        body: JSON.stringify(metadata),
      },
    );
    if (!init.ok) throw youtubeError(init, await readJson(init));
    const location = init.headers.get('location');
    if (!location) {
      throw new SocialProviderError('youtube [upload_session_missing]: no upload URL returned.', {
        retryable: true,
        providerCode: 'upload_session_missing',
      });
    }
    // 2) Upload the bytes (single request; a failure retries the whole publish).
    const putInit: RequestInit & { duplex?: 'half' } = {
      method: 'PUT',
      headers: {
        authorization: 'Bearer ' + page.accessToken,
        'content-type': video.mime,
        'content-length': String(uploadLength),
      },
      body: (stream ?? bytes) as NonNullable<RequestInit['body']>,
      ...(stream ? { duplex: 'half' as const } : {}),
    };
    const up = await this.fetchFn(location, putInit);
    const upBody = await readJson(up);
    if (!up.ok) throw youtubeError(up, upBody);
    const videoId = typeof upBody.id === 'string' ? upBody.id : '';
    if (!videoId) {
      throw new SocialProviderError('youtube [video_id_missing]: upload returned no video id.', {
        retryable: true,
        providerCode: 'video_id_missing',
      });
    }
    const status = (upBody.status ?? {}) as { privacyStatus?: string; uploadStatus?: string };
    const warnings: string[] = [];
    // Unverified Google Cloud projects: every API upload is locked to private until the
    // project passes the YouTube API audit.
    if (privacyStatus !== 'private' && status.privacyStatus === 'private') {
      warnings.push('private_lock');
    }
    // 3) Optional custom thumbnail (requires a verified channel; never fails the publish).
    if (thumb) {
      try {
        const t = await this.fetchFn(thumb.url);
        if (t.ok) {
          const img = new Uint8Array(await t.arrayBuffer());
          if (img.byteLength <= MAX_THUMB_BYTES) {
            const tr = await this.fetchFn(
              UPLOAD_API + '/thumbnails/set?videoId=' + encodeURIComponent(videoId),
              {
                method: 'POST',
                headers: {
                  authorization: 'Bearer ' + page.accessToken,
                  'content-type': thumb.mime,
                },
                body: img as NonNullable<RequestInit['body']>,
              },
            );
            if (!tr.ok) warnings.push('thumbnail_rejected');
          } else warnings.push('thumbnail_too_large');
        }
      } catch {
        warnings.push('thumbnail_failed');
      }
    }
    page.meta = {
      ...page.meta,
      youtube_last_video_id: videoId,
      youtube_last_publish_warnings: warnings,
      youtube_private_lock: warnings.includes('private_lock'),
    };
    return {
      externalId: videoId,
      url: short
        ? 'https://www.youtube.com/shorts/' + videoId
        : 'https://www.youtube.com/watch?v=' + videoId,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Lifetime YouTube Analytics for one video (best-effort; data lags ~24-48h). */
  private async videoAnalytics(page: PublishablePage, videoId: string) {
    const today = new Date().toISOString().slice(0, 10);
    const query = (metrics: string) =>
      ANALYTICS_API +
      '?' +
      new URLSearchParams({
        ids: 'channel==MINE',
        startDate: '2005-02-14',
        endDate: today,
        metrics,
        filters: 'video==' + videoId,
      }).toString();
    const read = async (metrics: string) => {
      const res = await this.call(page, query(metrics));
      if (!res.ok) return null;
      const b = await readJson(res);
      const headers = (Array.isArray(b.columnHeaders) ? b.columnHeaders : []) as Array<{
        name?: string;
      }>;
      const row = (Array.isArray(b.rows) ? b.rows[0] : null) as unknown[] | null;
      if (!row) return {} as Record<string, number>;
      const out: Record<string, number> = {};
      headers.forEach((h, i) => {
        const v = num(row[i]);
        if (h.name && v !== undefined) out[h.name] = v;
      });
      return out;
    };
    const core = await read(
      'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,shares',
    );
    // Thumbnail impressions / CTR are not offered to every channel through the API.
    const reach = await read('videoThumbnailImpressions,videoThumbnailImpressionsClickRate').catch(
      () => null,
    );
    return core || reach ? { ...(core ?? {}), ...(reach ?? {}) } : null;
  }

  async fetchInsights(page: PublishablePage, externalPostId: string): Promise<PostInsights | null> {
    const id = externalPostId.trim();
    if (!id) return null;
    const res = await this.call(
      page,
      DATA_API + '/videos?part=statistics&id=' + encodeURIComponent(id),
    );
    const body = await readJson(res);
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429)
        throw youtubeError(res, body);
      return null;
    }
    const row = (Array.isArray(body.items) ? body.items[0] : null) as {
      statistics?: Record<string, unknown>;
    } | null;
    if (!row) return null;
    const s = row.statistics ?? {};
    const a = await this.videoAnalytics(page, id).catch(() => null);
    return mapYouTubeInsights(s, a);
  }

  async fetchAccountInsights(page: PublishablePage): Promise<AccountInsights | null> {
    const res = await this.call(
      page,
      DATA_API + '/channels?part=statistics&id=' + encodeURIComponent(page.externalId),
    );
    const body = await readJson(res);
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429)
        throw youtubeError(res, body);
      return null;
    }
    const ch = (Array.isArray(body.items) ? body.items[0] : null) as {
      statistics?: Record<string, unknown>;
    } | null;
    if (!ch) return null;
    const s = ch.statistics ?? {};
    // Daily channel views from YouTube Analytics (yesterday; best-effort).
    let dailyViews: number | undefined;
    try {
      const day = new Date(Date.now() - 24 * 3600_000).toISOString().slice(0, 10);
      const q = new URLSearchParams({
        ids: 'channel==MINE',
        startDate: day,
        endDate: day,
        metrics: 'views',
      });
      const ar = await this.call(page, ANALYTICS_API + '?' + q.toString());
      if (ar.ok) {
        const ab = await readJson(ar);
        const row = (Array.isArray(ab.rows) ? ab.rows[0] : null) as unknown[] | null;
        dailyViews = row ? num(row[0]) : undefined;
      }
    } catch {
      /* analytics optional */
    }
    return {
      followers: s.hiddenSubscriberCount === true ? undefined : num(s.subscriberCount),
      ...(dailyViews !== undefined ? { impressions: dailyViews } : {}),
      totalViews: num(s.viewCount),
      videoCount: num(s.videoCount),
      fetchedAt: new Date().toISOString(),
    };
  }

  async listRecentPosts(
    page: PublishablePage,
    opts?: { limit?: number; since?: Date },
  ): Promise<RecentNetworkPost[]> {
    const limit = Math.min(50, Math.max(1, opts?.limit ?? 25));
    let uploads =
      typeof page.meta.uploads_playlist_id === 'string' ? page.meta.uploads_playlist_id : '';
    if (!uploads) {
      // Every channel's uploads playlist is the channel id with UC → UU.
      uploads = page.externalId.startsWith('UC') ? 'UU' + page.externalId.slice(2) : '';
    }
    if (!uploads) return [];
    const pl = await this.call(
      page,
      DATA_API +
        '/playlistItems?part=contentDetails&maxResults=' +
        limit +
        '&playlistId=' +
        encodeURIComponent(uploads),
    );
    if (!pl.ok) return [];
    const pb = await readJson(pl);
    const ids = (
      (Array.isArray(pb.items) ? pb.items : []) as Array<{
        contentDetails?: { videoId?: string; videoPublishedAt?: string };
      }>
    )
      .map((i) => i.contentDetails)
      .filter((d): d is { videoId: string; videoPublishedAt?: string } => Boolean(d?.videoId));
    if (!ids.length) return [];
    const vr = await this.call(
      page,
      DATA_API + '/videos?part=statistics,snippet&id=' + ids.map((d) => d.videoId).join(','),
    );
    if (!vr.ok) return [];
    const vb = await readJson(vr);
    const out: RecentNetworkPost[] = [];
    for (const v of (Array.isArray(vb.items) ? vb.items : []) as Array<Record<string, unknown>>) {
      const id = String(v.id ?? '');
      const sn = (v.snippet ?? {}) as { publishedAt?: string };
      const published = sn.publishedAt ? new Date(sn.publishedAt) : null;
      if (!id || !published || Number.isNaN(published.getTime())) continue;
      if (opts?.since && published < opts.since) continue;
      out.push({
        externalPostId: id,
        publishedAt: published,
        url: 'https://www.youtube.com/watch?v=' + id,
        insights: mapYouTubeInsights((v.statistics ?? {}) as Record<string, unknown>, null),
      });
    }
    return out;
  }
}

/** Data API statistics + optional Analytics row → PostInsights. */
export function mapYouTubeInsights(
  stats: Record<string, unknown>,
  analytics: Record<string, number> | null,
): PostInsights {
  const views = num(stats.viewCount) ?? analytics?.views ?? 0;
  const impressions = analytics?.videoThumbnailImpressions;
  const ctr = analytics?.videoThumbnailImpressionsClickRate;
  return {
    views,
    likes: num(stats.likeCount) ?? 0,
    comments: num(stats.commentCount) ?? 0,
    // Favorites are deprecated by YouTube (always 0) but reported when present.
    favorites: num(stats.favoriteCount),
    shares: analytics?.shares,
    // Thumbnail impressions when the Analytics API reports them, else views (like TikTok).
    impressions: impressions ?? views,
    ...(analytics?.estimatedMinutesWatched !== undefined
      ? { watchTimeMinutes: analytics.estimatedMinutesWatched }
      : {}),
    ...(analytics?.averageViewDuration !== undefined
      ? { avgViewDurationSec: analytics.averageViewDuration }
      : {}),
    ...(analytics?.averageViewPercentage !== undefined
      ? { avgViewPercentage: analytics.averageViewPercentage }
      : {}),
    ...(analytics?.subscribersGained !== undefined
      ? { subscribersGained: analytics.subscribersGained }
      : {}),
    ...(ctr !== undefined ? { impressionsCtr: ctr } : {}),
    fetchedAt: new Date().toISOString(),
  };
}
