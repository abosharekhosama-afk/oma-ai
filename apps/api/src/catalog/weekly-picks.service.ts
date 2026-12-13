import { getPrisma, Prisma, syncBrandProductsFromScan, tenantWhere } from '@oma/db';
import {
  DomainError,
  clampWeeklyPickCount,
  discountPercent,
  discriminativeTrendTopics,
  extractTrendTopics,
  newId,
  nextWeeklyAlternative,
  parseWeekStart,
  parseWeeklyPickReasons,
  rankWeeklyCandidates,
  scoreWeeklyCandidate,
  selectWeeklyPicks,
  stockState,
  storeTrendSignalsFromAttributes,
  weekStartUtc,
  type WeeklyPickCandidate,
  type WeeklyPickReason,
} from '@oma/domain';
import { remoteMediaMime, safeRemoteMediaUrl } from '@oma/domain';
import { mediaViewUrl } from '../media/media.service';
import { billingService } from '../billing/billing.service';
import type { AuditService } from '../audit/audit.service';

/** Bound on how many catalog products are scored per brand (300-product stores fit easily). */
const MAX_SCORED_PRODUCTS = 3000;
const SEARCH_SIGNAL_DAYS = 28;
/** Window and bounds for competitor / listening trend topics. */
const MARKET_TREND_DAYS = 30;
const MARKET_TREND_MAX_POSTS = 400;
const ALTERNATIVES_SHOWN = 8;

export type WeeklyPickAction = 'pin' | 'unpin' | 'swap' | 'dismiss' | 'restore';

