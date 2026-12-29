import {
  extractTrendTopics,
  newId,
  remoteMediaMime,
  safeRemoteMediaUrl,
  productPerformanceSummaries,
  productScoreSummaries,
  selectWeeklyPicks,
  storeTrendSignalsFromAttributes,
  type ContentFormat,
  type ProductPerformanceSummary,
  type WeeklyPickCandidate,
  type WeeklyPickReason,
} from '@oma/domain';
import type { Prisma } from '@prisma/client';
import { getPrisma } from './prisma.service';
import { tenantWhere } from './tenant-scope';
import { syncBrandProductsFromScan } from './brand-products';
import { loadBrandPerformanceRows } from './post-metric-snapshot';
import { loadD7ScoredPosts } from './account-snapshots';
import { loadBrandListeningClusters } from './listening-topics';
import { loadBrandCategoryTrends } from './listening-trends';

/**
 * Weekly product picks inputs + generation core, shared by the API (manual generate / refresh)
 * and the worker (weekly pre-generation tick, content loop phase 3). No AI calls.
 */

/** Bound on how many catalog products are scored per brand (300-product stores fit easily). */
const MAX_SCORED_PRODUCTS = 3000;
const SEARCH_SIGNAL_DAYS = 28;
/** Window and bounds for competitor / listening trend topics. */
const MARKET_TREND_DAYS = 30;
const MARKET_TREND_MAX_POSTS = 400;

export type WeeklyPickSnapshot = {
  id: string;
  name: string;
  kind: 'PRODUCT' | 'SERVICE';
  description: string | null;
  category: string | null;
  priceAmount: string | null;
  priceCurrency: string | null;
  compareAtPrice: string | null;
  availability: string | null;
  sourceUrl: string | null;
  scanAttemptId: string;
  attributesJson: string | null;
};

export type WeeklyPickCandidateRow = WeeklyPickCandidate & { snapshot: WeeklyPickSnapshot };

export const WEEKLY_PICK_SNAPSHOT_SELECT = {
  id: true,
  name: true,
  kind: true,
  description: true,
  category: true,
  priceAmount: true,
  priceCurrency: true,
  compareAtPrice: true,
  availability: true,
  sourceUrl: true,
  scanAttemptId: true,
  attributesJson: true,
} as const;

/** Usable product media: approved, or scan-imported and not rejected. */
export const USABLE_PRODUCT_MEDIA = { reviewStatus: { not: 'REJECTED' as const } };

