import { getPrisma, loadBrandPerformanceRows, tenantWhere } from '@oma/db';
import {
  DomainError,
  clampPerformanceDays,
  computePerformanceAttribution,
  parsePerformanceGroupBy,
  summarizeInsightsCoverage,
  type PerformanceGroupBy,
} from '@oma/domain';

const DAY_MS = 86_400_000;

async function assertBrand(tenantId: string, brandId: string) {
  const brand = await getPrisma().brandWorkspace.findFirst({
    where: tenantWhere(tenantId, { id: brandId, archivedAt: null }),
    select: { id: true },
  });
  if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
}

/**
 * Content loop phase 3 — which products, formats, platforms and pillars beat the brand's own
 * average over the last N days of published post metrics.
 */
export class PerformanceAttributionService {
  async performance(
    tenantId: string,
    brandId: string,
    q: { groupBy?: string; days?: string | number },
    now: Date = new Date(),
  ) {
    await assertBrand(tenantId, brandId);
    const groupBy: PerformanceGroupBy = parsePerformanceGroupBy(q.groupBy);
    const days = clampPerformanceDays(q.days);
    const from = new Date(now.getTime() - days * DAY_MS);
    const rows = await loadBrandPerformanceRows({ tenantId, brandId, from, to: now });
    const prisma = getPrisma();
    const productIds = [
      ...new Set(rows.map((r) => r.brandProductId).filter((x): x is string => Boolean(x))),
    ];
    const pillarKeys = [
      ...new Set(rows.map((r) => r.pillarKey).filter((x): x is string => Boolean(x))),
    ];
    const [products, pillars, coverageRows] = await Promise.all([
      productIds.length
        ? prisma.brandProduct.findMany({
            where: { tenantId, brandId, id: { in: productIds } },
            select: {
              id: true,
              name: true,
              currentSnapshot: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
      pillarKeys.length
        ? prisma.strategyContentPillar.findMany({
            where: { tenantId, brandId, key: { in: pillarKeys } },
            orderBy: { createdAt: 'desc' },
            select: { key: true, nameEn: true, nameAr: true },
          })
        : Promise.resolve([]),
      // Insights coverage: is every published post in the window still getting metrics?
      prisma.contentPublishTarget
        .findMany({
          where: {
            tenantId,
            publishState: 'PUBLISHED',
            publishedAt: { gte: from, lte: now },
            contentItem: { brandId },
          },
          select: { insightsStatus: true, nextInsightsAt: true, lastInsightsAt: true },
          take: 5000,
        })
        .catch(() => []),
    ]);
    const productNames = new Map(products.map((p) => [p.id, p.currentSnapshot?.name || p.name]));
    const pillarNames = new Map<string, { en: string; ar: string }>();
    for (const p of pillars) {
      if (!pillarNames.has(p.key)) pillarNames.set(p.key, { en: p.nameEn, ar: p.nameAr });
    }
    const result = computePerformanceAttribution({
      rows,
      groupBy,
      productNames,
      pillarLabels: new Map([...pillarNames].map(([k, v]) => [k, v.en || v.ar || k])),
      topCombos: 5,
    });
    return {
      data: {
        brand_id: brandId,
        group_by: groupBy,
        days,
        from: from.toISOString(),
        to: now.toISOString(),
        baseline: {
          total_posts: result.baseline.totalPosts,
          total_reach: result.baseline.totalReach,
          total_impressions: result.baseline.totalImpressions,
          total_engagements: result.baseline.totalEngagements,
          total_views: result.baseline.totalViews,
          avg_reach: result.baseline.avgReach,
          avg_engagement_rate: result.baseline.avgEngagementRate,
        },
        groups: result.groups.map((g) => {
          const pillar = groupBy === 'pillar' ? pillarNames.get(g.key) : undefined;
          return {
            key: g.key,
            label: g.label,
            label_ar: pillar?.ar || null,
            label_en: pillar?.en || null,
            posts_count: g.postsCount,
            total_reach: g.totalReach,
            total_impressions: g.totalImpressions,
            total_engagements: g.totalEngagements,
            total_views: g.totalViews,
            avg_reach: g.avgReach,
            avg_engagement_rate: g.avgEngagementRate,
            vs_brand_avg_pct: g.vsBrandAvgPct,
            best_format: g.bestFormat,
            best_channel: g.bestChannel,
          };
        }),
        top_combos: result.topCombos.map((c) => ({
          product_id: c.productId,
          product_name: c.productName,
          content_type: c.contentType,
          posts_count: c.postsCount,
          avg_engagement_rate: c.avgEngagementRate,
          total_reach: c.totalReach,
          vs_brand_avg_pct: c.vsBrandAvgPct,
        })),
        unattributed_posts: result.unattributedPosts,
        metrics_coverage: summarizeInsightsCoverage(coverageRows, now),
      },
    };
  }
}

export const performanceAttributionService = new PerformanceAttributionService();
