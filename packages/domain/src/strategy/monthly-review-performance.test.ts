import { describe, expect, it } from 'vitest';
import { actionableFindings, monthlyReviewFindings } from './monthly-review';

const empty = {
  month: '2026-11',
  kpis: [],
  channels: [],
  pillars: [],
  flights: [],
  experiments: [],
};

const g = (key: string, vs: number | null, posts = 3, er: number | null = 0.05) => ({
  key,
  label: key.toUpperCase(),
  posts,
  avg_engagement_rate: er,
  vs_brand_avg_pct: vs,
});

describe('monthly review — performance findings (phase 3)', () => {
  it('stays backward compatible without performance data', () => {
    const base = monthlyReviewFindings(empty);
    expect(base.map((f) => f.code)).toEqual(['ALL_ON_TRACK']);
    expect(monthlyReviewFindings({ ...empty, performance: null })).toEqual(base);
    expect(monthlyReviewFindings({ ...empty, performance: { formats: [], pillars: [] } })).toEqual(
      base,
    );
  });

  it('emits top and weak findings for formats and pillars', () => {
    const findings = monthlyReviewFindings({
      ...empty,
      performance: {
        formats: [g('reel', 42, 4, 0.071), g('post', 3), g('story', -35)],
        pillars: [g('edu', 25), g('promo', -22)],
      },
    });
    const byCode = Object.fromEntries(findings.map((f) => [f.code, f]));
    expect(byCode.PERFORMANCE_TOP_FORMAT).toMatchObject({
      severity: 'info',
      subject: 'REEL',
      facts: { posts: 4, avg_engagement_rate_pct: 7.1, vs_brand_avg_pct: 42 },
    });
    expect(byCode.PERFORMANCE_WEAK_FORMAT).toMatchObject({ severity: 'warn', subject: 'STORY' });
    expect(byCode.PERFORMANCE_TOP_PILLAR?.subject).toBe('EDU');
    expect(byCode.PERFORMANCE_WEAK_PILLAR?.subject).toBe('PROMO');
    expect(byCode.ALL_ON_TRACK).toBeUndefined();
    // warn sorts before info
    expect(findings[0]!.severity).toBe('warn');
    expect(
      actionableFindings(findings)
        .map((f) => f.code)
        .sort(),
    ).toEqual([
      'PERFORMANCE_TOP_FORMAT',
      'PERFORMANCE_TOP_PILLAR',
      'PERFORMANCE_WEAK_FORMAT',
      'PERFORMANCE_WEAK_PILLAR',
    ]);
  });

  it('ignores thin data: <2 posts per group, unknown lift, or a single group', () => {
    const findings = monthlyReviewFindings({
      ...empty,
      performance: {
        formats: [g('reel', 80, 1), g('post', -60, 1), g('story', null)],
        pillars: [g('edu', 50)],
      },
    });
    expect(findings.map((f) => f.code)).toEqual(['ALL_ON_TRACK']);
  });

  it('needs a meaningful gap for top/weak', () => {
    const findings = monthlyReviewFindings({
      ...empty,
      performance: { formats: [g('reel', 10), g('post', -10)] },
    });
    expect(findings.some((f) => f.code.startsWith('PERFORMANCE_'))).toBe(false);
  });
});