async function latestScan(tenantId: string, brandId: string) {
  const finished = await getPrisma().scanAttempt.findFirst({
    where: tenantWhere(tenantId, { brandId, status: { in: ['SUCCEEDED', 'PARTIAL'] } }),
    orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, createdAt: true },
  });
  // Catalog-first publishes products during the crawl: a newer in-flight
  // scan with published products is the truth the product list shows, so
  // the weekly panel must evaluate those, not an older finished scan
  // (live: panel said 0 evaluated under a 370-product list).
  const inFlight = await getPrisma().scanAttempt.findFirst({
    where: tenantWhere(tenantId, {
      brandId,
      status: { in: ['QUEUED', 'CRAWLING', 'EXTRACTING'] },
      ...(finished ? { createdAt: { gt: finished.createdAt } } : {}),
    }),
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (inFlight) {
    const published = await getPrisma().discoveredProductService.count({
      where: { tenantId, brandId, scanAttemptId: inFlight.id, kind: 'PRODUCT' },
    });
    if (published > 0) return { id: inFlight.id };
  }
  return finished ? { id: finished.id } : null;
}

/**
 * Brands scanned before stable identity existed have no BrandProduct rows for their latest
 * scan yet: create them lazily (idempotent upserts, no AI, no media downloads).
 */
export async function ensureBrandProductsForLatestScan(
  tenantId: string,
  brandId: string,
): Promise<string | null> {
  const scan = await latestScan(tenantId, brandId);
  if (!scan) return null;
  const [linked, published] = await Promise.all([
    getPrisma().brandProduct.count({
      where: { tenantId, brandId, currentSnapshot: { scanAttemptId: scan.id } },
    }),
    getPrisma().discoveredProductService.count({
      where: { tenantId, brandId, scanAttemptId: scan.id },
    }),
  ]);
  if (linked < published) {
    await syncBrandProductsFromScan(getPrisma(), { tenantId, brandId, scanAttemptId: scan.id });
  }
  return scan.id;
}

/** Top Search Console queries of the last 28 days (empty when GSC is not connected). */
export async function recentSearchQueries(tenantId: string, brandId: string): Promise<string[]> {
  const since = new Date(Date.now() - SEARCH_SIGNAL_DAYS * 24 * 60 * 60 * 1000);
  const rows = await getPrisma().keywordRankObservation.findMany({
    where: { tenantId, brandId, capturedAt: { gte: since } },
    orderBy: [{ impressions: { sort: 'desc', nulls: 'last' } }],
    take: 300,
    select: { keyword: true },
  });
  return [...new Set(rows.map((r) => r.keyword.trim()).filter(Boolean))].slice(0, 50);
}

function parseJsonList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((v) => String(v ?? '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * Trending topic tokens for the brand from the last 30 days of social listening: hits of the
 * brand's own TOPIC/COMPETITOR/BRAND rules and of its competitors' listening rules, weighted by
 * engagement. Competitor posts store no captions, so competitor signal comes through their
 * listening rules. Empty when nothing is set up (never throws).
 */
export async function recentMarketTrendTopics(
  tenantId: string,
  brandId: string,
): Promise<string[]> {
  try {
    const prisma = getPrisma();
    const since = new Date(Date.now() - MARKET_TREND_DAYS * 24 * 60 * 60 * 1000);
    const [brand, rules, competitors] = await Promise.all([
      prisma.brandWorkspace.findFirst({
        where: tenantWhere(tenantId, { id: brandId }),
        select: { name: true },
      }),
      prisma.listeningRule.findMany({
        where: { tenantId, brandId },
        select: { id: true, kind: true, keywordsJson: true },
        take: 50,
      }),
      prisma.competitor.findMany({
        where: { tenantId, brandId },
        select: { name: true, listeningRuleId: true },
        take: 50,
      }),
    ]);
    const ruleIds = [
      ...new Set([
        ...rules.map((r) => r.id),
        ...competitors.map((c) => c.listeningRuleId).filter((x): x is string => Boolean(x)),
      ]),
    ];
    if (!ruleIds.length) return [];
    const hits = await prisma.listeningHit.findMany({
      where: {
        tenantId,
        ruleId: { in: ruleIds },
        capturedAt: { gte: since },
        isHidden: false,
        isExcluded: false,
      },
      orderBy: { capturedAt: 'desc' },
      take: MARKET_TREND_MAX_POSTS,
      select: {
        content: true,
        likeCount: true,
        commentCount: true,
        shareCount: true,
        matchedKeywordsJson: true,
      },
    });
    if (!hits.length) return [];
    // Brand / competitor names and brand-rule keywords are not market topics.
    const exclude = [
      brand?.name ?? '',
      ...competitors.map((c) => c.name),
      ...rules.filter((r) => r.kind === 'BRAND').flatMap((r) => parseJsonList(r.keywordsJson)),
    ].filter(Boolean);
    return extractTrendTopics(
      hits.map((h) => ({
        text: h.content,
        engagement: h.likeCount + h.commentCount * 2 + h.shareCount * 3,
        keywords: parseJsonList(h.matchedKeywordsJson),
      })),
      { exclude },
    );
  } catch {
    return [];
  }
}

export async function loadWeeklyPickCandidates(
  tenantId: string,
  brandId: string,
): Promise<WeeklyPickCandidateRow[]> {
  const scanId = await ensureBrandProductsForLatestScan(tenantId, brandId);
  const products = await getPrisma().brandProduct.findMany({
    where: {
      tenantId,
      brandId,
      kind: 'PRODUCT',
      currentSnapshotId: { not: null },
      // Only products still present in the latest scan (removed products are not promoted).
      ...(scanId ? { currentSnapshot: { scanAttemptId: scanId } } : {}),
    },
    orderBy: { lastSeenAt: 'desc' },
    take: MAX_SCORED_PRODUCTS,
    include: { currentSnapshot: { select: WEEKLY_PICK_SNAPSHOT_SELECT } },
  });
  const snapshotIds = products.map((p) => p.currentSnapshotId!).filter(Boolean);
  const counts = snapshotIds.length
    ? await getPrisma().catalogProductMedia.groupBy({
        by: ['discoveredProductId'],
        where: {
          tenantId,
          brandId,
          discoveredProductId: { in: snapshotIds },
          ...USABLE_PRODUCT_MEDIA,
        },
        _count: { _all: true },
      })
    : [];
  const mediaCount = new Map(counts.map((c) => [c.discoveredProductId, c._count._all]));
  const out: WeeklyPickCandidateRow[] = [];
  for (const p of products) {
    const s = p.currentSnapshot;
    if (!s) continue;
    out.push({
      brandProductId: p.id,
      discoveredProductId: s.id,
      name: s.name || p.name,
      kind: s.kind,
      description: s.description,
      category: s.category,
      priceAmount: s.priceAmount,
      compareAtPrice: s.compareAtPrice,
      availability: s.availability,
      mediaCount: mediaCount.get(s.id) ?? 0,
      lastFeaturedAt: p.lastFeaturedAt,
      firstSeenAt: p.firstSeenAt,
      storeTrendSignals: storeTrendSignalsFromAttributes(s.attributesJson),
      snapshot: s,
    });
  }
  return out;
}

/** Days of post metrics feeding the weekly picks feedback loop. */
export const WEEKLY_PICK_PERFORMANCE_DAYS = 30;

export type WeeklyPerformanceSignals = {
  performanceByProduct: Record<string, ProductPerformanceSummary>;
  brandBestFormat: ContentFormat | null;
  postsMeasured: number;
  /** Phase 1: 'd7_normalized' when D7 normalized scores drove the summary, else raw metrics. */
  basis?: 'd7_normalized' | 'raw';
};

/** Scored posts needed before D7 normalized scores replace raw metrics in the picks. */
export const WEEKLY_PICK_MIN_SCORED_POSTS = 3;

/** Per-product and brand-wide performance of the last 30 days (empty when nothing published). */
export async function loadWeeklyPerformanceSignals(
  tenantId: string,
  brandId: string,
  now: Date = new Date(),
): Promise<WeeklyPerformanceSignals> {
  const from = new Date(now.getTime() - WEEKLY_PICK_PERFORMANCE_DAYS * 24 * 60 * 60 * 1000);
  // Phase 1: D7 normalized score (account size + platform/format median) when enough posts
  // have a closed D7 window; raw 30-day metrics otherwise.
  try {
    const scored = await loadD7ScoredPosts({ tenantId, brandId, from, to: now, now });
    const summary = productScoreSummaries(scored);
    if (summary.scoredPosts >= WEEKLY_PICK_MIN_SCORED_POSTS) {
      return {
        performanceByProduct: summary.byProduct,
        brandBestFormat: summary.brandBestFormat,
        postsMeasured: summary.scoredPosts,
        basis: 'd7_normalized',
      };
    }
  } catch {
    /* fall through to raw metrics */
  }
  try {
    const rows = await loadBrandPerformanceRows({
      tenantId,
      brandId,
      from: new Date(now.getTime() - WEEKLY_PICK_PERFORMANCE_DAYS * 24 * 60 * 60 * 1000),
      to: now,
    });
    if (!rows.length) return { performanceByProduct: {}, brandBestFormat: null, postsMeasured: 0 };
    const summary = productPerformanceSummaries(rows);
    return {
      performanceByProduct: summary.byProduct,
      brandBestFormat: summary.brandBestFormat,
      postsMeasured: rows.length,
      basis: 'raw',
    };
  } catch {
    return { performanceByProduct: {}, brandBestFormat: null, postsMeasured: 0 };
  }
}

export type GenerateWeeklyPicksResult =
  { status: 'catalog_empty' } | { status: 'generated'; selected: number; created: number };

/**
 * Scores the catalog and stores the week's picks, keeping pinned, used and dismissed rows.
 * Idempotent: re-running updates scores/ranks in place.
 */
export async function generateWeeklyPicksForBrand(input: {
  tenantId: string;
  brandId: string;
  weekStart: Date;
  count: number;
  actorUserId?: string | null;
  now?: Date;
}): Promise<GenerateWeeklyPicksResult> {
  const { tenantId, brandId, weekStart } = input;
  const [candidates, existing, searchQueries, trendTopics, performance, audience, categoryTrends] =
    await Promise.all([
      loadWeeklyPickCandidates(tenantId, brandId),
      getPrisma().weeklyProductPick.findMany({ where: { tenantId, brandId, weekStart } }),
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
      loadWeeklyPerformanceSignals(tenantId, brandId, input.now),
      loadBrandListeningClusters(tenantId, brandId, input.now),
      loadBrandCategoryTrends(tenantId, brandId, input.now),
    ]);
  if (!candidates.length) return { status: 'catalog_empty' };
  const kept = existing.filter((r) => r.status === 'USED' || (r.status === 'ACTIVE' && r.pinned));
  const keptIds = kept.map((r) => r.brandProductId);
  const excludedIds = existing
    .filter((r) => r.status === 'SWAPPED_OUT')
    .map((r) => r.brandProductId);
  const selection = selectWeeklyPicks({
    candidates,
    now: input.now,
    count: input.count,
    pinnedIds: keptIds,
    excludedIds,
    searchQueries,
    trendTopics,
    performanceByProduct: performance.performanceByProduct,
    brandBestFormat: performance.brandBestFormat,
    audienceClusters: audience?.clusters,
    categoryTrends,
  });
  const selectedIds = new Set(selection.map((s) => s.brandProductId));
  const existingById = new Map(existing.map((r) => [r.brandProductId, r]));
  let created = 0;
  await getPrisma().$transaction(async (tx) => {
    const stale = existing.filter(
      (r) => r.status === 'ACTIVE' && !r.pinned && !selectedIds.has(r.brandProductId),
    );
    if (stale.length) {
      await tx.weeklyProductPick.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
    }
    for (const pick of selection) {
      const prior = existingById.get(pick.brandProductId);
      // Kept rows hold their own "pinned" reason; strip the synthetic one before saving.
      const reasons = prior?.pinned
        ? pick.reasons
        : pick.reasons.filter((r) => r.code !== 'pinned');
      if (prior) {
        await tx.weeklyProductPick.update({
          where: { id: prior.id },
          data: {
            score: pick.score,
            rank: pick.rank,
            reasonJson: weeklyPickReasonsJson(reasons),
            discoveredProductId: pick.discoveredProductId,
            recommendedFormat: pick.recommendedFormat,
          },
        });
      } else {
        created += 1;
        await tx.weeklyProductPick.create({
          data: {
            id: newId(),
            tenantId,
            brandId,
            weekStart,
            brandProductId: pick.brandProductId,
            discoveredProductId: pick.discoveredProductId,
            score: pick.score,
            rank: pick.rank,
            reasonJson: weeklyPickReasonsJson(reasons),
            recommendedFormat: pick.recommendedFormat,
            pinned: false,
            status: 'ACTIVE',
            createdBy: input.actorUserId ?? null,
          },
        });
      }
    }
  });
  return { status: 'generated', selected: selection.length, created };
}

export function weeklyPickReasonsJson(reasons: WeeklyPickReason[]): Prisma.InputJsonValue {
  return reasons as unknown as Prisma.InputJsonValue;
}

/** Stable media view URL (same as the API's mediaViewUrl). */
const mediaViewUrl = (id: string) => `/api/v1/media/${id}/view`;

/**
 * Ordered usable media per snapshot (thumbnail/primary first). Stored assets resolve to their
 * media view URL; link-only scan media (mediaAssetId null) falls back to the store's remote
 * https image URL so weekly picks still show a thumbnail.
 */
export async function productMediaAssetIds(
  tenantId: string,
  discoveredProductIds: string[],
  perProduct = 4,
): Promise<Map<string, ProductMediaRef[]>> {
  const out = new Map<string, ProductMediaRef[]>();
  if (!discoveredProductIds.length) return out;
  const rows = await getPrisma().catalogProductMedia.findMany({
    where: { tenantId, discoveredProductId: { in: discoveredProductIds }, ...USABLE_PRODUCT_MEDIA },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      discoveredProductId: true,
      mediaAssetId: true,
      role: true,
      sourceUrl: true,
      mediaAsset: { select: { mime: true, status: true } },
    },
  });
  const rolePriority = (role: string) =>
    role === 'SCAN_THUMBNAIL' ? 0 : role.endsWith('IMAGE') ? 1 : 2;
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    grouped.set(row.discoveredProductId, [...(grouped.get(row.discoveredProductId) ?? []), row]);
  }
  for (const [id, list] of grouped) {
    const sorted = [...list].sort((a, b) => rolePriority(a.role) - rolePriority(b.role));
    const seen = new Set<string>();
    const picked: ProductMediaRef[] = [];
    for (const row of sorted) {
      const remote = row.mediaAssetId ? null : safeRemoteMediaUrl(row.sourceUrl);
      if (!row.mediaAssetId && !remote) continue;
      const key = row.mediaAssetId ?? `url:${remote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(
        row.mediaAssetId
          ? {
              mediaAssetId: row.mediaAssetId,
              mime: row.mediaAsset?.mime ?? 'image/jpeg',
              url: mediaViewUrl(row.mediaAssetId),
            }
          : { mediaAssetId: null, mime: remoteMediaMime(remote, row.role), url: remote! },
      );
      if (picked.length >= perProduct) break;
    }
    out.set(id, picked);
  }
  return out;
}

/** A displayable product media: a stored asset, or a link-only remote URL (mediaAssetId null). */
/** First link-only image URL of a product that has no stored image asset. */
export function remotePreviewUrl(media: ProductMediaRef[]): string | null {
  if (media.some((m) => m.mediaAssetId)) return null;
  return media.find((m) => m.mime.startsWith('image/'))?.url ?? null;
}

export type ProductMediaRef = { mediaAssetId: string | null; mime: string; url: string };
