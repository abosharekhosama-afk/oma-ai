import { detectPostFormat, type PostFormat } from '@oma/domain';

/**
 * A competitor's own recent posts, from sources the product already uses: the YouTube Data API
 * (YOUTUBE_API_KEY) and the X API (X_BEARER_TOKEN). Other platforms have no public, keyless post
 * source here, so their content stays "unavailable" in the UI.
 */
export type CollectedPost = {
  platformPostId: string;
  text: string | null;
  format: PostFormat | null;
  publishedAt: Date | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  permalink: string | null;
};

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export const COMPETITOR_POST_LIMIT = 25;
/** Short-form: an upload this short (or shorter) is treated as a Short / Reel. */
export const SHORT_VIDEO_MAX_SECONDS = 60;

const toInt = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
};

/** ISO-8601 duration (PT1H2M3S) → seconds; null when it cannot be read. */
export function isoDurationSeconds(iso: string | null | undefined): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(iso ?? ''));
  if (!m) return null;
  return (
    Number(m[1] ?? 0) * 86400 +
    Number(m[2] ?? 0) * 3600 +
    Number(m[3] ?? 0) * 60 +
    Number(m[4] ?? 0)
  );
}

function clip(text: string | null | undefined, max: number): string | null {
  const one = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!one) return null;
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

type Account = { platform: string; handle?: string | null; platformAccountId?: string | null };

export async function collectCompetitorPosts(
  account: Account,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CollectedPost[]> {
  const platform = account.platform.toUpperCase();
  if (platform === 'YOUTUBE')
    return collectYoutubePosts(account.platformAccountId || account.handle, fetchImpl, env);
  if (platform === 'X')
    return collectXPosts(account.platformAccountId || account.handle, fetchImpl, env);
  throw new Error('collector_not_configured:' + platform);
}

export async function collectYoutubePosts(
  channelId: string | null | undefined,
  fetchImpl: FetchLike,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CollectedPost[]> {
  const key = env.YOUTUBE_API_KEY?.trim();
  if (!key) throw new Error('YOUTUBE_API_KEY_missing');
  if (!channelId) throw new Error('youtube_account_id_required');
  const get = async (path: string, params: Record<string, string>) => {
    const res = await fetchImpl(
      'https://www.googleapis.com/youtube/v3/' +
        path +
        '?' +
        new URLSearchParams({ ...params, key }),
    );
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(body.error?.message || 'youtube_http_' + res.status);
    return body;
  };
  // 1) uploads playlist of the channel (1 quota unit), 2) newest uploads, 3) their stats.
  const ch = (await get('channels', { part: 'contentDetails', id: channelId })) as {
    items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
  };
  const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error('youtube_uploads_not_found');
  const pl = (await get('playlistItems', {
    part: 'contentDetails',
    playlistId: uploads,
    maxResults: String(COMPETITOR_POST_LIMIT),
  })) as { items?: Array<{ contentDetails?: { videoId?: string } }> };
  const ids = (pl.items ?? [])
    .map((i) => i.contentDetails?.videoId)
    .filter((x): x is string => Boolean(x));
  if (!ids.length) return [];
  const vids = (await get('videos', {
    part: 'snippet,statistics,contentDetails',
    id: ids.join(','),
  })) as {
    items?: Array<{
      id?: string;
      snippet?: { title?: string; description?: string; publishedAt?: string };
      statistics?: Record<string, string>;
      contentDetails?: { duration?: string };
    }>;
  };
  return (vids.items ?? [])
    .filter((v) => v.id)
    .map((v) => {
      const seconds = isoDurationSeconds(v.contentDetails?.duration);
      const short = seconds != null && seconds > 0 && seconds <= SHORT_VIDEO_MAX_SECONDS;
      const text = [v.snippet?.title, clip(v.snippet?.description, 280)].filter(Boolean).join('\n');
      return {
        platformPostId: v.id!,
        text: clip(text, 500),
        format: detectPostFormat({
          platform: 'YOUTUBE',
          mediaType: short ? 'REEL' : 'VIDEO',
        }),
        publishedAt: v.snippet?.publishedAt ? new Date(v.snippet.publishedAt) : null,
        likes: toInt(v.statistics?.likeCount),
        comments: toInt(v.statistics?.commentCount),
        shares: null,
        views: toInt(v.statistics?.viewCount),
        permalink:
          (short ? 'https://www.youtube.com/shorts/' : 'https://www.youtube.com/watch?v=') + v.id,
      };
    });
}

export async function collectXPosts(
  idOrHandle: string | null | undefined,
  fetchImpl: FetchLike,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CollectedPost[]> {
  const token = env.X_BEARER_TOKEN?.trim();
  if (!token) throw new Error('X_BEARER_TOKEN_missing');
  if (!idOrHandle) throw new Error('x_handle_required');
  const headers = { Authorization: 'Bearer ' + token };
  const value = idOrHandle.replace(/^@/, '');
  let userId = /^\d+$/.test(value) ? value : null;
  let handle = /^\d+$/.test(value) ? null : value;
  if (!userId) {
    const res = await fetchImpl(
      'https://api.x.com/2/users/by/username/' + encodeURIComponent(value),
      { headers },
    );
    const body = (await res.json().catch(() => ({}))) as {
      data?: { id?: string };
      errors?: Array<{ detail?: string }>;
    };
    if (!res.ok || !body.data?.id)
      throw new Error(body.errors?.[0]?.detail || 'x_http_' + res.status);
    userId = body.data.id;
  }
  const params = new URLSearchParams({
    max_results: String(COMPETITOR_POST_LIMIT),
    exclude: 'retweets,replies',
    'tweet.fields': 'created_at,public_metrics,attachments',
    expansions: 'attachments.media_keys',
    'media.fields': 'type',
  });
  const res = await fetchImpl('https://api.x.com/2/users/' + userId + '/tweets?' + params, {
    headers,
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: Array<{
      id: string;
      text?: string;
      created_at?: string;
      attachments?: { media_keys?: string[] };
      public_metrics?: {
        like_count?: number;
        reply_count?: number;
        retweet_count?: number;
        quote_count?: number;
        impression_count?: number;
      };
    }>;
    includes?: { media?: Array<{ media_key: string; type?: string }> };
    errors?: Array<{ detail?: string }>;
    detail?: string;
    title?: string;
  };
  if (!res.ok)
    throw new Error(
      body.detail || body.title || body.errors?.[0]?.detail || 'x_http_' + res.status,
    );
  const media = new Map((body.includes?.media ?? []).map((m) => [m.media_key, m.type ?? '']));
  handle = handle ?? null;
  return (body.data ?? []).map((t) => {
    const types = (t.attachments?.media_keys ?? [])
      .map((k) => media.get(k))
      .filter((x): x is string => Boolean(x));
    const m = t.public_metrics ?? {};
    return {
      platformPostId: t.id,
      text: clip(t.text, 500),
      format: types.length
        ? detectPostFormat({ platform: 'X', mediaType: types[0], mediaCount: types.length })
        : detectPostFormat({ platform: 'X', noMedia: true }),
      publishedAt: t.created_at ? new Date(t.created_at) : null,
      likes: toInt(m.like_count),
      comments: toInt(m.reply_count),
      shares: (toInt(m.retweet_count) ?? 0) + (toInt(m.quote_count) ?? 0),
      views: toInt(m.impression_count),
      permalink: handle
        ? 'https://x.com/' + handle + '/status/' + t.id
        : 'https://x.com/i/web/status/' + t.id,
    };
  });
}
