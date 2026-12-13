import { describe, expect, it } from 'vitest';
import {
  clampWeeklyPickCount,
  discountPercent,
  nextWeeklyAlternative,
  parsePriceNumber,
  parseWeeklyPickReasons,
  rankWeeklyCandidates,
  scoreWeeklyCandidate,
  searchTokens,
  selectWeeklyPicks,
  stockState,
  weekStartUtc,
  type WeeklyPickCandidate,
} from './weekly-product-picks';

const NOW = new Date('2026-12-13T12:00:00Z'); // Sunday

function candidate(id: string, extra: Partial<WeeklyPickCandidate> = {}): WeeklyPickCandidate {
  return {
    brandProductId: id,
    discoveredProductId: `dp-${id}`,
    name: `Product ${id}`,
    mediaCount: 0,
    ...extra,
  };
}

describe('weekStartUtc', () => {
  it('normalizes any day to Monday 00:00 UTC', () => {
    expect(weekStartUtc(NOW).toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(weekStartUtc(new Date('2026-12-07T23:59:00Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(weekStartUtc(new Date('2026-12-14T00:00:01Z')).toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
  });
});

describe('price helpers', () => {
  it('parses western and Arabic-Indic prices', () => {
    expect(parsePriceNumber('1,299.00')).toBe(1299);
    expect(parsePriceNumber('SAR 49')).toBe(49);
    expect(parsePriceNumber('٤٩٫٥٠')).toBe(49.5);
    expect(parsePriceNumber('')).toBeNull();
    expect(parsePriceNumber(null)).toBeNull();
  });
  it('computes discount only when compare-at is higher', () => {
    expect(discountPercent('80', '100')).toBe(20);
    expect(discountPercent('100', '80')).toBeNull();
    expect(discountPercent(null, '80')).toBeNull();
  });
  it('reads stock states', () => {
    expect(stockState('https://schema.org/InStock')).toBe('in_stock');
    expect(stockState('OutOfStock')).toBe('out_of_stock');
    expect(stockState('sold out')).toBe('out_of_stock');
    expect(stockState('غير متوفر')).toBe('out_of_stock');
    expect(stockState(null)).toBe('unknown');
  });
  it('clamps pick count to 5–10', () => {
    expect(clampWeeklyPickCount(undefined)).toBe(7);
    expect(clampWeeklyPickCount(2)).toBe(5);
    expect(clampWeeklyPickCount('12')).toBe(10);
  });
});

describe('scoreWeeklyCandidate', () => {
  it('rewards media, discount, stock and freshness with explained reasons', () => {
    const scored = scoreWeeklyCandidate(
      candidate('a', {
        mediaCount: 4,
        priceAmount: '75',
        compareAtPrice: '100',
        availability: 'InStock',
        description: 'A long enough description of a great skincare product for daily use.',
        category: 'Skincare',
      }),
      { now: NOW },
    );
    const codes = scored.reasons.map((r) => r.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'has_media',
        'rich_media',
        'discount',
        'in_stock',
        'fresh_not_recently_featured',
        'rich_details',
      ]),
    );
    expect(scored.reasons.find((r) => r.code === 'discount')?.detail).toBe('25');
    expect(scored.reasons.every((r) => r.label.ar && r.label.en)).toBe(true);
    expect(scored.score).toBeGreaterThan(80);
  });

  it('penalizes products featured within 14 days and out-of-stock products', () => {
    const recent = scoreWeeklyCandidate(
      candidate('r', { mediaCount: 1, lastFeaturedAt: new Date('2026-12-08T00:00:00Z') }),
      { now: NOW },
    );
    const old = scoreWeeklyCandidate(
      candidate('o', { mediaCount: 1, lastFeaturedAt: new Date('2026-11-01T00:00:00Z') }),
      { now: NOW },
    );
    expect(recent.reasons.some((r) => r.code === 'recently_featured')).toBe(true);
    expect(old.score).toBeGreaterThan(recent.score);
    const oos = scoreWeeklyCandidate(
      candidate('x', { mediaCount: 1, availability: 'OutOfStock' }),
      {
        now: NOW,
      },
    );
    expect(oos.reasons.some((r) => r.code === 'out_of_stock')).toBe(true);
  });

  it('adds a Search Console signal when queries overlap the product (Arabic folding)', () => {
    expect(searchTokens('كريمُ الوجه')).toEqual(['كريم', 'الوجه']);
    const scored = scoreWeeklyCandidate(candidate('s', { name: 'كريم الوجه بالصبار' }), {
      now: NOW,
      searchQueries: ['افضل كريم للوجه', 'shampoo'],
    });
    const signal = scored.reasons.find((r) => r.code === 'search_signal');
    expect(signal?.weight).toBe(8);
    expect(signal?.detail).toContain('كريم');
  });
});

describe('selectWeeklyPicks', () => {
  const pool = [
    candidate('a', {
      mediaCount: 3,
      availability: 'InStock',
      priceAmount: '50',
      compareAtPrice: '80',
    }),
    candidate('b', { mediaCount: 2, availability: 'InStock' }),
    candidate('c', { mediaCount: 1 }),
    candidate('d', { mediaCount: 0 }),
    candidate('e', { mediaCount: 1, availability: 'OutOfStock' }),
    candidate('f', { mediaCount: 1, lastFeaturedAt: '2026-12-10T00:00:00Z' }),
    candidate('g', { mediaCount: 1, kind: 'SERVICE' }),
    candidate('h', { mediaCount: 0, description: 'x'.repeat(50), category: 'Hair' }),
  ];

  it('returns the top N deterministically, excluding services and preferring in-stock', () => {
    const picks = selectWeeklyPicks({ candidates: pool, now: NOW, count: 5 });
    expect(picks.map((p) => p.brandProductId)).toEqual(['a', 'b', 'c', 'h', 'd']);
    expect(picks.map((p) => p.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(picks.some((p) => p.brandProductId === 'g')).toBe(false);
    expect(selectWeeklyPicks({ candidates: pool, now: NOW, count: 5 })).toEqual(picks);
  });

  it('keeps pinned picks first even when they score low, and respects exclusions', () => {
    const picks = selectWeeklyPicks({
      candidates: pool,
      now: NOW,
      count: 5,
      pinnedIds: ['e'],
      excludedIds: ['b'],
    });
    expect(picks[0]).toMatchObject({ brandProductId: 'e', pinned: true, rank: 1 });
    expect(picks[0]!.reasons[0]!.code).toBe('pinned');
    expect(picks.map((p) => p.brandProductId)).not.toContain('b');
    expect(picks).toHaveLength(5);
  });

  it('keeps every pinned item even beyond the count', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const picks = selectWeeklyPicks({ candidates: pool, now: NOW, count: 5, pinnedIds: ids });
    expect(picks).toHaveLength(6);
    expect(picks.every((p) => p.pinned)).toBe(true);
  });

  it('suggests the next best alternative for a swap', () => {
    const alt = nextWeeklyAlternative({
      candidates: pool,
      now: NOW,
      currentIds: ['a', 'b', 'c'],
      excludedIds: ['h'],
    });
    expect(alt?.brandProductId).toBe('d');
    expect(
      nextWeeklyAlternative({ candidates: pool.slice(0, 1), now: NOW, currentIds: ['a'] }),
    ).toBeNull();
  });

  it('ranks with stable tie-breaks', () => {
    const tie = rankWeeklyCandidates({
      candidates: [candidate('z', { name: 'B' }), candidate('y', { name: 'A' })],
      now: NOW,
    });
    expect(tie.map((r) => r.brandProductId)).toEqual(['y', 'z']);
  });
});

describe('parseWeeklyPickReasons', () => {
  it('round-trips stored JSON and drops junk', () => {
    const scored = scoreWeeklyCandidate(candidate('a', { mediaCount: 1 }), { now: NOW });
    const parsed = parseWeeklyPickReasons(JSON.parse(JSON.stringify(scored.reasons)));
    expect(parsed).toEqual(scored.reasons);
    expect(parseWeeklyPickReasons([null, { weight: 1 }, 'x'])).toEqual([]);
    expect(parseWeeklyPickReasons('nope')).toEqual([]);
  });
});

describe('phase 2 trend signals', () => {
  it('store_trending: rewards store bestseller/trending/featured signals with bilingual labels', () => {
    const plain = scoreWeeklyCandidate(candidate('a'), { now: NOW });
    const hot = scoreWeeklyCandidate(
      candidate('b', { storeTrendSignals: ['bestseller', 'featured'] }),
      {
        now: NOW,
      },
    );
    const r = hot.reasons.find((x) => x.code === 'store_trending');
    expect(r).toBeDefined();
    expect(r!.weight).toBe(19);
    expect(r!.label.en).toContain('best seller');
    expect(r!.label.ar).toContain('الأكثر مبيعًا');
    expect(r!.detail).toBe('bestseller | featured');
    expect(hot.score - plain.score).toBe(19);
    // Unknown signals are ignored.
    const odd = scoreWeeklyCandidate(candidate('c', { storeTrendSignals: ['weird'] }), {
      now: NOW,
    });
    expect(odd.reasons.some((x) => x.code === 'store_trending')).toBe(false);
  });

  it('market_trend: matches trending competitor/listening topics on name or category', () => {
    const c = candidate('a', { name: 'Vitamin C Serum', category: 'Skincare' });
    const scored = scoreWeeklyCandidate(c, { now: NOW, trendTopics: ['serum', 'retinol'] });
    const r = scored.reasons.find((x) => x.code === 'market_trend');
    expect(r).toBeDefined();
    expect(r!.weight).toBe(12);
    expect(r!.detail).toBe('serum');
    expect(r!.label.ar).toContain('رائجة');
    // Description-only needs two distinct topics.
    const desc = candidate('d', { name: 'Night Cream', description: 'With retinol for glow' });
    expect(
      scoreWeeklyCandidate(desc, { now: NOW, trendTopics: ['retinol'] }).reasons.some(
        (x) => x.code === 'market_trend',
      ),
    ).toBe(false);
    expect(
      scoreWeeklyCandidate(desc, { now: NOW, trendTopics: ['retinol', 'glow'] }).reasons.some(
        (x) => x.code === 'market_trend',
      ),
    ).toBe(true);
    // Arabic folding (أ/ا, ة/ه).
    const ar = candidate('e', { name: 'كريم الألوة المرطب' });
    expect(
      scoreWeeklyCandidate(ar, { now: NOW, trendTopics: ['الالوه'] }).reasons.some(
        (x) => x.code === 'market_trend',
      ),
    ).toBe(true);
  });

  it('ranking lifts trending products and ignores topics shared by most of the catalog', () => {
    const candidates = [
      candidate('a', { name: 'Velvet Lip Balm' }),
      candidate('b', { name: 'Velvet Serum' }),
      candidate('c', { name: 'Velvet Toner' }),
      candidate('d', { name: 'Velvet Mask' }),
      candidate('e', { name: 'Velvet Cleanser' }),
    ];
    const ranked = rankWeeklyCandidates({ candidates, now: NOW, trendTopics: ['velvet', 'serum'] });
    expect(ranked[0]!.brandProductId).toBe('b');
    const top = ranked[0]!.reasons.find((r) => r.code === 'market_trend');
    expect(top?.detail).toBe('serum');
    expect(ranked.slice(1).every((r) => !r.reasons.some((x) => x.code === 'market_trend'))).toBe(
      true,
    );
    const picks = selectWeeklyPicks({
      candidates: [...candidates, candidate('f', { storeTrendSignals: ['trending'] })],
      now: NOW,
      count: 5,
    });
    expect(picks[0]!.brandProductId).toBe('f');
  });
});
