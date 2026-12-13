import {
  resolveListeningRuleKind,
  shareOfVoice,
  summarizeCompetitorContent,
  competitorEvidenceSummary,
  type CompetitorContentSummary,
  type EvidenceCompetitors,
  type OwnPost,
  type ShareOfVoice,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

/** Platforms whose competitor posts the existing collectors can fetch (YouTube + X keys). */
export const COMPETITOR_POST_PLATFORMS = ['YOUTUBE', 'X'] as const;

export type CompetitorContentAvailability = {
  available: boolean;
  /** Why content is unavailable (for the UI): no_accounts | platform_unsupported | no_posts. */
  reason: 'no_accounts' | 'platform_unsupported' | 'no_posts' | null;
};

export type BrandCompetitorContent = {
  competitorId: string;
  name: string;
  accounts: Array<{
    id: string;
    platform: string;
    handle: string | null;
    syncStatus: string;
    lastSyncAt: string | null;
    lastSyncError: string | null;
    supported: boolean;
  }>;
  availability: CompetitorContentAvailability;
  summary: CompetitorContentSummary;
};

export type BrandCompetitorInsights = {
  windowDays: number;
  sov: ShareOfVoice | null;
  competitors: BrandCompetitorContent[];
};

/**
 * Share of voice (mentions + engagement, brand vs competitor listening rules) and competitors'
 * own content (posts fetched by the competitor collectors: text, format, posted time, engagement).
 * Never throws; missing data stays null / unavailable.
 */
export async function loadBrandCompetitorInsights(input: {
  tenantId: string;
  brandId: string;
  now?: Date;
  windowDays?: number;
}): Promise<BrandCompetitorInsights> {
  const now = input.now ?? new Date();
  const windowDays = Math.min(90, Math.max(7, input.windowDays ?? 30));
  const since = new Date(now.getTime() - windowDays * 86_400_000);
  const empty: BrandCompetitorInsights = { windowDays, sov: null, competitors: [] };
  try {
    const prisma = getPrisma();
    const [rules, competitors] = await Promise.all([
      prisma.listeningRule.findMany({
        where: { tenantId: input.tenantId, OR: [{ brandId: input.brandId }, { brandId: null }] },
        select: { id: true, name: true, kind: true },
        orderBy: { createdAt: 'asc' },
        take: 100,
      }),
      prisma.competitor.findMany({
        where: { tenantId: input.tenantId, OR: [{ brandId: input.brandId }, { brandId: null }] },
        select: {
          id: true,
          name: true,
          accounts: {
            where: { isActive: true },
            select: {
              id: true,
              platform: true,
              handle: true,
              syncStatus: true,
              lastSyncAt: true,
              lastSyncError: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
      }),
    ]);

    const tracked = rules.filter((r) => resolveListeningRuleKind(r) !== 'TOPIC');
    let sov: ShareOfVoice | null = null;
    if (tracked.length) {
      const hits = await prisma.listeningHit.findMany({
        where: {
          tenantId: input.tenantId,
          ruleId: { in: tracked.map((r) => r.id) },
          isHidden: false,
          isExcluded: false,
          capturedAt: { gte: since, lte: now },
        },
        select: { ruleId: true, likeCount: true, commentCount: true, shareCount: true },
        take: 20_000,
      });
      const byRule = new Map<string, Array<{ likes: number; comments: number; shares: number }>>();
      for (const h of hits) {
        if (!h.ruleId) continue;
        const list = byRule.get(h.ruleId) ?? [];
        list.push({ likes: h.likeCount, comments: h.commentCount, shares: h.shareCount });
        byRule.set(h.ruleId, list);
      }
      sov = shareOfVoice(
        tracked.map((r) => ({
          id: r.id,
          name: r.name,
          isYou: resolveListeningRuleKind(r) === 'BRAND',
          hits: byRule.get(r.id) ?? [],
        })),
      );
    }

    const accountIds = competitors.flatMap((c) => c.accounts.map((a) => a.id));
    const posts = accountIds.length
      ? await prisma.competitorPost.findMany({
          where: {
            competitorAccountId: { in: accountIds },
            OR: [{ publishedAt: null }, { publishedAt: { gte: since } }],
          },
          orderBy: { publishedAt: 'desc' },
          take: 5000,
          select: {
            competitorAccountId: true,
            contentType: true,
            publishedAt: true,
            likes: true,
            comments: true,
            shares: true,
            views: true,
            permalink: true,
            text: true,
          },
        })
      : [];
    const accountMeta = new Map(
      competitors.flatMap((c) =>
        c.accounts.map((a) => [a.id, { competitorId: c.id, platform: a.platform }] as const),
      ),
    );
    const postsByCompetitor = new Map<string, OwnPost[]>();
    for (const p of posts) {
      const meta = accountMeta.get(p.competitorAccountId);
      if (!meta) continue;
      const list = postsByCompetitor.get(meta.competitorId) ?? [];
      list.push({
        competitorId: meta.competitorId,
        platform: meta.platform,
        text: p.text,
        format: p.contentType,
        postedAt: p.publishedAt,
        likes: p.likes,
        comments: p.comments,
        shares: p.shares,
        views: p.views,
        url: p.permalink,
      });
      postsByCompetitor.set(meta.competitorId, list);
    }

    const content: BrandCompetitorContent[] = competitors.map((c) => {
      const supported = (platform: string) =>
        (COMPETITOR_POST_PLATFORMS as readonly string[]).includes(platform.toUpperCase());
      const list = postsByCompetitor.get(c.id) ?? [];
      const summary = summarizeCompetitorContent(list, { now, windowDays });
      summary.competitorId = c.id;
      const availability: CompetitorContentAvailability = !c.accounts.length
        ? { available: false, reason: 'no_accounts' }
        : !c.accounts.some((a) => supported(a.platform))
          ? { available: false, reason: 'platform_unsupported' }
          : summary.posts === 0
            ? { available: false, reason: 'no_posts' }
            : { available: true, reason: null };
      return {
        competitorId: c.id,
        name: c.name,
        accounts: c.accounts.map((a) => ({
          id: a.id,
          platform: a.platform,
          handle: a.handle,
          syncStatus: a.syncStatus,
          lastSyncAt: a.lastSyncAt?.toISOString() ?? null,
          lastSyncError: a.lastSyncError,
          supported: supported(a.platform),
        })),
        availability,
        summary,
      };
    });
    return { windowDays, sov, competitors: content };
  } catch {
    return empty;
  }
}

/** Compact competitor summary for the strategy evidence pack (null when nothing is known). */
export async function loadCompetitorEvidence(input: {
  tenantId: string;
  brandId: string;
  now?: Date;
  windowDays?: number;
}): Promise<EvidenceCompetitors | null> {
  const insights = await loadBrandCompetitorInsights(input);
  return competitorEvidenceSummary({
    windowDays: insights.windowDays,
    sov: insights.sov,
    content: insights.competitors.map((c) => ({ name: c.name, summary: c.summary })),
  });
}
