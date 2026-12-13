import { describe, expect, it } from 'vitest';
import {
  clampPerformanceDays,
  computeBaseline,
  computePerformanceAttribution,
  normalizeContentFormat,
  parsePerformanceGroupBy,
  productPerformanceSummaries,
  rowEngagementRate,
  vsBrandAvgPct,
  type PerformanceMetricRow,
} from './performance-attribution';

/** reach 1000 each; engagements → ER = likes/1000. */
function row(
  product: string | null,
  format: string,
  channel: string,
  pillar: string | null,
  likes: number,
  reach = 1000,
): PerformanceMetricRow {
  return {
    brandProductId: product,
    contentType: format,
    channel,
    pillarKey: pillar,
    reach,
    impressions: reach,
    likes,
    comments: 0,
    shares: 0,
    views: 0,
  };
}

// Brand avg ER = (100+80+20+20+30)/5/1000 = 0.05
const ROWS: PerformanceMetricRow[] = [
  row('p1', 'REEL', 'instagram', 'edu', 100),
  row('p1', 'CAROUSEL', 'facebook', 'edu', 80),
  row('p2', 'POST', 'facebook', 'promo', 20),
  row('p2', 'POST', 'instagram', 'promo', 20),
  row(null, 'STORY', 'instagram', null, 30),
];

describe('performance attribution helpers', () => {
  it('normalizes inputs', () => {
    expect(normalizeContentFormat('reel')).toBe('REEL');
    expect(normalizeContentFormat('video')).toBeNull();
    expect(parsePerformanceGroupBy('pillar')).toBe('pillar');
    expect(parsePerformanceGroupBy('nope')).toBe('product');
    expect(clampPerformanceDays('3')).toBe(7);
    expect(clampPerformanceDays('120')).toBe(90);
    expect(clampPerformanceDays(undefined)).toBe(30);
    expect(clampPerformanceDays('45')).toBe(45);
  });

  it('recomputes engagement rate when missing and returns null without a denominator', () => {
    expect(rowEngagementRate({ likes: 10, comments: 5, shares: 5, reach: 400 })).toBe(0.05);
    expect(rowEngagementRate({ likes: 10, engagementRate: 0.2 })).toBe(0.2);
    expect(rowEngagementRate({ likes: 10 })).toBeNull();
  });

  it('computes the brand baseline', () => {
    const b = computeBaseline(ROWS);
    expect(b).toMatchObject({
      totalPosts: 5,
      totalReach: 5000,
      totalEngagements: 250,
      avgReach: 1000,
      avgEngagementRate: 0.05,
    });
    expect(computeBaseline([]).avgEngagementRate).toBeNull();
  });

  it('vsBrandAvgPct prefers engagement rate and falls back to reach', () => {
    expect(
      vsBrandAvgPct(
        { avgEngagementRate: 0.069, avgReach: 0 },
        { avgEngagementRate: 0.05, avgReach: 1 },
      ),
    ).toBe(38);
    expect(
      vsBrandAvgPct(
        { avgEngagementRate: null, avgReach: 500 },
        { avgEngagementRate: null, avgReach: 1000 },
      ),
    ).toBe(-50);
    expect(
      vsBrandAvgPct(
        { avgEngagementRate: null, avgReach: 5 },
        { avgEngagementRate: null, avgReach: 0 },
      ),
    ).toBeNull();
  });
});

describe('computePerformanceAttribution', () => {
  it('groups by product with names, lift, best format and channel', () => {
    const res = computePerformanceAttribution({
      rows: ROWS,
      groupBy: 'product',
      productNames: new Map([
        ['p1', 'Aloe Cream'],
        ['p2', 'Rose Serum'],
      ]),
    });
    expect(res.unattributedPosts).toBe(1);
    expect(res.groups.map((g) => g.key)).toEqual(['p1', 'p2']);
    const [p1, p2] = res.groups;
    expect(p1).toMatchObject({
      label: 'Aloe Cream',
      postsCount: 2,
      totalReach: 2000,
      totalEngagements: 180,
      avgEngagementRate: 0.09,
      vsBrandAvgPct: 80,
      bestFormat: 'REEL',
      bestChannel: 'instagram',
    });
    expect(p2).toMatchObject({ avgEngagementRate: 0.02, vsBrandAvgPct: -60, bestFormat: 'POST' });
  });

  it('groups by format, platform and pillar', () => {
    const byFormat = computePerformanceAttribution({ rows: ROWS, groupBy: 'format' });
    expect(byFormat.groups.map((g) => g.key)).toEqual(['REEL', 'CAROUSEL', 'STORY', 'POST']);
    expect(byFormat.groups[0]!.vsBrandAvgPct).toBe(100);
    expect(byFormat.unattributedPosts).toBe(0);

    const byPlatform = computePerformanceAttribution({ rows: ROWS, groupBy: 'platform' });
    const ig = byPlatform.groups.find((g) => g.key === 'instagram')!;
    expect(ig.postsCount).toBe(3);
    expect(ig.bestFormat).toBe('REEL');

    const byPillar = computePerformanceAttribution({
      rows: ROWS,
      groupBy: 'pillar',
      pillarLabels: { edu: 'Education' },
    });
    expect(byPillar.groups[0]).toMatchObject({ key: 'edu', label: 'Education', vsBrandAvgPct: 80 });
    expect(byPillar.groups[1]).toMatchObject({ key: 'promo', label: 'promo' });
    expect(byPillar.unattributedPosts).toBe(1);
  });

  it('returns the winning product × format combos only (at/above average)', () => {
    const res = computePerformanceAttribution({
      rows: ROWS,
      groupBy: 'format',
      productNames: { p1: 'Aloe Cream' },
    });
    expect(res.topCombos).toEqual([
      {
        productId: 'p1',
        productName: 'Aloe Cream',
        contentType: 'REEL',
        postsCount: 1,
        avgEngagementRate: 0.1,
        totalReach: 1000,
        vsBrandAvgPct: 100,
      },
      expect.objectContaining({ productId: 'p1', contentType: 'CAROUSEL', vsBrandAvgPct: 60 }),
    ]);
    expect(
      computePerformanceAttribution({ rows: ROWS, groupBy: 'format', topCombos: 1 }).topCombos,
    ).toHaveLength(1);
  });

  it('handles empty input', () => {
    const res = computePerformanceAttribution({ rows: [], groupBy: 'product' });
    expect(res.groups).toEqual([]);
    expect(res.topCombos).toEqual([]);
    expect(res.baseline.totalPosts).toBe(0);
  });
});

describe('productPerformanceSummaries', () => {
  it('summarizes per product with underperforming post counts and brand best format', () => {
    const s = productPerformanceSummaries(ROWS);
    expect(s.brandBestFormat).toBe('REEL');
    expect(s.byProduct.p1).toMatchObject({ postsCount: 2, vsBrandAvgPct: 80, bestFormat: 'REEL' });
    expect(s.byProduct.p1!.underperformingPosts).toBe(0);
    expect(s.byProduct.p2).toMatchObject({ vsBrandAvgPct: -60, underperformingPosts: 2 });
    expect(productPerformanceSummaries([]).brandBestFormat).toBeNull();
  });
});
