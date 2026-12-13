import {
  USABLE_PRODUCT_MEDIA,
  WEEKLY_PICK_SNAPSHOT_SELECT,
  ensureBrandProductsForLatestScan,
  generateWeeklyPicksForBrand,
  getPrisma,
  loadWeeklyPerformanceSignals,
  loadWeeklyPickCandidates,
  recentMarketTrendTopics,
  recentSearchQueries,
  tenantWhere,
  weeklyPickReasonsJson,
  type WeeklyPickSnapshot,
} from '@oma/db';
import {
  DomainError,
  clampWeeklyPickCount,
  discountPercent,
  discriminativeTrendTopics,
  newId,
  nextWeeklyAlternative,
  normalizeContentFormat,
  parseWeekStart,
  parseWeeklyPickReasons,
  rankWeeklyCandidates,
  scoreWeeklyCandidate,
  stockState,
  weekStartUtc,
} from '@oma/domain';
import { mediaViewUrl } from '../media/media.service';
import { billingService } from '../billing/billing.service';
import type { AuditService } from '../audit/audit.service';

const ALTERNATIVES_SHOWN = 8;

export type WeeklyPickAction = 'pin' | 'unpin' | 'swap' | 'dismiss' | 'restore';

type Snapshot = WeeklyPickSnapshot;
const SNAPSHOT_SELECT = WEEKLY_PICK_SNAPSHOT_SELECT;
const USABLE_MEDIA = USABLE_PRODUCT_MEDIA;
const loadCandidates = loadWeeklyPickCandidates;
export { ensureBrandProductsForLatestScan, recentMarketTrendTopics };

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

/** Ordered usable media asset ids per snapshot (thumbnail/primary first). */
export async function productMediaAssetIds(
  tenantId: string,
  discoveredProductIds: string[],
  perProduct = 4,
): Promise<Map<string, Array<{ mediaAssetId: string; mime: string }>>> {
  const out = new Map<string, Array<{ mediaAssetId: string; mime: string }>>();
  if (!discoveredProductIds.length) return out;
  const rows = await getPrisma().catalogProductMedia.findMany({
    where: { tenantId, discoveredProductId: { in: discoveredProductIds }, ...USABLE_MEDIA },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      discoveredProductId: true,
      mediaAssetId: true,
      role: true,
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
    const picked: Array<{ mediaAssetId: string; mime: string }> = [];
    for (const row of sorted) {
      if (seen.has(row.mediaAssetId)) continue;
      seen.add(row.mediaAssetId);
      picked.push({ mediaAssetId: row.mediaAssetId, mime: row.mediaAsset.mime });
      if (picked.length >= perProduct) break;
    }
    out.set(id, picked);
  }
  return out;
}

function productView(
  snapshot: Snapshot | null,
  fallbackName: string,
  media: Array<{ mediaAssetId: string; mime: string }>,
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
    thumbnail_url: thumb ? mediaViewUrl(thumb.mediaAssetId) : null,
  };
}

const reasonsJson = weeklyPickReasonsJson;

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
    const [searchQueries, trendTopics, performance] = await Promise.all([
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
      loadWeeklyPerformanceSignals(tenantId, brandId),
    ]);
    const ranked = rankWeeklyCandidates({
      candidates,
      searchQueries,
      trendTopics,
      performanceByProduct: performance.performanceByProduct,
      brandBestFormat: performance.brandBestFormat,
    });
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
        recommended_format: normalizeContentFormat(row.recommendedFormat),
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
        performance_signal: performance.postsMeasured > 0,
        performance_posts_measured: performance.postsMeasured,
        brand_best_format: performance.brandBestFormat,
        picks: picks.filter((p) => p.status !== 'SWAPPED_OUT'),
        dismissed: picks.filter((p) => p.status === 'SWAPPED_OUT'),
        alternatives: alternatives.map((alt) => {
          const c = candidateById.get(alt.brandProductId)!;
          return {
            brand_product_id: alt.brandProductId,
            score: alt.score,
            reasons: alt.reasons,
            recommended_format: alt.recommendedFormat,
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
    const result = await generateWeeklyPicksForBrand({
      tenantId,
      brandId,
      weekStart,
      count,
      actorUserId,
    });
    if (result.status === 'catalog_empty') {
      throw new DomainError(
        'CONFLICT_STATE',
        'No scanned products to pick from. Run a website scan first.',
        409,
        'errors.weekly_picks_catalog_empty',
        [{ code: 'CATALOG_EMPTY' }],
      );
    }
    await this.audit?.write({
      actorUserId,
      tenantId,
      action: 'catalog.weekly_picks.generate',
      targetType: 'BrandWorkspace',
      targetId: brandId,
      afterRef: `${weekStart.toISOString().slice(0, 10)}:${result.selected}`,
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
            recommendedFormat: replacement.recommendedFormat,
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
            recommendedFormat: replacement.recommendedFormat,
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
    const [candidates, weekRows, searchQueries, rawTopics, performance] = await Promise.all([
      loadCandidates(tenantId, brandId),
      getPrisma().weeklyProductPick.findMany({
        where: { tenantId, brandId, weekStart: pick.weekStart },
        select: { brandProductId: true, status: true },
      }),
      recentSearchQueries(tenantId, brandId),
      recentMarketTrendTopics(tenantId, brandId),
      loadWeeklyPerformanceSignals(tenantId, brandId),
    ]);
    const trendTopics = discriminativeTrendTopics(rawTopics, candidates);
    const perf = {
      performanceByProduct: performance.performanceByProduct,
      brandBestFormat: performance.brandBestFormat,
    };
    const currentIds = weekRows
      .filter((r) => r.status !== 'SWAPPED_OUT')
      .map((r) => r.brandProductId);
    if (requested) {
      const target = candidates.find((c) => c.brandProductId === requested);
      if (!target) throw validation('Replacement product is not in the latest catalog');
      if (requested === pick.brandProductId || currentIds.includes(requested)) {
        throw validation('Replacement product is already picked this week');
      }
      return scoreWeeklyCandidate(target, { now: new Date(), searchQueries, trendTopics, ...perf });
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
      ...perf,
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
  recommended_format: string | null;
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
      media_asset_ids: snapshotId ? (media.get(snapshotId) ?? []).map((m) => m.mediaAssetId) : [],
      recommended_format: normalizeContentFormat(row.recommendedFormat),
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
