export type CompetitorSnapshot = {
  followersCount: number | null;
  followingCount: number | null;
  postsCount: number | null;
  periodPostsCount: number | null;
  likesCount: number | null;
  commentsCount: number | null;
  sharesCount: number | null;
  viewsCount: number | null;
  engagementRate: number | null;
  reach: number | null;
  impressions: number | null;
  contentTypeBreakdown: Record<string, number>;
};

export async function collectCompetitorAccount(input: {
  platform: string;
  handle?: string | null;
  platformAccountId?: string | null;
}): Promise<CompetitorSnapshot> {
  const platform = input.platform.toUpperCase();
  if (platform === 'YOUTUBE') return collectYoutube(input.platformAccountId || input.handle);
  if (platform === 'X') return collectX(input.platformAccountId || input.handle);
  throw new Error(`collector_not_configured:${platform}`);
}

async function collectYoutube(idOrHandle?: string | null): Promise<CompetitorSnapshot> {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) throw new Error('YOUTUBE_API_KEY_missing');
  if (!idOrHandle) throw new Error('youtube_account_id_required');
  const params = new URLSearchParams({ part: 'statistics,snippet', id: idOrHandle, key });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/channels?${params}`);
  const body = (await res.json().catch(() => ({}))) as {
    items?: Array<{ statistics?: Record<string, string> }>;
    error?: { message?: string };
  };
  if (!res.ok || !body.items?.[0])
    throw new Error(body.error?.message || 'youtube_account_not_found');
  const s = body.items[0].statistics ?? {};
  return {
    followersCount: number(s.subscriberCount),
    followingCount: null,
    postsCount: number(s.videoCount),
    periodPostsCount: null,
    likesCount: null,
    commentsCount: null,
    sharesCount: null,
    viewsCount: number(s.viewCount),
    engagementRate: null,
    reach: null,
    impressions: null,
    contentTypeBreakdown: { video: number(s.videoCount) ?? 0 },
  };
}

async function collectX(idOrHandle?: string | null): Promise<CompetitorSnapshot> {
  const token = process.env.X_BEARER_TOKEN?.trim();
  if (!token) throw new Error('X_BEARER_TOKEN_missing');
  if (!idOrHandle) throw new Error('x_handle_required');
  const value = idOrHandle.replace(/^@/, '');
  const path = /^\d+$/.test(value)
    ? `users/${value}`
    : `users/by/username/${encodeURIComponent(value)}`;
  const res = await fetch(
    `https://api.x.com/2/${path}?user.fields=public_metrics,profile_image_url`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const body = (await res.json().catch(() => ({}))) as {
    data?: { public_metrics?: Record<string, number> };
    errors?: Array<{ detail?: string }>;
  };
  if (!res.ok || !body.data) throw new Error(body.errors?.[0]?.detail || `x_http_${res.status}`);
  const m = body.data.public_metrics ?? {};
  return {
    followersCount: number(m.followers_count),
    followingCount: number(m.following_count),
    postsCount: number(m.tweet_count),
    periodPostsCount: null,
    likesCount: null,
    commentsCount: null,
    sharesCount: null,
    viewsCount: null,
    engagementRate: null,
    reach: null,
    impressions: null,
    contentTypeBreakdown: {},
  };
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
