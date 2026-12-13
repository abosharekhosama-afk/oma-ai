import {
  discriminativeTrendTopics,
  foldTrendText,
  productTrendTokens,
  type StoreTrendSignal,
} from './trend-signals';
import { risingClustersForProduct, type ClusterLike } from '../listening/topics';
import { risingTrendsForProduct, type TrendLike } from '../listening/trends';
import {
  normalizeContentFormat,
  type ContentFormat,
  type ProductPerformanceSummary,
} from '../analytics/performance-attribution';

/**
 * Deterministic "products of the week" (content loop phase 1). No AI calls: a pure score over
 * scan facts (media, discount, stock, freshness, richness) plus optional Search Console demand,
 * store merchandising signals (bestseller/trending/featured) and market topics from competitor
 * and social-listening posts (phase 2).
 * The weekly plan prefers these picks; humans can pin, swap, or dismiss any of them.
 */

export const DEFAULT_WEEKLY_PICK_COUNT = 7;
export const MIN_WEEKLY_PICK_COUNT = 5;
export const MAX_WEEKLY_PICK_COUNT = 10;
/** A product featured in a plan within this window is penalized (keeps the feed varied). */
export const WEEKLY_PICK_FRESHNESS_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export type WeeklyPickReasonCode =
  | 'has_media'
  | 'rich_media'
  | 'no_media'
  | 'discount'
  | 'in_stock'
  | 'out_of_stock'
  | 'fresh_not_recently_featured'
  | 'recently_featured'
  | 'rich_details'
  | 'search_signal'
  | 'new_arrival'
  | 'store_trending'
  | 'market_trend'
  | 'audience_demand'
  | 'trend_rising'
  | 'high_performance'
  | 'low_performance_cooldown'
  | 'pinned';

/** Lift over the brand average (engagement rate, else reach) that earns high_performance. */
export const HIGH_PERFORMANCE_MIN_PCT = 15;
/** Below-average posts needed (and a negative lift) before the cooldown penalty applies. */
export const LOW_PERFORMANCE_MIN_POSTS = 2;
export const LOW_PERFORMANCE_MAX_PCT = -15;

export type WeeklyPickReason = {
  code: WeeklyPickReasonCode;
  /** Points this reason added (negative = penalty). */
  weight: number;
  label: { en: string; ar: string };
  /** Machine detail, e.g. discount percent or matched queries. */
  detail?: string;
};

export type WeeklyPickCandidate = {
  brandProductId: string;
  discoveredProductId?: string | null;
  name: string;
  kind?: 'PRODUCT' | 'SERVICE' | string;
  description?: string | null;
  category?: string | null;
  priceAmount?: string | null;
  compareAtPrice?: string | null;
  availability?: string | null;
  /** Usable product media (approved or scan-imported). */
  mediaCount: number;
  lastFeaturedAt?: Date | string | null;
  firstSeenAt?: Date | string | null;
  /** Store merchandising signals from the scan (bestseller, trending, featured …). */
  storeTrendSignals?: ReadonlyArray<StoreTrendSignal | string>;
};

export type WeeklyScoreContext = {
  now: Date;
  searchQueries?: string[];
  /** Trending topic tokens from recent competitor / listening posts. */
  trendTopics?: string[];
  /** Phase 3: measured performance of recent posts per brandProductId. */
  performanceByProduct?: Readonly<Record<string, ProductPerformanceSummary>>;
  /** Phase 3: brand-wide best-performing format (fallback recommendation). */
  brandBestFormat?: string | null;
  /** Weekly listening clusters (topics / questions): a rising one matching the product boosts it. */
  audienceClusters?: ReadonlyArray<ClusterLike>;
  /** Google Trends interest per category/keyword: a rising one matching the product boosts it. */
  categoryTrends?: ReadonlyArray<TrendLike>;
};

/** Performance inputs threaded through ranking / selection (phase 3 feedback loop). */
export type WeeklyPerformanceInput = {
  performanceByProduct?: Readonly<Record<string, ProductPerformanceSummary>>;
  brandBestFormat?: string | null;
  audienceClusters?: ReadonlyArray<ClusterLike>;
  categoryTrends?: ReadonlyArray<TrendLike>;
};

const FORMAT_LABELS: Record<ContentFormat, { en: string; ar: string }> = {
  REEL: { en: 'Reel', ar: 'ريل' },
  CAROUSEL: { en: 'Carousel', ar: 'كاروسيل' },
  POST: { en: 'Post', ar: 'منشور' },
  STORY: { en: 'Story', ar: 'ستوري' },
  STATIC: { en: 'Static image', ar: 'صورة ثابتة' },
};

