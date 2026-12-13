/**
 * Phase 1 (close the loop) — D7 normalized post score.
 *
 * Every post is scored from its D7 metric window (falling back to the latest snapshot for
 * posts that are at least 7 days old but were measured before windowed history existed),
 * normalized by account size (followers at publish time, else the latest known count) and by
 * the median of comparable posts (same platform + format; wider groups when too few posts).
 *
 * 100 = a typical post for that platform/format at that account size. 150 = 50% better.
 * Pure functions; no IO.
 */
import {
  normalizeContentFormat,
  rowEngagements,
  type ContentFormat,
  type PerformanceMetricRow,
  type ProductPerformanceSummary,
} from './performance-attribution';

const DAY_MS = 86_400_000;
/** A post needs this many days of age before it can be scored (its D7 window has closed). */
export const D7_SCORE_MIN_AGE_DAYS = 7;
/** Comparable-group size needed before its median is trusted (else widen the group). */
export const SCORE_MEDIAN_MIN_POSTS = 3;
/** Score cap so one viral post cannot dominate group averages. */
export const SCORE_MAX = 500;
/** Posts scoring under this are "underperforming" (weekly picks cooldown). */
export const UNDERPERFORMING_SCORE = 70;
/** Engagement weight in the blended score (rest is reach). */
const ENGAGEMENT_WEIGHT = 0.7;

export type ScoreWindowSource = 'd7' | 'latest';
export type ScoreSizeBasis = 'followers' | 'raw';

export type ScorablePostInput = PerformanceMetricRow & {
  /** Stable id (publish target or snapshot id). */
  id: string;
  publishedAt: Date;
  /** Followers when the post went out (daily account snapshot), else latest; null = unknown. */
  followers?: number | null;
  /** Which metrics this row carries. */
  source: ScoreWindowSource;
  contentItemId?: string | null;
  /** Opening hook / CTA tags of the post (content phase 3); null when untagged. */
  hookType?: string | null;
  ctaType?: string | null;
  /** A/B variant group the post belongs to, with its label. */
  variantGroupId?: string | null;
  variantLabel?: string | null;
};

export type ScoredPost = ScorablePostInput & {
  /** Normalized D7 score (100 = typical); null when nothing comparable could be computed. */
  score: number | null;
  basis: ScoreSizeBasis;
  /** Engagements per 1k followers (or raw engagements when followers are unknown). */
  engagementValue: number;
  reachValue: number | null;
};

