import { describe, expect, it } from 'vitest';
import { rankWeeklyCandidates } from '../brand/weekly-product-picks';
import { buildStrategyEvidencePack, evidencePackText } from '../strategy/evidence-pack';
import {
  evidenceTrends,
  extractExploreWidgets,
  isRisingTrend,
  parseRelatedQueries,
  parseSerpApiRelated,
  parseSerpApiTimeline,
  parseTimeline,
  parseTrendsJson,
  resolveTrendsGeo,
  risingTrendsForProduct,
  summarizeInterest,
  trendProductMatch,
  type TrendLike,
} from './trends';

const pts = (values: number[]) =>
  values.map((value, i) => ({ t: 1_700_000_000 + i * 604_800, value }));

describe('parsers', () => {
  it('strips the anti-hijacking prefix', () => {
    expect(parseTrendsJson(')]}\'\n{"a":1}')).toEqual({ a: 1 });
    expect(parseTrendsJson('<html>')).toBeNull();
    expect(parseTrendsJson('')).toBeNull();
  });
  it('extracts explore widgets', () => {
    const w = extractExploreWidgets({
      widgets: [
        { id: 'TIMESERIES', token: 'T1', request: { a: 1 } },
        { id: 'RELATED_QUERIES', token: 'T2', request: { b: 2 } },
        { id: 'GEO_MAP', token: 'T3', request: {} },
      ],
    });
    expect(w.timeseries!.token).toBe('T1');
    expect(w.related!.token).toBe('T2');
    expect(extractExploreWidgets({}).timeseries).toBeNull();
  });
  it('parses the timeline and drops the partial last period', () => {
    const out = parseTimeline({
      default: {
        timelineData: [
          { time: '100', value: [40] },
          { time: '200', value: [60] },
          { time: '300', value: [5], isPartial: true },
        ],
      },
    });
    expect(out).toEqual([
      { t: 100, value: 40 },
      { t: 200, value: 60 },
    ]);
    expect(parseTimeline(null)).toEqual([]);
  });
  it('parses related queries incl. breakout', () => {
    const r = parseRelatedQueries({
      default: {
        rankedList: [
          { rankedKeyword: [{ query: 'shoes', value: 100 }] },
          {
            rankedKeyword: [
              { query: 'padel shoes', value: 5000, formattedValue: 'Breakout' },
              { query: 'x', value: 150, formattedValue: '+150%' },
              { query: '', value: 1 },
            ],
          },
        ],
      },
    });
    expect(r.top[0]!.query).toBe('shoes');
    expect(r.rising).toHaveLength(2);
    expect(r.rising[0]!.breakout).toBe(true);
    expect(r.rising[1]!.breakout).toBe(false);
  });
  it('parses SerpAPI responses', () => {
    expect(
      parseSerpApiTimeline({
        interest_over_time: {
          timeline_data: [
            { timestamp: '10', values: [{ extracted_value: 30 }] },
            { timestamp: '20', values: [{ extracted_value: 50 }], partial_data: true },
          ],
        },
      }),
    ).toEqual([{ t: 10, value: 30 }]);
    const rel = parseSerpApiRelated({
      related_queries: {
        top: [{ query: 'a', extracted_value: 100 }],
        rising: [{ query: 'b', value: 'Breakout', extracted_value: 5000 }],
      },
    });
    expect(rel.top[0]!.query).toBe('a');
    expect(rel.rising[0]!.breakout).toBe(true);
  });
});

describe('summarizeInterest / isRisingTrend', () => {
  it('compares the last 4 points with the 4 before', () => {
    const s = summarizeInterest(pts([10, 10, 10, 10, 20, 20, 20, 20]));
    expect(s.recent).toBe(20);
    expect(s.previous).toBe(10);
    expect(s.changePct).toBe(100);
    expect(s.direction).toBe('up');
  });
  it('has no change without enough points', () => {
    const s = summarizeInterest(pts([10, 20]));
    expect(s.changePct).toBeNull();
    expect(s.direction).toBe('none');
  });
  it('detects falling and flat', () => {
    expect(summarizeInterest(pts([40, 40, 40, 40, 20, 20, 20, 20])).direction).toBe('down');
    expect(summarizeInterest(pts([20, 20, 20, 20, 21, 21, 21, 21])).direction).toBe('flat');
  });
  it('rising needs growth and real volume, or a breakout query on a real term', () => {
    expect(isRisingTrend({ recent: 30, changePct: 40 })).toBe(true);
    expect(isRisingTrend({ recent: 3, changePct: 400 })).toBe(false);
    expect(isRisingTrend({ recent: 30, changePct: 10 })).toBe(false);
    expect(
      isRisingTrend({
        recent: 8,
        changePct: 0,
        rising: [{ query: 'q', value: null, breakout: true }],
      }),
    ).toBe(true);
    expect(
      isRisingTrend({
        recent: 2,
        changePct: 0,
        rising: [{ query: 'q', value: 900, breakout: false }],
      }),
    ).toBe(false);
  });
});