type Snapshot = {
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

type CandidateRow = WeeklyPickCandidate & { snapshot: Snapshot };

const SNAPSHOT_SELECT = {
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
const USABLE_MEDIA = { reviewStatus: { not: 'REJECTED' as const } };

function validation(message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', message, 400, 'errors.validation_failed');
}

async function assertBrand(tenantId: string, brandId: string) {
  const brand = await getPrisma().brandWorkspace.findFirst({
    where: tenantWhere(tenantId, { id: brandId }),
    select: { id: true },
  });
  if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
}

async function latestScan(tenantId: string, brandId: string) {
  return getPrisma().scanAttempt.findFirst({
    where: tenantWhere(tenantId, { brandId, status: { in: ['SUCCEEDED', 'PARTIAL'] } }),
    orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
    select: { id: true },
  });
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
  const linked = await getPrisma().brandProduct.count({
    where: { tenantId, brandId, currentSnapshot: { scanAttemptId: scan.id } },
  });
  if (linked === 0) {
    await syncBrandProductsFromScan(getPrisma(), { tenantId, brandId, scanAttemptId: scan.id });
  }
  return scan.id;
}

/** Top Search Console queries of the last 28 days (empty when GSC is not connected). */
async function recentSearchQueries(tenantId: string, brandId: string): Promise<string[]> {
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

async function loadCandidates(tenantId: string, brandId: string): Promise<CandidateRow[]> {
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
    include: { currentSnapshot: { select: SNAPSHOT_SELECT } },
  });
  const snapshotIds = products.map((p) => p.currentSnapshotId!).filter(Boolean);
  const counts = snapshotIds.length
    ? await getPrisma().catalogProductMedia.groupBy({
        by: ['discoveredProductId'],
        where: { tenantId, brandId, discoveredProductId: { in: snapshotIds }, ...USABLE_MEDIA },
        _count: { _all: true },
      })
    : [];
  const mediaCount = new Map(counts.map((c) => [c.discoveredProductId, c._count._all]));
  const out: CandidateRow[] = [];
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

/** Ordered usable media asset ids per snapshot (thumbnail/primary first). */
export async function productMediaAssetIds(
  tenantId: string,
  discoveredProductIds: string[],
  perProduct = 4,
): Promise<Map<string, ProductMediaRef[]>> {
  const out = new Map<string, ProductMediaRef[]>();
  if (!discoveredProductIds.length) return out;
  const rows = await getPrisma().catalogProductMedia.findMany({
    where: { tenantId, discoveredProductId: { in: discoveredProductIds }, ...USABLE_MEDIA },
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

function productView(
  snapshot: Snapshot | null,
  fallbackName: string,
  media: ProductMediaRef[],
  mediaCount: number,
) {
  const thumb = media.find((m) => m.mime.startsWith('image/')) ?? null;
  return {
    discovered_product_id: snapshot?.id ?? null,
    name: snapshot?.name ?? fallbackName,
    category: snapshot?.category ?? null,
    price_amount: snapshot?.priceAmount ?? null,
    price_currency: snapshot?.priceCurrency ?? null,
    compare_at_price: snapshot?.compareAtPrice ?? null,
    discount_pct: discountPercent(snapshot?.priceAmount, snapshot?.compareAtPrice),
    availability: snapshot?.availability ?? null,
    stock: stockState(snapshot?.availability),
    source_url: snapshot?.sourceUrl ?? null,
    media_count: mediaCount,
    thumbnail_url: thumb ? thumb.url : null,
  };
}

function reasonsJson(reasons: WeeklyPickReason[]): Prisma.InputJsonValue {
  return reasons as unknown as Prisma.InputJsonValue;
}

export class WeeklyPicksService {
  constructor(private readonly audit?: AuditService) {}

  private week(raw?: string | null): Date {
    if (raw == null || raw === '') return weekStartUtc(new Date());
    const parsed = parseWeekStart(raw);
    if (!parsed) throw validation('Invalid weekStart');
    return parsed;
  }

  async list(tenantId: string, brandId: string, weekStartRaw?: string | null) {
    await assertBrand(tenantId, brandId);
    const weekStart = this.week(weekStartRaw);
    const [rows, candidates] = await Promise.all([
      getPrisma().weeklyProductPick.findMany({
        where: { tenantId, brandId, weekStart },
        orderBy: [{ rank: 'asc' }, { score: 'desc' }],
        include: {
          brandProduct: {
            select: {
              id: true,
              name: true,
              lastFeaturedAt: true,
              currentSnapshot: { select: SNAPSHOT_SELECT },
            },
          },
        },
      }),
      loadCandidates(tenantId, brandId),
    ]);
    const candidateById = new Map(candidates.map((c) => [c.brandProductId, c]));
    const snapshotOf = (row: (typeof rows)[number]) => row.brandProduct.currentSnapshot ?? null;
    const activeIds = rows.filter((r) => r.status !== 'SWAPPED_OUT').map((r) => r.brandProductId);
    const dismissedIds = rows
      .filter((r) => r.status === 'SWAPPED_OUT')
      .map((r) => r.brandProductId);
    const [searchQueries, trendTopics] = await Promise.all([
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
    ]);
    const ranked = rankWeeklyCandidates({ candidates, searchQueries, trendTopics });
    const skip = new Set([...activeIds, ...dismissedIds]);
    const alternatives = ranked
      .filter((r) => !skip.has(r.brandProductId))
      .slice(0, ALTERNATIVES_SHOWN);

    const snapshotIds = [
      ...rows.map((r) => snapshotOf(r)?.id).filter((x): x is string => Boolean(x)),
      ...alternatives.map((a) => a.discoveredProductId).filter((x): x is string => Boolean(x)),
    ];
    const media = await productMediaAssetIds(tenantId, [...new Set(snapshotIds)], 1);
    const mediaCountOf = (brandProductId: string) =>
      candidateById.get(brandProductId)?.mediaCount ?? 0;

    const picks = rows.map((row) => {
      const snap = snapshotOf(row);
      return {
        id: row.id,
        brand_product_id: row.brandProductId,
        week_start: row.weekStart.toISOString().slice(0, 10),
        score: row.score,
        rank: row.rank,
        pinned: row.pinned,
        status: row.status,
        reasons: parseWeeklyPickReasons(row.reasonJson),
        last_featured_at: row.brandProduct.lastFeaturedAt?.toISOString() ?? null,
        product: productView(
          snap,
          row.brandProduct.name,
          snap ? (media.get(snap.id) ?? []) : [],
          mediaCountOf(row.brandProductId),
        ),
      };
    });
    return {
      data: {
        week_start: weekStart.toISOString().slice(0, 10),
        generated: rows.length > 0,
        candidates_count: candidates.length,
        search_signal: searchQueries.length > 0,
        market_trend_signal: trendTopics.length > 0,
        market_trend_topics: discriminativeTrendTopics(trendTopics, candidates).slice(0, 8),
        store_trend_products: candidates.filter((c) => c.storeTrendSignals?.length).length,
        picks: picks.filter((p) => p.status !== 'SWAPPED_OUT'),
        dismissed: picks.filter((p) => p.status === 'SWAPPED_OUT'),
        alternatives: alternatives.map((alt) => {
          const c = candidateById.get(alt.brandProductId)!;
          return {
            brand_product_id: alt.brandProductId,
            score: alt.score,
            reasons: alt.reasons,
            product: productView(
              c.snapshot,
              c.name,
              alt.discoveredProductId ? (media.get(alt.discoveredProductId) ?? []) : [],
              c.mediaCount,
            ),
          };
        }),
      },
    };
  }

  /** Scores the catalog and stores the week's picks, keeping pinned, used and dismissed rows. */
  async generate(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    input: { week_start?: string | null; count?: number | string | null },
    correlationId?: string,
  ) {
    await assertBrand(tenantId, brandId);
    await billingService.assertWriteAccess(tenantId);
    const weekStart = this.week(input.week_start);
    const count = clampWeeklyPickCount(input.count ?? undefined);
    const [candidates, existing, searchQueries, trendTopics] = await Promise.all([
      loadCandidates(tenantId, brandId),
      getPrisma().weeklyProductPick.findMany({ where: { tenantId, brandId, weekStart } }),
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
    ]);
    if (!candidates.length) {
      throw new DomainError(
        'CONFLICT_STATE',
        'No scanned products to pick from. Run a website scan first.',
        409,
        'errors.weekly_picks_catalog_empty',
        [{ code: 'CATALOG_EMPTY' }],
      );
    }
    const kept = existing.filter((r) => r.status === 'USED' || (r.status === 'ACTIVE' && r.pinned));
    const keptIds = kept.map((r) => r.brandProductId);
    const excludedIds = existing
      .filter((r) => r.status === 'SWAPPED_OUT')
      .map((r) => r.brandProductId);
    const selection = selectWeeklyPicks({
      candidates,
      count,
      pinnedIds: keptIds,
      excludedIds,
      searchQueries,
      trendTopics,
    });
    const selectedIds = new Set(selection.map((s) => s.brandProductId));
    const existingById = new Map(existing.map((r) => [r.brandProductId, r]));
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
              reasonJson: reasonsJson(reasons),
              discoveredProductId: pick.discoveredProductId,
            },
          });
        } else {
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
              reasonJson: reasonsJson(reasons),
              pinned: false,
              status: 'ACTIVE',
              createdBy: actorUserId,
            },
          });
        }
      }
    });
    await this.audit?.write({
      actorUserId,
      tenantId,
      action: 'catalog.weekly_picks.generate',
      targetType: 'BrandWorkspace',
      targetId: brandId,
      afterRef: `${weekStart.toISOString().slice(0, 10)}:${selection.length}`,
      correlationId,
    });
    return this.list(tenantId, brandId, weekStart.toISOString());
  }

  async update(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    pickId: string,
    input: { action?: string; brand_product_id?: string | null },
    correlationId?: string,
  ) {
    await assertBrand(tenantId, brandId);
    await billingService.assertWriteAccess(tenantId);
    const action = input.action as WeeklyPickAction | undefined;
    if (!action || !['pin', 'unpin', 'swap', 'dismiss', 'restore'].includes(action)) {
      throw validation('action must be pin, unpin, swap, dismiss or restore');
    }
    const pick = await getPrisma().weeklyProductPick.findFirst({
      where: { id: pickId, tenantId, brandId },
    });
    if (!pick) throw new DomainError('NOT_FOUND', 'Pick not found', 404, 'errors.not_found');

    let afterRef: string = action;
    if (action === 'pin' || action === 'unpin') {
      await getPrisma().weeklyProductPick.update({
        where: { id: pick.id },
        data: { pinned: action === 'pin', ...(action === 'pin' ? { status: 'ACTIVE' } : {}) },
      });
    } else if (action === 'dismiss') {
      await getPrisma().weeklyProductPick.update({
        where: { id: pick.id },
        data: { status: 'SWAPPED_OUT', pinned: false },
      });
    } else if (action === 'restore') {
      await getPrisma().weeklyProductPick.update({
        where: { id: pick.id },
        data: { status: 'ACTIVE' },
      });
    } else {
      const replacement = await this.replacementFor(
        tenantId,
        brandId,
        pick,
        input.brand_product_id,
      );
      afterRef = `swap:${replacement.brandProductId}`;
      await getPrisma().$transaction(async (tx) => {
        await tx.weeklyProductPick.update({
          where: { id: pick.id },
          data: { status: 'SWAPPED_OUT', pinned: false },
        });
        await tx.weeklyProductPick.upsert({
          where: {
            brandId_weekStart_brandProductId: {
              brandId,
              weekStart: pick.weekStart,
              brandProductId: replacement.brandProductId,
            },
          },
          create: {
            id: newId(),
            tenantId,
            brandId,
            weekStart: pick.weekStart,
            brandProductId: replacement.brandProductId,
            discoveredProductId: replacement.discoveredProductId,
            score: replacement.score,
            rank: pick.rank,
            reasonJson: reasonsJson(replacement.reasons),
            // A hand-picked replacement is a human choice: keep it on refresh.
            pinned: Boolean(input.brand_product_id),
            status: 'ACTIVE',
            createdBy: actorUserId,
          },
          update: {
            status: 'ACTIVE',
            rank: pick.rank,
            score: replacement.score,
            reasonJson: reasonsJson(replacement.reasons),
            discoveredProductId: replacement.discoveredProductId,
            pinned: Boolean(input.brand_product_id),
          },
        });
      });
    }
    await this.audit?.write({
      actorUserId,
      tenantId,
      action: `catalog.weekly_picks.${action}`,
      targetType: 'WeeklyProductPick',
      targetId: pick.id,
      afterRef,
      correlationId,
    });
    return this.list(tenantId, brandId, pick.weekStart.toISOString());
  }

  private async replacementFor(
    tenantId: string,
    brandId: string,
    pick: { weekStart: Date; brandProductId: string },
    requested?: string | null,
  ) {
    const [candidates, weekRows, searchQueries, rawTopics] = await Promise.all([
      loadCandidates(tenantId, brandId),
      getPrisma().weeklyProductPick.findMany({
        where: { tenantId, brandId, weekStart: pick.weekStart },
        select: { brandProductId: true, status: true },
      }),
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
    ]);
    const trendTopics = discriminativeTrendTopics(rawTopics, candidates);
    const currentIds = weekRows
      .filter((r) => r.status !== 'SWAPPED_OUT')
      .map((r) => r.brandProductId);
    if (requested) {
      const target = candidates.find((c) => c.brandProductId === requested);
      if (!target) throw validation('Replacement product is not in the latest catalog');
      if (requested === pick.brandProductId || currentIds.includes(requested)) {
        throw validation('Replacement product is already picked this week');
      }
      return scoreWeeklyCandidate(target, { now: new Date(), searchQueries, trendTopics });
    }
    const excludedIds = weekRows
      .filter((r) => r.status === 'SWAPPED_OUT')
      .map((r) => r.brandProductId);
    const alt = nextWeeklyAlternative({
      candidates,
      currentIds,
      excludedIds,
      searchQueries,
      trendTopics: rawTopics,
    });
    if (!alt) {
      throw new DomainError(
        'CONFLICT_STATE',
        'No other product is available to swap in.',
        409,
        'errors.weekly_picks_no_alternative',
        [{ code: 'NO_ALTERNATIVE' }],
      );
    }
    return alt;
  }
}