const n0 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function median(values: readonly number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/**
 * Followers for a page at a moment: the latest daily snapshot on/before that day, else the
 * earliest snapshot after it (closest real value), else null.
 */
export function followersAt(
  series: ReadonlyArray<{ day: string; followers: number | null }>,
  at: Date,
): number | null {
  const day = at.toISOString().slice(0, 10);
  let before: { day: string; followers: number } | null = null;
  let after: { day: string; followers: number } | null = null;
  for (const s of series) {
    if (s.followers == null || !Number.isFinite(s.followers) || s.followers <= 0) continue;
    if (s.day <= day) {
      if (!before || s.day > before.day) before = { day: s.day, followers: s.followers };
    } else if (!after || s.day < after.day) {
      after = { day: s.day, followers: s.followers };
    }
  }
  return before?.followers ?? after?.followers ?? null;
}

/**
 * Merges D7 history rows with snapshot rows: D7 wins; posts without D7 fall back to the
 * snapshot only when they are old enough (≥ 7 days) — younger posts are not scored yet.
 */
export function selectD7Rows<T extends { id: string; publishedAt: Date }>(input: {
  snapshots: readonly T[];
  d7ById: ReadonlyMap<string, PerformanceMetricRow>;
  now: Date;
}): Array<T & { source: ScoreWindowSource }> {
  const out: Array<T & { source: ScoreWindowSource }> = [];
  for (const s of input.snapshots) {
    const d7 = input.d7ById.get(s.id);
    if (d7) {
      out.push({
        ...s,
        impressions: d7.impressions ?? null,
        reach: d7.reach ?? null,
        likes: d7.likes ?? null,
        comments: d7.comments ?? null,
        shares: d7.shares ?? null,
        views: d7.views ?? null,
        engagementRate: d7.engagementRate ?? null,
        source: 'd7',
      });
      continue;
    }
    const ageDays = (input.now.getTime() - s.publishedAt.getTime()) / DAY_MS;
    if (ageDays >= D7_SCORE_MIN_AGE_DAYS) out.push({ ...s, source: 'latest' });
  }
  return out;
}

function platformOf(row: PerformanceMetricRow): string {
  return (row.channel ?? '').trim().toLowerCase() || 'unknown';
}

function formatOf(row: PerformanceMetricRow): string {
  return normalizeContentFormat(row.contentType) ?? 'OTHER';
}

/** Scores posts against comparable posts (platform+format → platform → all, same size basis). */
export function computeNormalizedScores(posts: readonly ScorablePostInput[]): ScoredPost[] {
  const prepared = posts.map((p) => {
    const followers = n0(p.followers);
    const basis: ScoreSizeBasis = followers > 0 ? 'followers' : 'raw';
    const eng = rowEngagements(p);
    const reach = Math.max(n0(p.reach), 0);
    const hasReach = typeof p.reach === 'number' && p.reach > 0;
    return {
      post: p,
      basis,
      engagementValue: basis === 'followers' ? (eng / followers) * 1000 : eng,
      reachValue: hasReach ? (basis === 'followers' ? (reach / followers) * 1000 : reach) : null,
    };
  });
  const groups = new Map<string, { eng: number[]; reach: number[] }>();
  const push = (key: string, eng: number, reach: number | null) => {
    const g = groups.get(key) ?? { eng: [], reach: [] };
    g.eng.push(eng);
    if (reach != null) g.reach.push(reach);
    groups.set(key, g);
  };
  for (const p of prepared) {
    const platform = platformOf(p.post);
    const format = formatOf(p.post);
    push(p.basis + '|' + platform + '|' + format, p.engagementValue, p.reachValue);
    push(p.basis + '|' + platform, p.engagementValue, p.reachValue);
    push(p.basis, p.engagementValue, p.reachValue);
  }
  const medianFor = (keys: string[], pick: 'eng' | 'reach'): number | null => {
    for (const k of keys) {
      const g = groups.get(k);
      const vals = g?.[pick] ?? [];
      if (vals.length >= SCORE_MEDIAN_MIN_POSTS) return median(vals);
    }
    // Last resort: the widest group even when small.
    const widest = groups.get(keys[keys.length - 1]!)?.[pick] ?? [];
    return median(widest);
  };
  return prepared.map((p) => {
    const platform = platformOf(p.post);
    const format = formatOf(p.post);
    const keys = [p.basis + '|' + platform + '|' + format, p.basis + '|' + platform, p.basis];
    const engMed = medianFor(keys, 'eng');
    const reachMed = medianFor(keys, 'reach');
    const engRatio = engMed != null && engMed > 0 ? p.engagementValue / engMed : null;
    const reachRatio =
      p.reachValue != null && reachMed != null && reachMed > 0 ? p.reachValue / reachMed : null;
    let ratio: number | null = null;
    if (engRatio != null && reachRatio != null) {
      ratio = ENGAGEMENT_WEIGHT * engRatio + (1 - ENGAGEMENT_WEIGHT) * reachRatio;
    } else ratio = engRatio ?? reachRatio;
    const score = ratio == null ? null : Math.min(SCORE_MAX, Math.round(ratio * 1000) / 10);
    return {
      ...p.post,
      score,
      basis: p.basis,
      engagementValue: Math.round(p.engagementValue * 100) / 100,
      reachValue: p.reachValue == null ? null : Math.round(p.reachValue * 100) / 100,
    };
  });
}

export type ScoreGroupBy = 'product' | 'format' | 'platform' | 'pillar';

export type ScoreGroup = {
  key: string;
  posts: number;
  /** Mean normalized score of the group's scored posts. */
  avgScore: number;
  /** avgScore − 100, whole percent (+ = better than a typical comparable post). */
  vsTypicalPct: number;
  underperformingPosts: number;
  bestFormat: ContentFormat | null;
  bestChannel: string | null;
};

function scoreKey(post: ScoredPost, groupBy: ScoreGroupBy): string | null {
  switch (groupBy) {
    case 'product':
      return post.brandProductId?.trim() || null;
    case 'format':
      return normalizeContentFormat(post.contentType);
    case 'platform':
      return (post.channel ?? '').trim().toLowerCase() || null;
    case 'pillar':
      return post.pillarKey?.trim() || null;
  }
}

function bestOf(map: Map<string, number[]>): string | null {
  let best: { key: string; avg: number } | null = null;
  for (const [key, scores] of map) {
    const avg = scores.reduce((s, v) => s + v, 0) / scores.length;
    if (!best || avg > best.avg || (avg === best.avg && key < best.key)) best = { key, avg };
  }
  return best?.key ?? null;
}

/** Groups scored posts (ignores posts without a score), best group first. */
export function groupScores(posts: readonly ScoredPost[], groupBy: ScoreGroupBy): ScoreGroup[] {
  const groups = new Map<
    string,
    {
      scores: number[];
      under: number;
      formats: Map<string, number[]>;
      channels: Map<string, number[]>;
    }
  >();
  for (const p of posts) {
    if (p.score == null) continue;
    const key = scoreKey(p, groupBy);
    if (!key) continue;
    const g = groups.get(key) ?? {
      scores: [],
      under: 0,
      formats: new Map<string, number[]>(),
      channels: new Map<string, number[]>(),
    };
    g.scores.push(p.score);
    if (p.score < UNDERPERFORMING_SCORE) g.under += 1;
    const format = normalizeContentFormat(p.contentType);
    if (format) g.formats.set(format, [...(g.formats.get(format) ?? []), p.score]);
    const channel = (p.channel ?? '').trim().toLowerCase();
    if (channel) g.channels.set(channel, [...(g.channels.get(channel) ?? []), p.score]);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .map(([key, g]) => {
      const avg = g.scores.reduce((s, v) => s + v, 0) / g.scores.length;
      return {
        key,
        posts: g.scores.length,
        avgScore: Math.round(avg * 10) / 10,
        vsTypicalPct: Math.round(avg - 100),
        underperformingPosts: g.under,
        bestFormat: normalizeContentFormat(bestOf(g.formats)),
        bestChannel: bestOf(g.channels),
      };
    })
    .sort((a, b) => b.avgScore - a.avgScore || b.posts - a.posts || a.key.localeCompare(b.key));
}

/**
 * Weekly-picks input built from D7 normalized scores. vsBrandAvgPct carries the score lift
 * (avg score − 100) so the existing high/low performance thresholds keep their meaning:
 * "+20%" = 20% better than a typical comparable post at the account's size.
 */
export function productScoreSummaries(posts: readonly ScoredPost[]): {
  byProduct: Record<string, ProductPerformanceSummary>;
  brandBestFormat: ContentFormat | null;
  scoredPosts: number;
} {
  const products = groupScores(posts, 'product');
  const formats = groupScores(posts, 'format');
  const raw = new Map<string, { er: number[]; reach: number[] }>();
  for (const p of posts) {
    const id = p.brandProductId?.trim();
    if (!id || p.score == null) continue;
    const r = raw.get(id) ?? { er: [], reach: [] };
    const denom = Math.max(n0(p.reach), n0(p.impressions));
    if (typeof p.engagementRate === 'number') r.er.push(p.engagementRate);
    else if (denom > 0) r.er.push(rowEngagements(p) / denom);
    r.reach.push(n0(p.reach));
    raw.set(id, r);
  }
  const byProduct: Record<string, ProductPerformanceSummary> = {};
  for (const g of products) {
    const r = raw.get(g.key);
    byProduct[g.key] = {
      postsCount: g.posts,
      avgEngagementRate: r?.er.length
        ? Math.round((r.er.reduce((s, v) => s + v, 0) / r.er.length) * 10000) / 10000
        : null,
      avgReach: r?.reach.length
        ? Math.round((r.reach.reduce((s, v) => s + v, 0) / r.reach.length) * 10) / 10
        : 0,
      vsBrandAvgPct: g.vsTypicalPct,
      bestFormat: g.bestFormat,
      underperformingPosts: g.underperformingPosts,
      avgScore: g.avgScore,
    };
  }
  // Prefer formats with 2+ scored posts for the brand-wide pick.
  const solid = formats.filter((f) => f.posts >= 2);
  return {
    byProduct,
    brandBestFormat: normalizeContentFormat((solid[0] ?? formats[0])?.key ?? null),
    scoredPosts: posts.filter((p) => p.score != null).length,
  };
}
