import { describe, expect, it } from 'vitest';
import {
  recommendedFormatFor,
  scoreWeeklyCandidate,
  selectWeeklyPicks,
  type WeeklyPickCandidate,
} from './weekly-product-picks';
import type { ProductPerformanceSummary } from '../analytics/performance-attribution';

const NOW = new Date('2026-12-13T12:00:00Z');

function candidate(id: string, extra: Partial<WeeklyPickCandidate> = {}): WeeklyPickCandidate {
  return {
    brandProductId: id,
    discoveredProductId: 'dp-' + id,
    name: 'Product ' + id,
    mediaCount: 2,
    availability: 'InStock',
    ...extra,
  };
}

function perf(extra: Partial<ProductPerformanceSummary>): ProductPerformanceSummary {
  return {
    postsCount: 3,
    avgEngagementRate: 0.05,
    avgReach: 1000,
    vsBrandAvgPct: 0,
    bestFormat: null,
    underperformingPosts: 0,
    ...extra,
  };
}

describe('weekly picks — performance feedback (phase 3)', () => {
  it('adds high_performance with lift + best format when ≥15% above average', () => {
    const scored = scoreWeeklyCandidate(candidate('a'), {
      now: NOW,
      performanceByProduct: { a: perf({ vsBrandAvgPct: 38, bestFormat: 'REEL' }) },
    });
    const r = scored.reasons.find((x) => x.code === 'high_performance');
    expect(r).toBeDefined();
    expect(r!.weight).toBeGreaterThan(0);
    expect(r!.detail).toBe('+38% | REEL');
    expect(r!.label.en).toContain('+38%');
    expect(r!.label.ar).toContain('+38%');
    expect(r!.label.ar).toContain('ريل');
    expect(scored.recommendedFormat).toBe('REEL');
  });

  it('does not reward small lifts', () => {
    const scored = scoreWeeklyCandidate(candidate('a'), {
      now: NOW,
      performanceByProduct: { a: perf({ vsBrandAvgPct: 10 }) },
    });
    expect(scored.reasons.some((x) => x.code === 'high_performance')).toBe(false);
  });

  it('applies low_performance_cooldown after ≥2 well-below-average posts', () => {
    const base = scoreWeeklyCandidate(candidate('a'), { now: NOW });
    const scored = scoreWeeklyCandidate(candidate('a'), {
      now: NOW,
      performanceByProduct: { a: perf({ vsBrandAvgPct: -40, underperformingPosts: 2 }) },
    });
    const r = scored.reasons.find((x) => x.code === 'low_performance_cooldown');
    expect(r).toBeDefined();
    expect(r!.weight).toBeLessThan(0);
    expect(r!.detail).toBe('-40% | 2');
    expect(scored.score).toBe(base.score + r!.weight);

    const single = scoreWeeklyCandidate(candidate('a'), {
      now: NOW,
      performanceByProduct: { a: perf({ vsBrandAvgPct: -40, underperformingPosts: 1 }) },
    });
    expect(single.reasons.some((x) => x.code === 'low_performance_cooldown')).toBe(false);
  });

  it('recommends the product best format, else the brand best format, else null', () => {
    expect(recommendedFormatFor(perf({ bestFormat: 'CAROUSEL' }), 'REEL')).toBe('CAROUSEL');
    expect(recommendedFormatFor(perf({ bestFormat: null }), 'reel')).toBe('REEL');
    expect(recommendedFormatFor(undefined, 'STORY')).toBe('STORY');
    expect(recommendedFormatFor(undefined, null)).toBeNull();
    expect(recommendedFormatFor(undefined, 'VIDEO')).toBeNull();
    const noData = scoreWeeklyCandidate(candidate('a'), { now: NOW });
    expect(noData.recommendedFormat).toBeNull();
    expect(noData.reasons.some((x) => x.code.includes('performance'))).toBe(false);
  });

  it('reorders the selection by performance and carries recommendedFormat', () => {
    const candidates = [candidate('a'), candidate('b'), candidate('c')];
    const picks = selectWeeklyPicks({
      candidates,
      now: NOW,
      count: 5,
      performanceByProduct: {
        c: perf({ vsBrandAvgPct: 60, bestFormat: 'REEL' }),
        a: perf({ vsBrandAvgPct: -50, underperformingPosts: 3 }),
      },
      brandBestFormat: 'CAROUSEL',
    });
    expect(picks.map((p) => p.brandProductId)).toEqual(['c', 'b', 'a']);
    expect(picks[0]!.recommendedFormat).toBe('REEL');
    expect(picks[1]!.recommendedFormat).toBe('CAROUSEL');
  });
});