export type PlanWeeklyPick = {
  pick_id: string;
  brand_product_id: string;
  discovered_product_id: string | null;
  name: string;
  description: string | null;
  category: string | null;
  price: string | null;
  media_asset_ids: string[];
  /** Remote product image URL when the product only has link-only scan media (no stored asset). */
  preview_media_url?: string | null;
};

/**
 * Active picks of the week containing date, in rank order, for plan → content handoff.
 * Empty when the team has not generated picks (callers fall back to the catalog order).
 */
export async function loadWeeklyPicksForPlan(
  tenantId: string,
  brandId: string,
  date: Date = new Date(),
): Promise<PlanWeeklyPick[]> {
  const rows = await getPrisma().weeklyProductPick.findMany({
    where: {
      tenantId,
      brandId,
      weekStart: weekStartUtc(date),
      status: { in: ['ACTIVE', 'USED'] },
    },
    orderBy: [{ pinned: 'desc' }, { rank: 'asc' }],
    include: {
      brandProduct: {
        select: { id: true, name: true, currentSnapshot: { select: SNAPSHOT_SELECT } },
      },
    },
  });
  const snapshotIds = rows
    .map((r) => r.brandProduct.currentSnapshot?.id ?? r.discoveredProductId)
    .filter((x): x is string => Boolean(x));
  const media = await productMediaAssetIds(tenantId, snapshotIds);
  return rows.map((row) => {
    const snap = row.brandProduct.currentSnapshot;
    const snapshotId = snap?.id ?? row.discoveredProductId ?? null;
    const price =
      snap?.priceAmount && snap.priceCurrency
        ? `${snap.priceAmount} ${snap.priceCurrency}`
        : (snap?.priceAmount ?? null);
    return {
      pick_id: row.id,
      brand_product_id: row.brandProductId,
      discovered_product_id: snapshotId,
      name: snap?.name ?? row.brandProduct.name,
      description: snap?.description ?? null,
      category: snap?.category ?? null,
      price,
      media_asset_ids: snapshotId
        ? (media.get(snapshotId) ?? [])
            .map((m) => m.mediaAssetId)
            .filter((x): x is string => Boolean(x))
        : [],
      preview_media_url: snapshotId ? remotePreviewUrl(media.get(snapshotId) ?? []) : null,
    };
  });
}

