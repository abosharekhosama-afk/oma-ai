import { describe, expect, it } from 'vitest';
import {
  computeNormalizedScores,
  followersAt,
  groupScores,
  median,
  productScoreSummaries,
  selectD7Rows,
  type ScorablePostInput,
} from './normalized-score';
import { scoreWeeklyCandidate } from '../brand/weekly-product-picks';

const now = new Date('2026-12-13T12:00:00Z');
const DAY = 86_400_000;

function post(id: string, over: Partial<ScorablePostInput> = {}): ScorablePostInput {
  return {
    id,
    publishedAt: new Date(now.getTime() - 10 * DAY),
    channel: 'instagram',
    contentType: 'REEL',
    likes: 100,
    comments: 0,
    shares: 0,
    reach: 1000,
    followers: 1000,
    source: 'd7',
    ...over,
  };
}

describe('median / followersAt', () => {
  it('median handles odd, even and empty lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('uses the latest snapshot on/before publish day, else the nearest later one', () => {
    const series = [
      { day: '2026-12-01', followers: 1000 },
      { day: '2026-12-05', followers: 1200 },
      { day: '2026-12-09', followers: 1500 },
    ];
    expect(followersAt(series, new Date('2026-12-06T10:00:00Z'))).toBe(1200);
    expect(followersAt(series, new Date('2026-11-20T10:00:00Z'))).toBe(1000);
    expect(followersAt([], new Date())).toBeNull();
    expect(followersAt([{ day: '2026-12-01', followers: null }], new Date())).toBeNull();
  });
});

describe('selectD7Rows', () => {
  it('prefers the D7 window, falls back to the snapshot only for posts 7+ days old', () => {
    const snaps = [
      { id: 'a', publishedAt: new Date(now.getTime() - 20 * DAY), likes: 999 },
      { id: 'b', publishedAt: new Date(now.getTime() - 9 * DAY), likes: 50 },
      { id: 'c', publishedAt: new Date(now.getTime() - 2 * DAY), likes: 10 },
    ];
    const d7 = new Map([['a', { likes: 40, reach: 400 }]]);
    const rows = selectD7Rows({ snapshots: snaps, d7ById: d7, now });
    expect(rows.map((r) => [r.id, r.source, r.likes])).toEqual([
      ['a', 'd7', 40],
      ['b', 'latest', 50],
    ]);
  });
});

describe('computeNormalizedScores', () => {
  it('normalizes by followers: same engagement per follower scores the same at any size', () => {
    const scored = computeNormalizedScores([
      post('small', { followers: 1000, likes: 50, reach: 500 }),
      post('big', { followers: 100_000, likes: 5000, reach: 50_000 }),
      post('mid', { followers: 10_000, likes: 500, reach: 5000 }),
    ]);
    expect(scored.map((s) => s.score)).toEqual([100, 100, 100]);
    expect(scored.every((s) => s.basis === 'followers')).toBe(true);
  });

  it('scores against the platform/format median (2x the typical post ≈ 200)', () => {
    const scored = computeNormalizedScores([
      post('a', { likes: 100, reach: 1000 }),
      post('b', { likes: 100, reach: 1000 }),
      post('c', { likes: 100, reach: 1000 }),
      post('d', { likes: 200, reach: 2000 }),
    ]);
    expect(scored.find((s) => s.id === 'd')!.score).toBe(200);
    expect(scored.find((s) => s.id === 'a')!.score).toBe(100);
  });

  it('compares a format only with its own platform+format when that group is big enough', () => {
    const reels = ['r1', 'r2', 'r3'].map((id) => post(id, { likes: 300, reach: 3000 }));
    const posts = ['p1', 'p2', 'p3'].map((id) =>
      post(id, { contentType: 'POST', likes: 30, reach: 300 }),
    );
    const scored = computeNormalizedScores([...reels, ...posts]);
    // Each format is typical within its own group.
    expect(new Set(scored.map((s) => s.score))).toEqual(new Set([100]));
  });

  it('falls back to raw engagement (separate basis) when followers are unknown', () => {
    const scored = computeNormalizedScores([
      post('a', { followers: null, likes: 10, reach: null }),
      post('b', { followers: null, likes: 20, reach: null }),
      post('c', { followers: null, likes: 30, reach: null }),
    ]);
    expect(scored.map((s) => s.basis)).toEqual(['raw', 'raw', 'raw']);
    expect(scored.map((s) => s.score)).toEqual([50, 100, 150]);
  });

  it('returns a null score when nothing is comparable (all zero)', () => {
    const scored = computeNormalizedScores([post('z', { likes: 0, reach: 0 })]);
    expect(scored[0]!.score).toBeNull();
  });

  it('caps outliers', () => {
    const scored = computeNormalizedScores([
      post('a', { likes: 10, reach: 100 }),
      post('b', { likes: 10, reach: 100 }),
      post('c', { likes: 10, reach: 100 }),
      post('viral', { likes: 100_000, reach: 1_000_000 }),
    ]);
    expect(scored.find((s) => s.id === 'viral')!.score).toBe(500);
  });
});

describe('productScoreSummaries / groupScores', () => {
  const scored = computeNormalizedScores([
    post('w1', { brandProductId: 'win', likes: 300, reach: 3000 }),
    post('w2', { brandProductId: 'win', likes: 300, reach: 3000 }),
    post('l1', { brandProductId: 'lose', likes: 30, reach: 300 }),
    post('l2', { brandProductId: 'lose', likes: 30, reach: 300 }),
    post('m1', { brandProductId: 'mid', likes: 100, reach: 1000 }),
    post('m2', { brandProductId: 'mid', likes: 100, reach: 1000 }),
  ]);

  it('carries the score lift in vsBrandAvgPct and counts underperforming posts', () => {
    const s = productScoreSummaries(scored);
    expect(s.scoredPosts).toBe(6);
    expect(s.byProduct.win!.vsBrandAvgPct).toBe(200);
    expect(s.byProduct.win!.avgScore).toBe(300);
    expect(s.byProduct.lose!.vsBrandAvgPct).toBe(-70);
    expect(s.byProduct.lose!.underperformingPosts).toBe(2);
    expect(s.byProduct.mid!.underperformingPosts).toBe(0);
    expect(s.brandBestFormat).toBe('REEL');
  });

  it('groups best first', () => {
    expect(groupScores(scored, 'product').map((g) => g.key)).toEqual(['win', 'mid', 'lose']);
  });

  it('weekly picks use the D7 score in high/low performance reasons', () => {
    const s = productScoreSummaries(scored);
    const candidate = { brandProductId: 'win', name: 'Win', mediaCount: 1 };
    const high = scoreWeeklyCandidate(candidate, { now, performanceByProduct: s.byProduct });
    const reason = high.reasons.find((r) => r.code === 'high_performance');
    expect(reason?.label.en).toContain('scored 300 at 7 days');
    expect(reason?.label.ar).toContain('300');
    const low = scoreWeeklyCandidate(
      { ...candidate, brandProductId: 'lose' },
      {
        now,
        performanceByProduct: s.byProduct,
      },
    );
    expect(low.reasons.some((r) => r.code === 'low_performance_cooldown')).toBe(true);
  });
});
