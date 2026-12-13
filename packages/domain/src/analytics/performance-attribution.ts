/**
 * Content loop phase 3 — performance attribution. Pure aggregation over published post metrics:
 * which products, formats, platforms and pillars beat the brand's own average. No AI; every
 * number here comes from measured insights.
 */

export type PerformanceGroupBy = 'product' | 'format' | 'platform' | 'pillar';

export const PERFORMANCE_GROUP_BYS: readonly PerformanceGroupBy[] = [
  'product',
  'format',
  'platform',
  'pillar',
];

export const CONTENT_FORMATS = ['REEL', 'CAROUSEL', 'POST', 'STORY', 'STATIC'] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

export function normalizeContentFormat(raw: string | null | undefined): ContentFormat | null {
  const v = (raw ?? '').trim().toUpperCase();
  return (CONTENT_FORMATS as readonly string[]).includes(v) ? (v as ContentFormat) : null;
}

export function parsePerformanceGroupBy(raw: unknown): PerformanceGroupBy {
  return typeof raw === 'string' && (PERFORMANCE_GROUP_BYS as readonly string[]).includes(raw)
    ? (raw as PerformanceGroupBy)
    : 'product';
}

/** Days of history for the performance view, clamped to 7–90 (default 30). */
export function clampPerformanceDays(raw: unknown): number {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : (raw as number);
  if (typeof n !== 'number' || !Number.isFinite(n)) return 30;
  return Math.min(90, Math.max(7, Math.round(n)));
}

export type PerformanceMetricRow = {
  brandProductId?: string | null;
  contentType?: string | null;
  channel?: string | null;
  pillarKey?: string | null;
  impressions?: number | null;
  reach?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  views?: number | null;
  /** Fraction (0.05 = 5%). Recomputed from counts when missing. */
  engagementRate?: number | null;
};

export type PerformanceBaseline = {
  totalPosts: number;
  totalReach: number;
  totalImpressions: number;
  totalEngagements: number;
  totalViews: number;
  avgReach: number;
  /** Fraction; null when no post had a reach/impressions denominator. */
  avgEngagementRate: number | null;
};

export type PerformanceGroup = {
  key: string;
  label: string;
  postsCount: number;
  totalReach: number;
  totalImpressions: number;
  totalEngagements: number;
  totalViews: number;
  avgReach: number;
  avgEngagementRate: number | null;
  /** % above (+) or below (−) the brand average (engagement rate, else reach). */
  vsBrandAvgPct: number | null;
  bestFormat: ContentFormat | null;
  bestChannel: string | null;
};

export type ProductFormatCombo = {
  productId: string;
  productName: string;
  contentType: ContentFormat;
  postsCount: number;
  avgEngagementRate: number | null;
  totalReach: number;
  vsBrandAvgPct: number | null;
};

export type PerformanceAttribution = {
  baseline: PerformanceBaseline;
  groupBy: PerformanceGroupBy;
  groups: PerformanceGroup[];
  topCombos: ProductFormatCombo[];
  /** Posts that carry no key for this grouping (e.g. no product linked). */
  unattributedPosts: number;
};

type Agg = {
  posts: number;
  reach: number;
  impressions: number;
  engagements: number;
  views: number;
  erSum: number;
  erCount: number;
};

const n0 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function rowEngagements(row: PerformanceMetricRow): number {
  return n0(row.likes) + n0(row.comments) + n0(row.shares);
}

/** Engagement rate (fraction) of one post; null without a reach/impressions denominator. */
export function rowEngagementRate(row: PerformanceMetricRow): number | null {
  if (typeof row.engagementRate === 'number' && Number.isFinite(row.engagementRate)) {
    return row.engagementRate;
  }
  const denom = Math.max(n0(row.reach), n0(row.impressions));
  if (denom <= 0) return null;
  return rowEngagements(row) / denom;
}

function emptyAgg(): Agg {
  return { posts: 0, reach: 0, impressions: 0, engagements: 0, views: 0, erSum: 0, erCount: 0 };
}

function addRow(agg: Agg, row: PerformanceMetricRow): void {
  agg.posts += 1;
  agg.reach += n0(row.reach);
  agg.impressions += n0(row.impressions);
  agg.engagements += rowEngagements(row);
  agg.views += n0(row.views);
  const er = rowEngagementRate(row);
  if (er != null) {
    agg.erSum += er;
    agg.erCount += 1;
  }
}

const avgEr = (a: Agg) => (a.erCount ? a.erSum / a.erCount : null);
const avgReach = (a: Agg) => (a.posts ? a.reach / a.posts : 0);
const round4 = (v: number | null) => (v == null ? null : Math.round(v * 10000) / 10000);
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Relative lift vs the brand average, in whole percent. Uses engagement rate when both sides
 * have it, else average reach. Null when the brand average is zero/unknown.
 */