/** Product's best format when it has data, else the brand's best format, else null. */
export function recommendedFormatFor(
  performance: ProductPerformanceSummary | null | undefined,
  brandBestFormat?: string | null,
): ContentFormat | null {
  return (
    normalizeContentFormat(performance?.bestFormat ?? null) ??
    normalizeContentFormat(brandBestFormat ?? null)
  );
}

const STORE_SIGNAL_LABELS: Record<string, { en: string; ar: string }> = {
  bestseller: { en: 'best seller', ar: 'الأكثر مبيعًا' },
  trending: { en: 'trending', ar: 'رائج' },
  featured: { en: 'featured', ar: 'مميّز' },
  popular: { en: 'popular', ar: 'الأكثر طلبًا' },
  top_rated: { en: 'top rated', ar: 'الأعلى تقييمًا' },
  hot: { en: 'hot', ar: 'مطلوب بقوة' },
};

export type ScoredWeeklyCandidate = {
  brandProductId: string;
  discoveredProductId: string | null;
  score: number;
  reasons: WeeklyPickReason[];
  /** Best format to post this product in (phase 3); null without performance data. */
  recommendedFormat: ContentFormat | null;
};

export type WeeklyPickSelection = ScoredWeeklyCandidate & { pinned: boolean; rank: number };

/** Monday 00:00 UTC of the week containing date. */
export function weekStartUtc(date: Date = new Date()): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const offset = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - offset);
  return d;
}

/** Parses a user/query week value (YYYY-MM-DD or ISO) into its Monday; null when invalid. */
export function parseWeekStart(raw: string | null | undefined): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const d = new Date(raw.trim());
  if (Number.isNaN(d.getTime())) return null;
  return weekStartUtc(d);
}

export function clampWeeklyPickCount(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n)) return DEFAULT_WEEKLY_PICK_COUNT;
  return Math.min(MAX_WEEKLY_PICK_COUNT, Math.max(MIN_WEEKLY_PICK_COUNT, Math.round(n)));
}

/** Store price strings like "1,299.00", "SAR 49" or "٤٩٫٥٠" → number. */
export function parsePriceNumber(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const western = String(raw)
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/٫/g, '.')
    .replace(/[٬,\s]/g, '');
  const m = /-?\d+(?:\.\d+)?/.exec(western);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function discountPercent(
  priceAmount: string | null | undefined,
  compareAtPrice: string | null | undefined,
): number | null {
  const price = parsePriceNumber(priceAmount);
  const compare = parsePriceNumber(compareAtPrice);
  if (price == null || compare == null || compare <= price) return null;
  return Math.round(((compare - price) / compare) * 100);
}

export type StockState = 'in_stock' | 'out_of_stock' | 'unknown';