describe('product matching', () => {
  it('matches category strongly and name weakly (stem based)', () => {
    expect(trendProductMatch('running shoes', { category: 'Men > Running Shoes' })).toBe(2);
    expect(
      trendProductMatch('running shoes', { name: 'Trail running shoe', category: 'Men' }),
    ).toBe(1);
    expect(trendProductMatch('perfume', { name: 'Trail running shoe', category: 'Men' })).toBe(0);
    expect(trendProductMatch('', { name: 'x' })).toBe(0);
  });
  it('lists only rising matches, best first', () => {
    const trends: TrendLike[] = [
      { term: 'shoes', kind: 'CATEGORY', recent: 40, changePct: 30 },
      { term: 'running shoes', kind: 'CATEGORY', recent: 40, changePct: 80 },
      { term: 'perfume', kind: 'CATEGORY', recent: 40, changePct: 300 },
      { term: 'sandals', kind: 'CATEGORY', recent: 40, changePct: 1 },
    ];
    const out = risingTrendsForProduct(trends, { name: 'Zoom', category: 'Running Shoes' });
    expect(out.map((o) => o.trend.term)).toEqual(['running shoes', 'shoes']);
  });
});

describe('resolveTrendsGeo', () => {
  it('prefers ccTLD, then currency, then default, else worldwide', () => {
    expect(resolveTrendsGeo({ websiteHost: 'www.shop.com.sa' })).toEqual({
      geo: 'SA',
      source: 'tld',
    });
    expect(resolveTrendsGeo({ websiteHost: 'shop.co.uk' }).geo).toBe('GB');
    expect(resolveTrendsGeo({ websiteHost: 'shop.io', currencies: ['AED', 'AED', 'SAR'] })).toEqual(
      {
        geo: 'AE',
        source: 'currency',
      },
    );
    expect(resolveTrendsGeo({ websiteHost: 'shop.com', defaultGeo: 'eg' })).toEqual({
      geo: 'EG',
      source: 'default',
    });
    expect(resolveTrendsGeo({ websiteHost: 'shop.com' })).toEqual({ geo: '', source: 'none' });
  });
});

describe('evidence trends and consumers', () => {
  const trends: Array<TrendLike & { geo?: string }> = [
    {
      term: 'running shoes',
      kind: 'CATEGORY',
      recent: 40,
      changePct: 80,
      rising: [{ query: 'trail', value: 200, breakout: false }],
    },
    { term: 'sandals', kind: 'CATEGORY', recent: 40, changePct: 2 },
  ];
  it('keeps only rising terms, compactly', () => {
    const ev = evidenceTrends(trends);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ term: 'running shoes', kind: 'category', change_pct: 80 });
  });
  it('adds trends to the evidence pack and its prompt text only when present', () => {
    const now = new Date('2026-12-13T12:00:00Z');
    const base = buildStrategyEvidencePack({ now, windowDays: 60, scored: [] });
    expect(base).toBeNull();
    const pack = buildStrategyEvidencePack({
      now,
      windowDays: 60,
      scored: [],
      trends: evidenceTrends(trends),
    })!;
    expect(pack.trends).toHaveLength(1);
    expect(evidencePackText(pack)).toContain('Rising search interest (Google Trends)');
    const none = buildStrategyEvidencePack({
      now,
      windowDays: 60,
      scored: [],
      listening: {
        mentions: 3,
        positive_pct: 50,
        negative_pct: 10,
        top_topics: [],
        top_questions: [],
      } as never,
    })!;
    expect('trends' in none).toBe(false);
  });
  it('boosts a product whose category is trending (trend_rising)', () => {
    const cand = (id: string, category: string) => ({
      brandProductId: id,
      discoveredProductId: 'dp-' + id,
      name: 'Product ' + id,
      category,
      mediaCount: 0,
    });
    const ranked = rankWeeklyCandidates({
      candidates: [cand('a', 'Sandals'), cand('b', 'Running Shoes')],
      now: new Date('2026-12-13T12:00:00Z'),
      categoryTrends: trends,
    });
    const b = ranked.find((r) => r.brandProductId === 'b')!;
    const a = ranked.find((r) => r.brandProductId === 'a')!;
    const reason = b.reasons.find((r) => r.code === 'trend_rising')!;
    expect(reason).toBeTruthy();
    expect(reason.weight).toBeGreaterThanOrEqual(8);
    expect(reason.weight).toBeLessThanOrEqual(16);
    expect(a.reasons.some((r) => r.code === 'trend_rising')).toBe(false);
    expect(ranked[0]!.brandProductId).toBe('b');
  });
});