export function vsBrandAvgPct(
  group: { avgEngagementRate: number | null; avgReach: number },
  baseline: { avgEngagementRate: number | null; avgReach: number },
): number | null {
  if (
    group.avgEngagementRate != null &&
    baseline.avgEngagementRate != null &&
    baseline.avgEngagementRate > 0
  ) {
    return Math.round((group.avgEngagementRate / baseline.avgEngagementRate - 1) * 100);
  }
  if (baseline.avgReach > 0) return Math.round((group.avgReach / baseline.avgReach - 1) * 100);
  return null;
}

/** Performance score used to rank sub-groups: engagement rate first, then reach. */
function better(a: Agg, b: Agg): number {
  const ea = avgEr(a);
  const eb = avgEr(b);
  if (ea != null && eb != null && ea !== eb) return eb - ea;
  if (ea != null && eb == null) return -1;
  if (ea == null && eb != null) return 1;
  return avgReach(b) - avgReach(a) || b.posts - a.posts;
}

function bestKey(map: Map<string, Agg> | undefined): string | null {
  if (!map || !map.size) return null;
  return [...map.entries()].sort((a, b) => better(a[1], b[1]) || a[0].localeCompare(b[0]))[0]![0];
}

export function computeBaseline(rows: readonly PerformanceMetricRow[]): PerformanceBaseline {
  const agg = emptyAgg();
  for (const row of rows) addRow(agg, row);
  return {
    totalPosts: agg.posts,
    totalReach: agg.reach,
    totalImpressions: agg.impressions,
    totalEngagements: agg.engagements,
    totalViews: agg.views,
    avgReach: round1(avgReach(agg)),
    avgEngagementRate: round4(avgEr(agg)),
  };
}

function normalizeChannel(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  return v || null;
}

function groupKey(row: PerformanceMetricRow, groupBy: PerformanceGroupBy): string | null {
  switch (groupBy) {
    case 'product':
      return row.brandProductId?.trim() || null;
    case 'format':
      return normalizeContentFormat(row.contentType);
    case 'platform':
      return normalizeChannel(row.channel);
    case 'pillar':
      return row.pillarKey?.trim() || null;
  }
}

export type PerformanceAttributionInput = {
  rows: readonly PerformanceMetricRow[];
  groupBy: PerformanceGroupBy;
  /** brandProductId → display name. */
  productNames?: ReadonlyMap<string, string> | Record<string, string>;
  /** pillarKey → display name. */
  pillarLabels?: ReadonlyMap<string, string> | Record<string, string>;
  /** Max winning product × format combos returned (default 5). */
  topCombos?: number;
};

function lookup(
  source: ReadonlyMap<string, string> | Record<string, string> | undefined,
  key: string,
): string | undefined {
  if (!source) return undefined;
  if (source instanceof Map) return source.get(key);
  return (source as Record<string, string>)[key];
}