/** Marks products as featured (freshness) and their picks as used once committed into a plan. */
export async function markProductsFeatured(
  tenantId: string,
  brandId: string,
  brandProductIds: string[],
  at: Date = new Date(),
): Promise<void> {
  const ids = [...new Set(brandProductIds.filter(Boolean))];
  if (!ids.length) return;
  await getPrisma().brandProduct.updateMany({
    where: { tenantId, brandId, id: { in: ids } },
    data: { lastFeaturedAt: at },
  });
  await getPrisma().weeklyProductPick.updateMany({
    where: {
      tenantId,
      brandId,
      brandProductId: { in: ids },
      weekStart: weekStartUtc(at),
      status: 'ACTIVE',
    },
    data: { status: 'USED' },
  });
}

/** Resolves stable product ids for scan snapshots (same brand, same dedupe key). */
export async function brandProductIdsForSnapshots(
  tenantId: string,
  brandId: string,
  discoveredProductIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(discoveredProductIds.filter(Boolean))];
  if (!ids.length) return out;
  const snaps = await getPrisma().discoveredProductService.findMany({
    where: { tenantId, brandId, id: { in: ids } },
    select: { id: true, dedupeKey: true },
  });
  if (!snaps.length) return out;
  const products = await getPrisma().brandProduct.findMany({
    where: { tenantId, brandId, dedupeKey: { in: [...new Set(snaps.map((s) => s.dedupeKey))] } },
    select: { id: true, dedupeKey: true },
  });
  const byKey = new Map(products.map((p) => [p.dedupeKey, p.id]));
  for (const s of snaps) {
    const id = byKey.get(s.dedupeKey);
    if (id) out.set(s.id, id);
  }
  return out;
}