export function stockState(availability: string | null | undefined): StockState {
  const raw = (availability ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  if (!raw) return 'unknown';
  if (
    raw.includes('outofstock') ||
    raw.includes('soldout') ||
    raw.includes('discontinued') ||
    raw.includes('unavailable') ||
    raw.includes('نفد') ||
    raw.includes('غيرمتوفر')
  ) {
    return 'out_of_stock';
  }
  if (
    raw.includes('instock') ||
    raw.includes('available') ||
    raw.includes('preorder') ||
    raw.includes('متوفر') ||
    raw === 'true'
  ) {
    return 'in_stock';
  }
  return 'unknown';
}

const AR_DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

/** Lowercased word tokens (Arabic diacritics/alef forms folded), length ≥ 3. */
export function searchTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const folded = text
    .toLowerCase()
    .replace(AR_DIACRITICS, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
  return [...new Set(folded.match(/[\p{L}\p{N}]+/gu) ?? [])].filter((t) => t.length >= 3);
}

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

function reason(
  code: WeeklyPickReasonCode,
  weight: number,
  en: string,
  ar: string,
  detail?: string,
): WeeklyPickReason {
  return { code, weight, label: { en, ar }, ...(detail ? { detail } : {}) };
}

/** Pure score of one candidate; reasons explain every point added or removed. */
export function scoreWeeklyCandidate(
  candidate: WeeklyPickCandidate,
  ctx: WeeklyScoreContext,
): ScoredWeeklyCandidate {
  const reasons: WeeklyPickReason[] = [];

  if (candidate.mediaCount > 0) {
    reasons.push(
      reason('has_media', 25, 'Has product photos ready to post', 'لديه صور منتج جاهزة للنشر'),
    );
    if (candidate.mediaCount >= 3) {
      reasons.push(
        reason(
          'rich_media',
          5,
          'Several photos (carousel-ready)',
          'عدة صور (مناسب لمنشور كاروسيل)',
          String(candidate.mediaCount),
        ),
      );
    }
  } else {
    reasons.push(reason('no_media', -10, 'No product photos yet', 'لا توجد صور للمنتج بعد'));
  }

  const pct = discountPercent(candidate.priceAmount, candidate.compareAtPrice);
  if (pct != null && pct >= 5) {
    reasons.push(
      reason(
        'discount',
        15 + Math.min(15, Math.round(pct / 2)),
        `On sale (−${pct}%)`,
        `عليه خصم (−${pct}%)`,
        String(pct),
      ),
    );
  }

  const stock = stockState(candidate.availability);
  if (stock === 'in_stock') {
    reasons.push(reason('in_stock', 10, 'In stock', 'متوفر في المخزون'));
  } else if (stock === 'out_of_stock') {
    reasons.push(
      reason('out_of_stock', -40, 'Out of stock — avoid promoting', 'غير متوفر — تجنّب الترويج له'),
    );
  }

  const featured = toTime(candidate.lastFeaturedAt);
  const sinceDays = featured != null ? (ctx.now.getTime() - featured) / DAY_MS : null;
  if (sinceDays != null && sinceDays < WEEKLY_PICK_FRESHNESS_DAYS) {
    reasons.push(
      reason(
        'recently_featured',
        -30,
        'Featured in a plan in the last 2 weeks',
        'ظهر في خطة خلال آخر أسبوعين',
        String(Math.max(0, Math.floor(sinceDays))),
      ),
    );
  } else {
    reasons.push(
      reason(
        'fresh_not_recently_featured',
        featured == null ? 10 : 5,
        featured == null ? 'Never featured yet' : 'Not featured recently',
        featured == null ? 'لم يُعرض في أي خطة بعد' : 'لم يُعرض مؤخرًا',
      ),
    );
  }

  let richness = 0;
  if ((candidate.description ?? '').trim().length >= 40) richness += 5;
  if ((candidate.category ?? '').trim()) richness += 3;
  if (parsePriceNumber(candidate.priceAmount) != null) richness += 4;
  if (richness > 0) {
    reasons.push(
      reason(
        'rich_details',
        richness,
        'Complete details (description, category, price)',
        'تفاصيل مكتملة (وصف، فئة، سعر)',
      ),
    );
  }

  const queries = (ctx.searchQueries ?? []).filter(Boolean);
  if (queries.length) {
    const productTokens = new Set([
      ...searchTokens(candidate.name),
      ...searchTokens(candidate.category),
    ]);
    const matched = queries.filter((q) => searchTokens(q).some((t) => productTokens.has(t)));
    if (matched.length) {
      reasons.push(
        reason(
          'search_signal',
          Math.min(20, 8 * matched.length),
          'Matches what people search for (Search Console)',
          'يطابق ما يبحث عنه الناس (Search Console)',
          matched.slice(0, 3).join(' | '),
        ),
      );
    }
  }

  const storeSignals = [...new Set(candidate.storeTrendSignals ?? [])].filter(
    (s) => STORE_SIGNAL_LABELS[s],
  );
  if (storeSignals.length) {
    const en = storeSignals.map((s) => STORE_SIGNAL_LABELS[s]!.en).join(', ');
    const ar = storeSignals.map((s) => STORE_SIGNAL_LABELS[s]!.ar).join('، ');
    reasons.push(
      reason(
        'store_trending',
        Math.min(24, 14 + 5 * (storeSignals.length - 1)),
        `Store marks it as ${en}`,
        `المتجر يصنّفه: ${ar}`,
        storeSignals.join(' | '),
      ),
    );
  }

  const topics = (ctx.trendTopics ?? []).map((t) => foldTrendText(t)).filter(Boolean);
  if (topics.length) {
    const tokens = productTrendTokens(candidate);
    const strong = topics.filter((t) => tokens.strong.has(t));
    const weak = topics.filter((t) => !tokens.strong.has(t) && tokens.weak.has(t));
    // Name/category matches count fully; description-only matches need two distinct topics.
    const matched = strong.length ? [...strong, ...weak] : weak.length >= 2 ? weak : [];
    if (matched.length) {
      reasons.push(
        reason(
          'market_trend',
          Math.min(20, 8 + 4 * strong.length + 2 * weak.length),
          'Matches topics trending with competitors / social listening',
          'يطابق مواضيع رائجة عند المنافسين / الرصد الاجتماعي',
          matched.slice(0, 4).join(' | '),
        ),
      );
    }
  }

  const rising = risingClustersForProduct(ctx.audienceClusters ?? [], {
    name: candidate.name,
    category: candidate.category,
  });
  if (rising.length) {
    const labels = rising.slice(0, 2).map((c) => c.label);
    reasons.push(
      reason(
        'audience_demand',
        Math.min(
          18,
          8 + 4 * Math.min(2, rising.length) + (rising.some((c) => c.kind === 'QUESTION') ? 2 : 0),
        ),
        'Your audience is talking about it more this week (listening)',
        'جمهورك يتحدث عنه أكثر هذا الأسبوع (الرصد الاجتماعي)',
        labels.join(' | '),
      ),
    );
  }

  const risingTrends = risingTrendsForProduct(ctx.categoryTrends ?? [], {
    name: candidate.name,
    category: candidate.category,
  });
  if (risingTrends.length) {
    const best = risingTrends[0]!;
    reasons.push(
      reason(
        'trend_rising',
        Math.min(
          16,
          8 + 3 * best.match + Math.min(2, Math.floor(Math.max(0, best.trend.changePct ?? 0) / 50)),
        ),
        'Search interest in its category is rising (Google Trends)',
        'الاهتمام بالبحث عن فئته في ارتفاع (Google Trends)',
        best.trend.term + (best.trend.changePct != null ? ' | +' + best.trend.changePct + '%' : ''),
      ),
    );
  }

  const perf = ctx.performanceByProduct?.[candidate.brandProductId];
  const recommendedFormat = recommendedFormatFor(perf, ctx.brandBestFormat);
  if (perf && perf.postsCount > 0 && perf.vsBrandAvgPct != null) {
    const lift = perf.vsBrandAvgPct;
    const fmt = perf.bestFormat ? FORMAT_LABELS[perf.bestFormat] : null;
    // Phase 1: when the summary comes from D7 normalized scores, say so (100 = typical post).
    const scored = typeof perf.avgScore === 'number';
    if (lift >= HIGH_PERFORMANCE_MIN_PCT) {
      reasons.push(
        reason(
          'high_performance',
          Math.min(25, 10 + Math.round(lift / 5)),
          (scored
            ? 'Recent posts scored ' + perf.avgScore + ' at 7 days vs a typical 100 (+'
            : 'Recent posts beat your average (+') +
            lift +
            '%' +
            (fmt ? ', best as ' + fmt.en : '') +
            ')',
          (scored
            ? 'سجّلت منشوراته الأخيرة ' + perf.avgScore + ' بعد 7 أيام مقابل 100 للمنشور المعتاد (+'
            : 'منشوراته الأخيرة تفوقت على متوسطك (+') +
            lift +
            '%' +
            (fmt ? '، الأفضل كـ' + fmt.ar : '') +
            ')',
          (scored ? 'D7 ' + perf.avgScore + ' | ' : '') +
            '+' +
            lift +
            '%' +
            (perf.bestFormat ? ' | ' + perf.bestFormat : ''),
        ),
      );
    } else if (
      perf.underperformingPosts >= LOW_PERFORMANCE_MIN_POSTS &&
      lift <= LOW_PERFORMANCE_MAX_PCT
    ) {
      reasons.push(
        reason(
          'low_performance_cooldown',
          -15,
          (scored
            ? 'Recent posts scored ' + perf.avgScore + ' at 7 days (typical 100, '
            : 'Recent posts underperformed (') +
            lift +
            '%) — try a fresh angle or swap',
          (scored
            ? 'سجّلت منشوراته الأخيرة ' + perf.avgScore + ' بعد 7 أيام (المعتاد 100، '
            : 'منشوراته الأخيرة أقل من المتوسط (') +
            lift +
            '%) — جرّب زاوية جديدة أو استبدله',
          (scored ? 'D7 ' + perf.avgScore + ' | ' : '') + lift + '% | ' + perf.underperformingPosts,
        ),
      );
    }
  }

  const firstSeen = toTime(candidate.firstSeenAt);
  if (firstSeen != null && (ctx.now.getTime() - firstSeen) / DAY_MS < WEEKLY_PICK_FRESHNESS_DAYS) {
    reasons.push(reason('new_arrival', 5, 'New in the catalog', 'جديد في الكتالوج'));
  }

  const score = Math.round(reasons.reduce((sum, r) => sum + r.weight, 0) * 10) / 10;
  return {
    brandProductId: candidate.brandProductId,
    discoveredProductId: candidate.discoveredProductId ?? null,
    score,
    reasons,
    recommendedFormat,
  };
}

function isOutOfStock(r: ScoredWeeklyCandidate): boolean {
  return r.reasons.some((x) => x.code === 'out_of_stock');
}

/** Scores every product candidate (services excluded), best first, deterministic order. */
export function rankWeeklyCandidates(
  input: {
    candidates: WeeklyPickCandidate[];
    now?: Date;
    searchQueries?: string[];
    trendTopics?: string[];
  } & WeeklyPerformanceInput,
): ScoredWeeklyCandidate[] {
  const now = input.now ?? new Date();
  const products = input.candidates.filter((c) => (c.kind ?? 'PRODUCT') !== 'SERVICE');
  const names = new Map(products.map((c) => [c.brandProductId, c.name]));
  const trendTopics = discriminativeTrendTopics(input.trendTopics ?? [], products);
  return products
    .map((c) =>
      scoreWeeklyCandidate(c, {
        now,
        searchQueries: input.searchQueries,
        trendTopics,
        performanceByProduct: input.performanceByProduct,
        brandBestFormat: input.brandBestFormat,
        audienceClusters: input.audienceClusters,
        categoryTrends: input.categoryTrends,
      }),
    )
    .sort(
      (a, b) =>
        b.score - a.score ||
        (names.get(a.brandProductId) ?? '').localeCompare(names.get(b.brandProductId) ?? '') ||
        a.brandProductId.localeCompare(b.brandProductId),
    );
}

/**
 * Picks the week's products: pinned ones first (always kept, even beyond count), then the best
 * scored. Excluded ids (dismissed / swapped out) are skipped. Out-of-stock items are only used
 * when nothing else is left.
 */
export function selectWeeklyPicks(
  input: {
    candidates: WeeklyPickCandidate[];
    now?: Date;
    count?: number;
    pinnedIds?: string[];
    excludedIds?: string[];
    searchQueries?: string[];
    trendTopics?: string[];
  } & WeeklyPerformanceInput,
): WeeklyPickSelection[] {
  const count = clampWeeklyPickCount(input.count ?? DEFAULT_WEEKLY_PICK_COUNT);
  const ranked = rankWeeklyCandidates(input);
  const byId = new Map(ranked.map((r) => [r.brandProductId, r]));
  const excluded = new Set(input.excludedIds ?? []);
  const out: WeeklyPickSelection[] = [];
  const taken = new Set<string>();
  for (const id of input.pinnedIds ?? []) {
    const scored = byId.get(id);
    if (!scored || taken.has(id)) continue;
    taken.add(id);
    out.push({
      ...scored,
      reasons: [reason('pinned', 0, 'Pinned by your team', 'مثبّت من فريقك'), ...scored.reasons],
      pinned: true,
      rank: 0,
    });
  }
  const pool = ranked.filter(
    (r) => !taken.has(r.brandProductId) && !excluded.has(r.brandProductId),
  );
  const ordered = [...pool.filter((r) => !isOutOfStock(r)), ...pool.filter(isOutOfStock)];
  for (const scored of ordered) {
    if (out.length >= count) break;
    taken.add(scored.brandProductId);
    out.push({ ...scored, pinned: false, rank: 0 });
  }
  return out.map((pick, index) => ({ ...pick, rank: index + 1 }));
}

/**
 * Best replacement for a swap: the highest-scored candidate that is not already picked and
 * not excluded (in-stock first). Returns null when nothing is left.
 */
export function nextWeeklyAlternative(
  input: {
    candidates: WeeklyPickCandidate[];
    now?: Date;
    currentIds: string[];
    excludedIds?: string[];
    searchQueries?: string[];
    trendTopics?: string[];
  } & WeeklyPerformanceInput,
): ScoredWeeklyCandidate | null {
  const skip = new Set([...input.currentIds, ...(input.excludedIds ?? [])]);
  const ranked = rankWeeklyCandidates(input).filter((r) => !skip.has(r.brandProductId));
  return ranked.find((r) => !isOutOfStock(r)) ?? ranked[0] ?? null;
}

/** Reads stored reasonJson back (tolerant of legacy/partial rows). */
export function parseWeeklyPickReasons(raw: unknown): WeeklyPickReason[] {
  if (!Array.isArray(raw)) return [];
  const out: WeeklyPickReason[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.code !== 'string') continue;
    const label = (r.label ?? {}) as Record<string, unknown>;
    out.push({
      code: r.code as WeeklyPickReasonCode,
      weight: typeof r.weight === 'number' ? r.weight : 0,
      label: {
        en: typeof label.en === 'string' ? label.en : r.code,
        ar: typeof label.ar === 'string' ? label.ar : r.code,
      },
      ...(typeof r.detail === 'string' ? { detail: r.detail } : {}),
    });
  }
  return out;
}