export function computePerformanceAttribution(
  input: PerformanceAttributionInput,
): PerformanceAttribution {
  const baseline = computeBaseline(input.rows);
  const groups = new Map<string, Agg>();
  const formats = new Map<string, Map<string, Agg>>();
  const channels = new Map<string, Map<string, Agg>>();
  const combos = new Map<string, { productId: string; format: ContentFormat; agg: Agg }>();
  let unattributed = 0;

  for (const row of input.rows) {
    const format = normalizeContentFormat(row.contentType);
    const channel = normalizeChannel(row.channel);
    const productId = row.brandProductId?.trim() || null;
    if (productId && format) {
      const comboKey = productId + '|' + format;
      const combo = combos.get(comboKey) ?? { productId, format, agg: emptyAgg() };
      addRow(combo.agg, row);
      combos.set(comboKey, combo);
    }
    const key = groupKey(row, input.groupBy);
    if (!key) {
      unattributed += 1;
      continue;
    }
    const agg = groups.get(key) ?? emptyAgg();
    addRow(agg, row);
    groups.set(key, agg);
    if (format) {
      const byFormat = formats.get(key) ?? new Map<string, Agg>();
      const fa = byFormat.get(format) ?? emptyAgg();
      addRow(fa, row);
      byFormat.set(format, fa);
      formats.set(key, byFormat);
    }
    if (channel) {
      const byChannel = channels.get(key) ?? new Map<string, Agg>();
      const ca = byChannel.get(channel) ?? emptyAgg();
      addRow(ca, row);
      byChannel.set(channel, ca);
      channels.set(key, byChannel);
    }
  }

  const labelFor = (key: string): string => {
    if (input.groupBy === 'product') return lookup(input.productNames, key) ?? key;
    if (input.groupBy === 'pillar') return lookup(input.pillarLabels, key) ?? key;
    return key;
  };

  const outGroups: PerformanceGroup[] = [...groups.entries()]
    .map(([key, agg]) => {
      const summary = { avgEngagementRate: avgEr(agg), avgReach: avgReach(agg) };
      return {
        key,
        label: labelFor(key),
        postsCount: agg.posts,
        totalReach: agg.reach,
        totalImpressions: agg.impressions,
        totalEngagements: agg.engagements,
        totalViews: agg.views,
        avgReach: round1(summary.avgReach),
        avgEngagementRate: round4(summary.avgEngagementRate),
        vsBrandAvgPct: vsBrandAvgPct(summary, baseline),
        bestFormat: normalizeContentFormat(bestKey(formats.get(key))),
        bestChannel: bestKey(channels.get(key)),
        _agg: agg,
      };
    })
    .sort((a, b) => better(a._agg, b._agg) || a.key.localeCompare(b.key))
    .map(({ _agg: _ignored, ...g }) => g);

  const topCombos: ProductFormatCombo[] = [...combos.values()]
    .sort(
      (a, b) =>
        better(a.agg, b.agg) || (a.productId + a.format).localeCompare(b.productId + b.format),
    )
    .map(({ productId, format, agg }) => {
      const summary = { avgEngagementRate: avgEr(agg), avgReach: avgReach(agg) };
      return {
        productId,
        productName: lookup(input.productNames, productId) ?? productId,
        contentType: format,
        postsCount: agg.posts,
        avgEngagementRate: round4(summary.avgEngagementRate),
        totalReach: agg.reach,
        vsBrandAvgPct: vsBrandAvgPct(summary, baseline),
      };
    })
    // Winners only: at or above the brand average when it is known.
    .filter((c) => c.vsBrandAvgPct == null || c.vsBrandAvgPct >= 0)
    .slice(0, Math.max(0, input.topCombos ?? 5));

  return {
    baseline,
    groupBy: input.groupBy,
    groups: outGroups,
    topCombos,
    unattributedPosts: unattributed,
  };
}

/** Per-product summary consumed by weekly pick scoring (feedback loop). */
export type ProductPerformanceSummary = {
  postsCount: number;
  avgEngagementRate: number | null;
  avgReach: number;
  vsBrandAvgPct: number | null;
  bestFormat: ContentFormat | null;
  /** Posts of this product that landed well below the brand average (≥30% under). */
  underperformingPosts: number;
  /** Phase 1: mean D7 normalized score (100 = typical); absent for raw-metric summaries. */
  avgScore?: number | null;
};

export const UNDERPERFORMING_POST_RATIO = 0.7;

/**
 * Per-product performance + brand-wide best format, from the same rows the analytics view uses.
 * brandBestFormat is null until at least one format has data.
 */
export function productPerformanceSummaries(rows: readonly PerformanceMetricRow[]): {
  byProduct: Record<string, ProductPerformanceSummary>;
  brandBestFormat: ContentFormat | null;
  baseline: PerformanceBaseline;
} {
  const attribution = computePerformanceAttribution({ rows, groupBy: 'product', topCombos: 0 });
  const formats = computePerformanceAttribution({ rows, groupBy: 'format', topCombos: 0 });
  const baseline = attribution.baseline;
  const under = new Map<string, number>();
  for (const row of rows) {
    const id = row.brandProductId?.trim();
    if (!id) continue;
    const er = rowEngagementRate(row);
    const below =
      er != null && baseline.avgEngagementRate != null && baseline.avgEngagementRate > 0
        ? er < baseline.avgEngagementRate * UNDERPERFORMING_POST_RATIO
        : baseline.avgReach > 0 && n0(row.reach) < baseline.avgReach * UNDERPERFORMING_POST_RATIO;
    if (below) under.set(id, (under.get(id) ?? 0) + 1);
  }
  const byProduct: Record<string, ProductPerformanceSummary> = {};
  for (const g of attribution.groups) {
    byProduct[g.key] = {
      postsCount: g.postsCount,
      avgEngagementRate: g.avgEngagementRate,
      avgReach: g.avgReach,
      vsBrandAvgPct: g.vsBrandAvgPct,
      bestFormat: g.bestFormat,
      underperformingPosts: under.get(g.key) ?? 0,
    };
  }
  return {
    byProduct,
    brandBestFormat: normalizeContentFormat(formats.groups[0]?.key ?? null),
    baseline,
  };
}
