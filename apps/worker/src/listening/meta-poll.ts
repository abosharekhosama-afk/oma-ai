import { getPrisma, recordListeningSourceRuns, type SourceRun } from '@oma/db';
import {
  decryptToken,
  detectPostFormat,
  isListeningPlatformProductDisabled,
  safeListeningSyncError,
  tokenKeyFromEnv,
} from '@oma/domain';
import { createLogger } from '@oma/observability';
import { matchedTerms, recordListeningHit } from './record-hit';
import { bridgeInboxMessagesToListening } from './inbox-bridge';
import { pollPublicListeningSources, xTweetFormat } from './public-sources-poll';

const log = createLogger('listening-meta-poll');

const GRAPH = 'https://graph.facebook.com';
const v = () => process.env.META_GRAPH_VERSION || 'v21.0';

async function graphGet<T>(
  path: string,
  token: string,
  params: Record<string, string> = {},
): Promise<T> {
  const q = new URLSearchParams({ ...params, access_token: token });
  const res = await fetch(`${GRAPH}/${v()}/${path}?${q}`);
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message || `Graph HTTP ${res.status}`);
  return body;
}

function parseArr(s: string): string[] {
  try {
    const j = JSON.parse(s);
    return Array.isArray(j) ? j.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function platformAllowed(platforms: string[], p: string) {
  if (isListeningPlatformProductDisabled(p)) return false;
  return !platforms.length || platforms.includes(p);
}

export async function runListeningPoll(
  ruleId: string,
): Promise<{ ingested: number; errors: string[] }> {
  const prisma = getPrisma();
  const rule = await prisma.listeningRule.findFirst({ where: { id: ruleId, isLive: true } });
  if (!rule) return { ingested: 0, errors: ['rule_not_found'] };
  await prisma.listeningRule.update({
    where: { id: rule.id },
    data: { syncStatus: 'RUNNING', lastSyncStartedAt: new Date(), lastSyncError: null },
  });

  const keywords = parseArr(rule.keywordsJson);
  const hashtags = parseArr(rule.hashtagsJson);
  const platforms = parseArr(rule.platformsJson);
  const key = tokenKeyFromEnv(process.env);
  let ingested = 0;
  const errors: string[] = [];
  /** Per-source outcome for source health (results fetched, or an error). */
  const runs = new Map<string, { fetched: number; error: string | null }>();
  const mark = (source: string, fetched: number, error?: string | null) => {
    const cur = runs.get(source) ?? { fetched: 0, error: null };
    cur.fetched += fetched;
    if (error && !cur.error) cur.error = error;
    runs.set(source, cur);
  };

  const pages = await prisma.socialPage.findMany({
    where: {
      tenantId: rule.tenantId,
      status: 'CONNECTED',
      network: { in: ['FACEBOOK', 'INSTAGRAM'] },
      ...(rule.brandId ? { brandId: rule.brandId } : {}),
    },
  });

  if (key) {
    for (const page of pages) {
      let accessToken: string;
      try {
        accessToken = decryptToken(page.accessTokenEnc, key);
      } catch {
        errors.push(`decrypt:${page.id}`);
        continue;
      }

      if (page.network === 'FACEBOOK' && platformAllowed(platforms, 'META_FB')) {
        try {
          const tagged = await graphGet<{
            data?: Array<{
              id: string;
              message?: string;
              permalink_url?: string;
              full_picture?: string;
              created_time?: string;
              from?: { name?: string; id?: string };
              likes?: { summary?: { total_count?: number } };
              comments?: { summary?: { total_count?: number } };
            }>;
          }>(`${page.externalId}/tagged`, accessToken, {
            fields:
              'message,from,created_time,permalink_url,full_picture,likes.summary(true),comments.summary(true)',
            limit: '50',
          });
          mark('fb_tagged', tagged.data?.length ?? 0);
          for (const post of tagged.data ?? []) {
            const content = post.message ?? '';
            const terms = matchedTerms(content, keywords, hashtags);
            if (!terms.length && keywords.length + hashtags.length > 0) continue;
            const r = await recordListeningHit({
              tenantId: rule.tenantId,
              ruleId: rule.id,
              platform: 'META_FB',
              externalPostId: post.id,
              authorName: post.from?.name ?? 'Facebook user',
              authorHandle: post.from?.id ?? null,
              content,
              url: post.permalink_url ?? null,
              mediaUrls: post.full_picture ? [post.full_picture] : [],
              matchedKeywords: terms,
              likeCount: post.likes?.summary?.total_count ?? 0,
              commentCount: post.comments?.summary?.total_count ?? 0,
              capturedAt: post.created_time ? new Date(post.created_time) : undefined,
              postedAt: post.created_time ? new Date(post.created_time) : null,
            });
            if (r === 'created' || r === 'updated') ingested += 1;
          }
        } catch (e) {
          mark('fb_tagged', 0, e instanceof Error ? e.message : String(e));
          errors.push(`fb_tagged:${e instanceof Error ? e.message : String(e)}`);
        }
      }

      if (page.network === 'INSTAGRAM' && platformAllowed(platforms, 'META_IG')) {
        const igUserId = page.externalId;
        try {
          const tags = await graphGet<{
            data?: Array<{
              id: string;
              caption?: string;
              permalink?: string;
              media_url?: string;
              thumbnail_url?: string;
              timestamp?: string;
              like_count?: number;
              comments_count?: number;
              username?: string;
              media_type?: string;
            }>;
          }>(`${igUserId}/tags`, accessToken, {
            fields:
              'id,caption,permalink,media_url,thumbnail_url,timestamp,like_count,comments_count,username,media_type',
            limit: '50',
          });
          mark('ig_tags', tags.data?.length ?? 0);
          for (const media of tags.data ?? []) {
            const content = media.caption ?? '';
            const terms = matchedTerms(content, keywords, hashtags);
            if (!terms.length && keywords.length + hashtags.length > 0) continue;
            const r = await recordListeningHit({
              tenantId: rule.tenantId,
              ruleId: rule.id,
              platform: 'META_IG',
              externalPostId: media.id,
              authorName: media.username ?? 'Instagram user',
              authorHandle: media.username ? `@${media.username}` : null,
              content,
              url: media.permalink ?? null,
              mediaUrls: [media.thumbnail_url || media.media_url].filter(Boolean) as string[],
              matchedKeywords: terms,
              likeCount: media.like_count ?? 0,
              commentCount: media.comments_count ?? 0,
              capturedAt: media.timestamp ? new Date(media.timestamp) : undefined,
              postedAt: media.timestamp ? new Date(media.timestamp) : null,
              contentFormat: detectPostFormat({
                platform: 'META_IG',
                mediaType: media.media_type,
                url: media.permalink,
              }),
            });
            if (r === 'created' || r === 'updated') ingested += 1;
          }
        } catch (e) {
          mark('ig_tags', 0, e instanceof Error ? e.message : String(e));
          errors.push(`ig_tags:${e instanceof Error ? e.message : String(e)}`);
        }

        for (const tag of hashtags.slice(0, 5)) {
          const q = tag.replace(/^#/, '');
          if (!q) continue;
          try {
            const search = await graphGet<{ data?: Array<{ id: string }> }>(
              'ig_hashtag_search',
              accessToken,
              {
                user_id: igUserId,
                q,
              },
            );
            const hashtagId = search.data?.[0]?.id;
            if (!hashtagId) continue;
            const recent = await graphGet<{
              data?: Array<{
                id: string;
                caption?: string;
                permalink?: string;
                media_url?: string;
                timestamp?: string;
                like_count?: number;
                comments_count?: number;
                media_type?: string;
              }>;
            }>(`${hashtagId}/recent_media`, accessToken, {
              user_id: igUserId,
              fields:
                'id,caption,permalink,media_url,timestamp,like_count,comments_count,media_type',
            });
            mark('ig_hashtag', recent.data?.length ?? 0);
            for (const media of recent.data ?? []) {
              const content = media.caption ?? '';
              const terms = matchedTerms(content, keywords, [tag]);
              const r = await recordListeningHit({
                tenantId: rule.tenantId,
                ruleId: rule.id,
                platform: 'META_IG',
                externalPostId: media.id,
                authorName: 'Instagram',
                content,
                url: media.permalink ?? null,
                mediaUrls: media.media_url ? [media.media_url] : [],
                matchedKeywords: terms.length ? terms : [tag],
                likeCount: media.like_count ?? 0,
                commentCount: media.comments_count ?? 0,
                capturedAt: media.timestamp ? new Date(media.timestamp) : undefined,
                postedAt: media.timestamp ? new Date(media.timestamp) : null,
                contentFormat: detectPostFormat({
                  platform: 'META_IG',
                  mediaType: media.media_type,
                  url: media.permalink,
                }),
              });
              if (r === 'created' || r === 'updated') ingested += 1;
            }
          } catch (e) {
            mark('ig_hashtag', 0, e instanceof Error ? e.message : String(e));
            errors.push(`ig_hashtag_${q}:${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }

      if (page.network === 'X' && platformAllowed(platforms, 'X')) {
        try {
          const params = new URLSearchParams({
            max_results: '25',
            'tweet.fields': 'created_at,public_metrics,author_id,attachments',
            expansions: 'author_id,attachments.media_keys',
            'user.fields': 'name,username',
            'media.fields': 'type',
          });
          const res = await fetch(
            `https://api.x.com/2/users/${encodeURIComponent(page.externalId)}/mentions?${params}`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
          );
          const body = (await res.json()) as {
            data?: Array<{
              id: string;
              text?: string;
              author_id?: string;
              created_at?: string;
              attachments?: { media_keys?: string[] };
              public_metrics?: {
                like_count?: number;
                reply_count?: number;
                retweet_count?: number;
                impression_count?: number;
              };
            }>;
            includes?: {
              users?: Array<{ id: string; name?: string; username?: string }>;
              media?: Array<{ media_key: string; type?: string }>;
            };
            title?: string;
            detail?: string;
          };
          if (!res.ok) throw new Error(body.detail || body.title || `HTTP ${res.status}`);
          const users = new Map((body.includes?.users ?? []).map((u) => [u.id, u]));
          const media = new Map(
            (body.includes?.media ?? []).map((m) => [m.media_key, m.type ?? '']),
          );
          mark('x_mentions', body.data?.length ?? 0);
          for (const tweet of body.data ?? []) {
            const content = tweet.text ?? '';
            const terms = matchedTerms(content, keywords, hashtags);
            if (!terms.length && keywords.length + hashtags.length > 0) continue;
            const author = tweet.author_id ? users.get(tweet.author_id) : undefined;
            const tweetUrl = author?.username
              ? `https://x.com/${author.username}/status/${tweet.id}`
              : `https://x.com/i/web/status/${tweet.id}`;
            const r = await recordListeningHit({
              tenantId: rule.tenantId,
              ruleId: rule.id,
              platform: 'X',
              externalPostId: tweet.id,
              authorName: author?.name ?? 'X user',
              authorHandle: author?.username ? `@${author.username}` : null,
              content,
              url: tweetUrl,
              matchedKeywords: terms,
              likeCount: tweet.public_metrics?.like_count ?? 0,
              commentCount: tweet.public_metrics?.reply_count ?? 0,
              shareCount: tweet.public_metrics?.retweet_count ?? 0,
              capturedAt: tweet.created_at ? new Date(tweet.created_at) : undefined,
              postedAt: tweet.created_at ? new Date(tweet.created_at) : null,
              contentFormat: xTweetFormat(tweet, media, tweetUrl),
              viewCount: tweet.public_metrics?.impression_count ?? null,
            });
            if (r === 'created' || r === 'updated') ingested += 1;
          }
        } catch (e) {
          mark('x_mentions', 0, e instanceof Error ? e.message : String(e));
          errors.push(`x_mentions:${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  } else {
    errors.push('SOCIAL_TOKEN_ENCRYPTION_KEY missing');
  }

  try {
    ingested += await bridgeInboxMessagesToListening(rule);
  } catch (e) {
    errors.push(`inbox_bridge:${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    const pub = await pollPublicListeningSources(rule);
    ingested += pub.ingested;
    for (const run of pub.runs) mark(run.source, run.fetched, run.error);
    errors.push(
      ...pub.errors.filter((e) => !e.endsWith('_missing') && !e.endsWith('_not_configured')),
    );
  } catch (e) {
    errors.push(`public_sources:${e instanceof Error ? e.message : String(e)}`);
  }

  // Source health: results per source for this poll (best effort, never throws).
  const healthRuns: SourceRun[] = [...runs.entries()].map(([source, r]) => ({
    source,
    fetched: r.fetched,
    error: r.fetched > 0 ? null : r.error,
  }));
  await recordListeningSourceRuns({
    tenantId: rule.tenantId,
    brandId: rule.brandId,
    kind: 'RULE',
    refId: rule.id,
    label: rule.name,
    runs: healthRuns,
  });

  const finishedAt = new Date();
  await prisma.listeningRule.update({
    where: { id: rule.id },
    data: {
      syncStatus: 'SUCCEEDED',
      lastPollAt: finishedAt,
      lastSyncFinishedAt: finishedAt,
      lastSyncIngested: ingested,
      lastSyncError: safeListeningSyncError(errors),
    },
  });

  log.info({ ruleId, ingested, errors: errors.length }, 'listening poll complete');
  return { ingested, errors };
}
