import {
  getPrisma,
  loadAbResultsForStats,
  loadAccountSnapshots,
  loadBrandCategoryTrends,
  loadBrandListeningClusters,
  loadCompetitorEvidence,
  loadD7ScoredPosts,
  tenantWhere,
} from '@oma/db';
import {
  DomainError,
  buildStrategyEvidencePack,
  clampEvidenceDays,
  computeContentGaps,
  computeHookStats,
  evidenceHooks,
  evidenceTrends,
  evidencePackText,
  summarizeListening,
  type StrategyEvidencePack,
} from '@oma/domain';
import { loadContentGapDocs } from './content-gaps.service';

const DAY_MS = 86_400_000;
const CACHE_TTL_MS = 10 * 60_000;
const LISTENING_SAMPLE = 500;

type CachedPack = { at: number; pack: StrategyEvidencePack | null };
const cache = new Map<string, CachedPack>();

/**
 * Phase 1 (close the loop): loads the brand's measured evidence (D7 normalized post scores,
 * best posting times, follower growth, listening) and builds the bounded evidence pack used by
 * the strategy, plan and monthly-review prompts. Never throws for missing data: every source
 * degrades to empty and the pack is null when nothing was measured.
 */
export async function loadStrategyEvidencePack(
  tenantId: string,
  brandId: string,
  opts: { days?: unknown; now?: Date; fresh?: boolean } = {},
): Promise<StrategyEvidencePack | null> {
  const days = clampEvidenceDays(opts.days);
  const now = opts.now ?? new Date();
  const key = tenantId + ':' + brandId + ':' + days;
  const hit = cache.get(key);
  if (!opts.fresh && !opts.now && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.pack;
  const from = new Date(now.getTime() - days * DAY_MS);
  const prisma = getPrisma();
  const [scored, pages, listeningHits, listeningClusters, competitorSummary, categoryTrends] =
    await Promise.all([
      loadD7ScoredPosts({ tenantId, brandId, from, to: now, now }).catch(() => []),
      prisma.socialPage
        .findMany({
          where: { tenantId, brandId, status: { not: 'DISCONNECTED' } },
          select: { id: true, network: true },
        })
        .catch(() => [] as Array<{ id: string; network: string }>),
      prisma.listeningHit
        .findMany({
          where: {
            tenantId,
            isExcluded: false,
            isHidden: false,
            capturedAt: { gte: from, lte: now },
            rule: { brandId },
          },
          orderBy: { capturedAt: 'desc' },
          take: LISTENING_SAMPLE,
          select: {
            content: true,
            sentiment: true,
            matchedKeywordsJson: true,
            likeCount: true,
            commentCount: true,
            shareCount: true,
          },
        })
        .catch(() => []),
      loadBrandListeningClusters(tenantId, brandId, now),
      loadCompetitorEvidence({ tenantId, brandId, now, windowDays: Math.min(days, 30) }).catch(
        () => null,
      ),
      loadBrandCategoryTrends(tenantId, brandId, now),
    ]);
  // Hook / CTA winners (measured by D7 score; A/B wins count extra). Never blocks the pack.
  // Phase 4: content gaps (listening/trend demand vs the brand's own recent + planned posts).
  const contentGaps = await loadContentGapDocs(tenantId, brandId, now)
    .then((docs) =>
      computeContentGaps({
        clusters: listeningClusters?.clusters ?? [],
        trends: categoryTrends,
        docs,
      }),
    )
    .catch(() => []);
  const hooks = await loadAbResultsForStats(tenantId, brandId, from)
    .then((ab) => evidenceHooks(computeHookStats(scored, ab)))
    .catch(() => null);
  const pageIds = pages.map((p) => p.id);
  const networkOf = new Map(pages.map((p) => [p.id, String(p.network).toLowerCase()]));
  const productIds = [
    ...new Set(scored.map((p) => p.brandProductId).filter((x): x is string => Boolean(x))),
  ];
  const pillarKeys = [
    ...new Set(scored.map((p) => p.pillarKey).filter((x): x is string => Boolean(x))),
  ];
  const [slots, snaps, products, pillars] = await Promise.all([
    pageIds.length
      ? prisma.optimalTimeSlot
          .findMany({
            where: { tenantId, socialPageId: { in: pageIds }, rank: 1 },
            orderBy: { score: 'desc' },
            take: 20,
            select: { socialPageId: true, dayOfWeek: true, minuteOfDay: true, score: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    pageIds.length
      ? loadAccountSnapshots({ tenantId, brandId, from, to: now }).catch(() => [])
      : Promise.resolve([]),
    productIds.length
      ? prisma.brandProduct
          .findMany({
            where: { tenantId, brandId, id: { in: productIds } },
            select: { id: true, name: true, currentSnapshot: { select: { name: true } } },
          })
          .catch(() => [])
      : Promise.resolve([]),
    pillarKeys.length
      ? prisma.strategyContentPillar
          .findMany({
            where: { tenantId, brandId, key: { in: pillarKeys } },
            orderBy: { createdAt: 'desc' },
            select: { key: true, nameEn: true, nameAr: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  // Follower growth per network: latest vs earliest snapshot of each account, summed.
  const perPage = new Map<
    string,
    { first: number | null; last: number | null; views: number | null; reach: number | null }
  >();
  for (const s of snaps) {
    const row = perPage.get(s.socialPageId) ?? {
      first: null,
      last: null,
      views: null,
      reach: null,
    };
    if (s.followers != null) {
      if (row.first == null) row.first = s.followers;
      row.last = s.followers;
    }
    if (s.profileViews != null) row.views = s.profileViews;
    if (s.reach != null) row.reach = s.reach;
    perPage.set(s.socialPageId, row);
  }
  const perNetwork = new Map<
    string,
    {
      followers: number | null;
      followersStart: number | null;
      profileViews: number | null;
      reach: number | null;
    }
  >();
  for (const [pageId, row] of perPage) {
    const network =
      networkOf.get(pageId) ?? snaps.find((s) => s.socialPageId === pageId)?.network ?? 'unknown';
    const agg = perNetwork.get(network) ?? {
      followers: null,
      followersStart: null,
      profileViews: null,
      reach: null,
    };
    const add = (a: number | null, b: number | null) => (b == null ? a : (a ?? 0) + b);
    agg.followers = add(agg.followers, row.last);
    agg.followersStart = add(agg.followersStart, row.first);
    agg.profileViews = add(agg.profileViews, row.views);
    agg.reach = add(agg.reach, row.reach);
    perNetwork.set(network, agg);
  }
  const pillarLabels = new Map<string, string>();
  for (const p of pillars)
    if (!pillarLabels.has(p.key)) pillarLabels.set(p.key, p.nameEn || p.nameAr || p.key);
  const pack = buildStrategyEvidencePack({
    now,
    windowDays: days,
    scored,
    productNames: new Map(products.map((p) => [p.id, p.currentSnapshot?.name || p.name])),
    pillarLabels,
    bestTimes: slots.map((s) => ({
      network: networkOf.get(s.socialPageId) ?? 'unknown',
      dayOfWeek: s.dayOfWeek,
      minuteOfDay: s.minuteOfDay,
      score: s.score,
    })),
    audience: [...perNetwork.entries()].map(([network, a]) => ({ network, ...a })),
    listening: summarizeListening(listeningHits, listeningClusters?.clusters),
    competitors: competitorSummary,
    trends: evidenceTrends(categoryTrends),
    hooks,
    contentGaps,
  });
  cache.set(key, { at: Date.now(), pack });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return pack;
}

/** Prompt text for the evidence pack (null when there is no measured data or loading fails). */
export async function loadStrategyEvidenceText(
  tenantId: string,
  brandId: string,
  opts: { days?: unknown; now?: Date } = {},
): Promise<string | null> {
  try {
    return evidencePackText(await loadStrategyEvidencePack(tenantId, brandId, opts));
  } catch (err) {
    console.warn('[strategy] evidence pack unavailable', String(err));
    return null;
  }
}

/** GET handler body: the pack for one brand (404 for unknown brands). */
export async function strategyEvidencePackResponse(
  tenantId: string,
  brandId: string,
  q: { days?: string },
) {
  const brand = await getPrisma().brandWorkspace.findFirst({
    where: tenantWhere(tenantId, { id: brandId, archivedAt: null }),
    select: { id: true },
  });
  if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
  const pack = await loadStrategyEvidencePack(tenantId, brandId, { days: q.days, fresh: true });
  return { data: { brand_id: brandId, pack, text: evidencePackText(pack) } };
}
