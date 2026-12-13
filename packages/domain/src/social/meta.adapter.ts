import { publishMediaUrls } from '../time/publish-media';
import { isAccountLevelInsightsError } from '../analytics/insights-schedule';
import {
  httpError,
  type AccountInsights,
  type InsightsFetchOptions,
  readJson,
  SocialProviderError,
  type ConnectedAccount,
  type FetchLike,
  type PostInsights,
  type RecentNetworkPost,
  type PublishablePage,
  type PublishInput,
  type PublishResult,
  type SocialProviderAdapter,
  type TokenSet,
} from './adapter';

const GRAPH = 'https://graph.facebook.com';

type Env = { META_APP_ID?: string; META_APP_SECRET?: string; META_GRAPH_VERSION?: string };

/**
 * Meta Graph API: Facebook Pages (pages_manage_posts) and Instagram professional accounts
 * linked to those pages (instagram_content_publish). Docs:
 * https://developers.facebook.com/docs/pages-api/posts ,
 * https://developers.facebook.com/docs/instagram-platform/content-publishing
 */
export class MetaAdapter implements SocialProviderAdapter {
  readonly requiredEnv = ['META_APP_ID', 'META_APP_SECRET'] as const;
  readonly usesPkce = false;
  constructor(
    readonly network: 'facebook' | 'instagram',
    private readonly env: Env = process.env,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  private get v() {
    return this.env.META_GRAPH_VERSION || 'v21.0';
  }

  isConfigured() {
    return Boolean(this.env.META_APP_ID && this.env.META_APP_SECRET);
  }

  private scopes() {
    return this.network === 'facebook'
      ? [
          'pages_show_list',
          'pages_read_engagement',
          'pages_manage_posts',
          'pages_messaging',
          'pages_manage_metadata',
        ]
      : [
          'pages_show_list',
          'pages_read_engagement',
          'business_management',
          'instagram_basic',
          'instagram_content_publish',
          'instagram_manage_comments',
          'instagram_manage_messages',
          'instagram_manage_insights',
        ];
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      client_id: this.env.META_APP_ID!,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: this.scopes().join(','),
    });
    return `https://www.facebook.com/${this.v}/dialog/oauth?${q}`;
  }

  private async get(path: string, params: Record<string, string>) {
    const res = await this.fetchFn(`${GRAPH}/${this.v}/${path}?${new URLSearchParams(params)}`);
    const body = await readJson(res);
    if (!res.ok) throw httpError(this.network, res, body);
    return body;
  }

  private async post(path: string, params: Record<string, string>) {
    const res = await this.fetchFn(`${GRAPH}/${this.v}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    const body = await readJson(res);
    if (!res.ok) throw httpError(this.network, res, body);
    return body;
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const short = await this.get('oauth/access_token', {
      client_id: this.env.META_APP_ID!,
      client_secret: this.env.META_APP_SECRET!,
      redirect_uri: redirectUri,
      code,
    });
    // Long-lived user token → page tokens derived from it do not expire.
    const long = await this.get('oauth/access_token', {
      grant_type: 'fb_exchange_token',
      client_id: this.env.META_APP_ID!,
      client_secret: this.env.META_APP_SECRET!,
      fb_exchange_token: String(short.access_token),
    });
    const pages = await this.get('me/accounts', {
      access_token: String(long.access_token),
      fields:
        'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
      limit: '100',
    });
    const rows = (pages.data as Array<Record<string, unknown>> | undefined) ?? [];
    const out: ConnectedAccount[] = [];
    for (const p of rows) {
      const pageToken: TokenSet = {
        accessToken: String(p.access_token),
        expiresAt: null,
        scopes: this.scopes(),
      };
      if (this.network === 'facebook') {
        out.push({
          externalId: String(p.id),
          name: String(p.name),
          avatarUrl: ((p.picture as { data?: { url?: string } })?.data?.url as string) ?? null,
          token: pageToken,
          meta: { page_id: String(p.id) },
        });
      } else {
        const ig = p.instagram_business_account as Record<string, unknown> | undefined;
        if (!ig?.id) continue;
        out.push({
          externalId: String(ig.id),
          name: String(ig.username ?? ig.name ?? p.name),
          avatarUrl: (ig.profile_picture_url as string) ?? null,
          token: pageToken,
          meta: { page_id: String(p.id), username: ig.username ?? null },
        });
      }
    }
    return out;
  }

  /** Page tokens are long-lived; validate it still works (revoked → reauth). */
  async refresh(page: PublishablePage): Promise<TokenSet | null> {
    await this.get(page.externalId, { fields: 'id', access_token: page.accessToken });
    return null;
  }

  async publish(page: PublishablePage, post: PublishInput): Promise<PublishResult> {
    const media = publishMediaUrls(post);
    if (this.network === 'facebook') {
      const primary = media[0];
      if (!primary) {
        const r = await this.post(`${page.externalId}/feed`, {
          message: post.text,
          access_token: page.accessToken,
        });
        const id = String(r.post_id ?? r.id);
        return { externalId: id, url: `https://www.facebook.com/${id}` };
      }
      const metaList = post.media ?? [];
      const primaryMime = metaList.find((m) => m.url === primary)?.mime ?? '';
      const type = String(post.contentType || '').toUpperCase();
      const isStory = type === 'STORY';
      if (isStory) {
        if (media.length > 1) {
          throw new SocialProviderError(
            'facebook: Page stories support a single image or video asset.',
            { retryable: false },
          );
        }
        return await this.publishFacebookStory(page, primary, primaryMime, post.text);
      }
      return await this.publishFacebookFeedMedia(page, primary, primaryMime, type, post.text);
    }
    if (!media.length) {
      throw new SocialProviderError('instagram: an image is required to publish', {
        retryable: false,
      });
    }
    let creationId: string;
    if (media.length === 1) {
      const type = String(post.contentType || '').toUpperCase();
      const isReel = type === 'REEL' || type === 'VIDEO';
      const isStory = type === 'STORY';
      const container = await this.post(`${page.externalId}/media`, {
        ...(isReel || isStory
          ? {
              media_type: isStory ? 'STORIES' : 'REELS',
              video_url: media[0]!,
            }
          : { image_url: media[0]! }),
        caption: post.text,
        access_token: page.accessToken,
      });
      creationId = String(container.id);
    } else {
      const childIds: string[] = [];
      for (const url of media) {
        const child = await this.post(`${page.externalId}/media`, {
          image_url: url,
          is_carousel_item: 'true',
          access_token: page.accessToken,
        });
        childIds.push(String(child.id));
      }
      const carousel = await this.post(`${page.externalId}/media`, {
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        caption: post.text,
        access_token: page.accessToken,
      });
      creationId = String(carousel.id);
    }
    const published = await this.post(`${page.externalId}/media_publish`, {
      creation_id: creationId,
      access_token: page.accessToken,
    });
    const id = String(published.id);
    if (!id) {
      throw new SocialProviderError('instagram: publish returned no media id', { retryable: true });
    }
    let url: string | null = null;
    try {
      const info = await this.get(id, { fields: 'permalink', access_token: page.accessToken });
      url = (info.permalink as string) ?? null;
    } catch {
      url = null;
    }
    return { externalId: id, url };
  }

  /** Facebook Page feed: photo vs video uses different Graph edges; `/photos` rejects video URLs (error 100). */
  private looksLikeVideo(mime: string, url: string): boolean {
    const m = mime.toLowerCase();
    if (m.startsWith('video/')) return true;
    if (/\.(mp4|mov|m4v|webm)(\?|$)/i.test(url)) return true;
    return false;
  }

  private async publishFacebookFeedMedia(
    page: PublishablePage,
    primaryUrl: string,
    primaryMime: string,
    contentType: string,
    caption: string,
  ): Promise<PublishResult> {
    const videoish =
      this.looksLikeVideo(primaryMime, primaryUrl) ||
      contentType === 'REEL' ||
      contentType === 'VIDEO';
    const r = videoish
      ? await this.post(`${page.externalId}/videos`, {
          file_url: primaryUrl,
          description: caption,
          access_token: page.accessToken,
        })
      : await this.post(`${page.externalId}/photos`, {
          url: primaryUrl,
          caption,
          access_token: page.accessToken,
        });
    const id = String(r.post_id ?? r.id);
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  }

  /**
   * Facebook Page Story (not feed). Photo: unpublished upload → photo_stories. Video: video_stories start → rupload → finish.
   * @see https://developers.facebook.com/documentation/video-api/page-stories-api
   */
  private async publishFacebookStory(
    page: PublishablePage,
    mediaUrl: string,
    mime: string,
    _caption: string,
  ): Promise<PublishResult> {
    const video = this.looksLikeVideo(mime, mediaUrl);
    if (!video) {
      const uploaded = await this.post(`${page.externalId}/photos`, {
        url: mediaUrl,
        published: 'false',
        access_token: page.accessToken,
      });
      const photoId = String(uploaded.id ?? '');
      if (!photoId) {
        throw new SocialProviderError('facebook: photo upload for story returned no id', {
          retryable: true,
        });
      }
      const story = await this.post(`${page.externalId}/photo_stories`, {
        photo_id: photoId,
        access_token: page.accessToken,
      });
      const postId = String(story.post_id ?? story.id);
      if (!postId) {
        throw new SocialProviderError('facebook: photo_stories returned no post id', {
          retryable: true,
        });
      }
      return { externalId: postId, url: `https://www.facebook.com/${postId}` };
    }

    const start = await this.post(`${page.externalId}/video_stories`, {
      upload_phase: 'start',
      access_token: page.accessToken,
    });
    const videoId = String(start.video_id ?? '');
    const uploadUrl = String(start.upload_url ?? '');
    if (!videoId || !uploadUrl) {
      throw new SocialProviderError(
        'facebook: video_stories start missing video_id or upload_url',
        {
          retryable: true,
        },
      );
    }
    const up = await this.fetchFn(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${page.accessToken}`,
        file_url: mediaUrl,
      },
    });
    const upBody = await readJson(up);
    if (!up.ok) throw httpError(this.network, up, upBody);

    const finish = await this.post(`${page.externalId}/video_stories`, {
      upload_phase: 'finish',
      video_id: videoId,
      access_token: page.accessToken,
    });
    const postId = String(finish.post_id ?? finish.id);
    if (!postId) {
      throw new SocialProviderError('facebook: video_stories finish returned no post id', {
        retryable: true,
      });
    }
    return { externalId: postId, url: `https://www.facebook.com/${postId}` };
  }

  async fetchInsights(
    page: PublishablePage,
    externalPostId: string,
    opts?: InsightsFetchOptions,
  ): Promise<PostInsights | null> {
    const id = externalPostId.trim();
    if (!id) return null;
    const fetchedAt = new Date().toISOString();
    // Unknown metric names differ by media type and Graph version, so per-metric errors fall
    // through to the next set; account-level errors (token, rate limit, permission) propagate.
    const tolerant = async <T>(run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (error) {
        if (isAccountLevelInsightsError(error)) throw error;
        return null;
      }
    };
    const tryInsights = async (metric: string) =>
      tolerant(() => this.get(`${id}/insights`, { metric, access_token: page.accessToken }));

    if (this.network === 'facebook') {
      let body: Record<string, unknown> | null = null;
      for (const metric of [
        // Graph 2025+: post_impressions* are being replaced by media views / viewers.
        'post_media_view,post_total_media_view_unique,post_impressions_unique',
        'post_impressions,post_impressions_unique,post_engaged_users',
        'post_impressions,post_impressions_unique',
        'post_impressions',
      ]) {
        body = await tryInsights(metric);
        if (body) break;
      }
      const post = (await tolerant(() =>
        this.get(id, {
          fields: 'shares,likes.summary(true),comments.summary(true)',
          access_token: page.accessToken,
        }),
      )) as {
        shares?: { count?: number };
        likes?: { summary?: { total_count?: number } };
        comments?: { summary?: { total_count?: number } };
      } | null;
      if (!body && !post) return null;
      const map = body ? insightValues(body) : {};
      const likes =
        typeof post?.likes?.summary?.total_count === 'number'
          ? post.likes.summary.total_count
          : map.post_engaged_users;
      const comments =
        typeof post?.comments?.summary?.total_count === 'number'
          ? post.comments.summary.total_count
          : undefined;
      const shares = typeof post?.shares?.count === 'number' ? post.shares.count : undefined;
      return {
        impressions: map.post_impressions ?? map.post_media_view,
        reach: map.post_impressions_unique ?? map.post_total_media_view_unique,
        views: map.post_impressions ?? map.post_media_view,
        likes,
        comments,
        shares,
        fetchedAt,
      };
    }

    const isStory = String(opts?.contentType ?? '').toUpperCase() === 'STORY';
    const metricSets = isStory
      ? // Stories have no likes / comments / saved; replies are story-only.
        [
          'views,reach,replies,shares,total_interactions',
          'reach,replies,shares',
          'impressions,reach,replies',
          'reach',
        ]
      : [
          // Current names first: impressions / plays are deprecated for newer media.
          'views,reach,likes,comments,saved,shares,total_interactions',
          'views,reach,likes,comments,saved,shares',
          'reach,likes,comments,saved,shares',
          'impressions,reach,likes,comments,saved,shares,plays,views',
          'impressions,reach,saved,shares,plays,views',
          'plays,reach,saved,shares',
          'impressions,reach',
        ];
    let body: Record<string, unknown> | null = null;
    for (const metric of metricSets) {
      body = await tryInsights(metric);
      if (body) break;
    }
    const media = isStory
      ? null
      : ((await tolerant(() =>
          this.get(id, {
            fields: 'like_count,comments_count',
            access_token: page.accessToken,
          }),
        )) as { like_count?: number; comments_count?: number } | null);
    if (!body && !media) return null;
    const map = body ? insightValues(body) : {};
    return {
      impressions: map.impressions ?? map.views,
      reach: map.reach,
      likes: map.likes ?? (typeof media?.like_count === 'number' ? media.like_count : undefined),
      comments:
        map.comments ??
        map.replies ??
        (typeof media?.comments_count === 'number' ? media.comments_count : undefined),
      shares: map.shares ?? map.saved,
      views: map.views ?? map.plays ?? map.impressions,
      saves: map.saved,
      fetchedAt,
    };
  }

  /**
   * Daily account snapshot. Facebook Page: followers_count (fan_count fallback), page views and
   * unique reach (needs read_insights / pages_read_engagement). Instagram professional account:
   * followers_count, reach and profile_views (needs instagram_manage_insights). Unknown metric
   * names are skipped; token / rate-limit / permission errors propagate.
   */
  async fetchAccountInsights(page: PublishablePage): Promise<AccountInsights | null> {
    const id = page.externalId.trim();
    if (!id) return null;
    const tolerant = async <T>(run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (error) {
        if (isAccountLevelInsightsError(error)) throw error;
        return null;
      }
    };
    const firstMetric = async (
      candidates: string[],
      extra: Record<string, string> = {},
    ): Promise<number | undefined> => {
      for (const metric of candidates) {
        const body = await tolerant(() =>
          this.get(id + '/insights', {
            metric,
            period: 'day',
            ...extra,
            access_token: page.accessToken,
          }),
        );
        const v = body ? accountMetricValue(body, metric) : undefined;
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const out: AccountInsights = { fetchedAt: new Date().toISOString() };
    if (this.network === 'facebook') {
      const info = (await tolerant(() =>
        this.get(id, { fields: 'followers_count,fan_count', access_token: page.accessToken }),
      )) as { followers_count?: number; fan_count?: number } | null;
      const followers =
        typeof info?.followers_count === 'number' ? info.followers_count : info?.fan_count;
      if (typeof followers === 'number' && Number.isFinite(followers)) out.followers = followers;
      out.reach = await firstMetric(['page_total_media_view_unique', 'page_impressions_unique']);
      out.impressions = await firstMetric(['page_media_view', 'page_impressions']);
      out.profileViews = await firstMetric(['page_views_total']);
    } else {
      const info = (await tolerant(() =>
        this.get(id, { fields: 'followers_count', access_token: page.accessToken }),
      )) as { followers_count?: number } | null;
      if (typeof info?.followers_count === 'number') out.followers = info.followers_count;
      out.reach = await firstMetric(['reach']);
      out.profileViews = await firstMetric(['profile_views'], { metric_type: 'total_value' });
      out.impressions = await firstMetric(['views'], { metric_type: 'total_value' });
    }
    const has = [out.followers, out.reach, out.impressions, out.profileViews].some(
      (v) => typeof v === 'number',
    );
    return has ? out : null;
  }

  async listRecentPosts(
    page: PublishablePage,
    opts?: { limit?: number; since?: Date },
  ): Promise<RecentNetworkPost[]> {
    const limit = Math.min(25, Math.max(1, opts?.limit ?? 20));
    const since = opts?.since ? String(Math.floor(opts.since.getTime() / 1000)) : undefined;
    const rows: RecentNetworkPost[] = [];
    if (this.network === 'facebook') {
      const qs: Record<string, string> = {
        fields: 'id,created_time,permalink_url',
        limit: String(limit),
        access_token: page.accessToken,
      };
      if (since) qs.since = since;
      const body = (await this.get(`${page.externalId}/published_posts`, qs).catch(() => null)) as {
        data?: Array<{ id?: string; created_time?: string; permalink_url?: string }>;
      } | null;
      for (const row of body?.data ?? []) {
        if (!row.id || !row.created_time) continue;
        const publishedAt = new Date(row.created_time);
        if (Number.isNaN(publishedAt.getTime())) continue;
        rows.push({
          externalPostId: row.id,
          publishedAt,
          url: row.permalink_url ?? null,
        });
      }
      return rows;
    }
    const body = (await this.get(`${page.externalId}/media`, {
      fields: 'id,timestamp,permalink,like_count,comments_count',
      limit: String(limit),
      access_token: page.accessToken,
    }).catch(() => null)) as {
      data?: Array<{
        id?: string;
        timestamp?: string;
        permalink?: string;
        like_count?: number;
        comments_count?: number;
      }>;
    } | null;
    for (const row of body?.data ?? []) {
      if (!row.id || !row.timestamp) continue;
      const publishedAt = new Date(row.timestamp);
      if (Number.isNaN(publishedAt.getTime())) continue;
      rows.push({
        externalPostId: row.id,
        publishedAt,
        url: row.permalink ?? null,
        insights: {
          likes: typeof row.like_count === 'number' ? row.like_count : undefined,
          comments: typeof row.comments_count === 'number' ? row.comments_count : undefined,
          fetchedAt: new Date().toISOString(),
        },
      });
    }
    return rows;
  }
}

/** One metric from an insights body: `values[last].value` (period) or `total_value.value`. */
export function accountMetricValue(
  body: Record<string, unknown>,
  name: string,
): number | undefined {
  const rows = Array.isArray(body.data) ? body.data : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as {
      name?: string;
      values?: Array<{ value?: unknown }>;
      total_value?: { value?: unknown };
    };
    if (r.name !== name) continue;
    const raw = r.total_value?.value ?? r.values?.[r.values.length - 1]?.value;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (raw != null && Number.isFinite(n)) return n;
  }
  return undefined;
}

function insightValues(body: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  const rows = Array.isArray(body.data) ? body.data : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as { name?: string; values?: Array<{ value?: unknown }> };
    const name = r.name;
    const raw = r.values?.[r.values.length - 1]?.value;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (name && Number.isFinite(n)) out[name] = n;
  }
  return out;
}
