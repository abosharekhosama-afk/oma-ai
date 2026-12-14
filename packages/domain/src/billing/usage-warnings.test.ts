import { describe, expect, it } from 'vitest';
import { getPlan } from './plans';
import { planUsageWarnings } from './usage-warnings';

describe('planUsageWarnings', () => {
  it('warns at 80/90/100 percent bands and not below 80', () => {
    const limits = { brands: 10, seats: 10, guests: 10, listening_keywords: 10 };
    const warnings = planUsageWarnings(
      { brands: 7, seats: 8, guests: 9, listening_keywords: 10 },
      limits,
    );
    expect(warnings.map((w) => [w.key, w.threshold, w.severity])).toEqual([
      ['listening_keywords', 100, 'reached'],
      ['guests', 90, 'near'],
      ['seats', 80, 'approaching'],
    ]);
    expect(warnings.find((w) => w.key === 'seats')).toMatchObject({
      used: 8,
      limit: 10,
      pct: 80,
      remaining: 2,
    });
  });

  it('uses exact ratios, not rounded percentages (2 of 3 brands is below 80)', () => {
    expect(planUsageWarnings({ brands: 2 }, { brands: 3 })).toEqual([]);
    expect(planUsageWarnings({ brands: 3 }, { brands: 3 })[0]).toMatchObject({
      key: 'brands',
      pct: 100,
      threshold: 100,
      remaining: 0,
    });
  });

  it('reports over-limit usage above 100 percent', () => {
    const [warning] = planUsageWarnings({ brands: 12 }, { brands: 10 });
    expect(warning).toMatchObject({ pct: 120, threshold: 100, remaining: 0 });
  });

  it('skips unlimited, missing and approval_level limits', () => {
    const plan = getPlan('starter');
    const warnings = planUsageWarnings(
      { brands: 1, posts_total: 9999, approval_level: 1 },
      { ...plan.limits, brands: null },
    );
    expect(warnings).toEqual([]);
  });

  it('collapses alias usage keys onto the canonical limit', () => {
    const warnings = planUsageWarnings(
      { social_channels: 4, posts_per_month: 60, ai_runs_per_month: 300 },
      getPlan('starter').limits,
    );
    expect(warnings.map((w) => w.key).sort()).toEqual([
      'ai_credits_per_month',
      'scheduled_posts_per_month',
      'social_accounts',
    ]);
  });

  it('sorts most severe first', () => {
    const warnings = planUsageWarnings(
      { brands: 8, seats: 10, guests: 9 },
      { brands: 10, seats: 10, guests: 10 },
    );
    expect(warnings.map((w) => w.key)).toEqual(['seats', 'guests', 'brands']);
  });
});
