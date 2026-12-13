import { describe, expect, it } from 'vitest';
import {
  bestClusterForProduct,
  clusterListeningHits,
  isRisingCluster,
  risingClustersForProduct,
  type ClusterHit,
} from './topics';
import { questionSentences, stemWord } from './text';

let n = 0;
const hit = (
  content: string,
  sentiment: string | null = 'NEUTRAL',
  over: Partial<ClusterHit> = {},
): ClusterHit => ({
  id: 'h' + ++n,
  content,
  sentiment,
  platform: 'META_IG',
  likeCount: 0,
  ...over,
});

describe('text helpers', () => {
  it('stems Arabic articles, plurals and ta marbuta consistently', () => {
    expect(stemWord('التوصيل')).toBe(stemWord('توصيل'));
    expect(stemWord('المنتجات')).toBe(stemWord('منتج'));
    expect(stemWord('Deliveries')).toBe(stemWord('delivery'));
  });
  it('finds question sentences with and without a mark', () => {
    expect(questionSentences('Love it! Does this work on dry skin?')).toEqual([
      'Does this work on dry skin?',
    ]);
    expect(questionSentences('كم سعر الكريم؟ شكرا')).toEqual(['كم سعر الكريم؟']);
    expect(questionSentences('هل يوجد توصيل للرياض')).toHaveLength(1);
    expect(questionSentences('Great product')).toEqual([]);
  });
});

describe('clusterListeningHits', () => {
  const current: ClusterHit[] = [
    hit('Delivery was so slow, waiting two weeks', 'NEGATIVE'),
    hit('slow delivery again, terrible', 'NEGATIVE', { likeCount: 9 }),
    hit('The delivery is slow and nobody answers', 'NEGATIVE'),
    hit('كم سعر كريم الوجه؟'),
    hit('بكم كريم الوجه عندكم؟', 'NEUTRAL', { likeCount: 4 }),
    hit('Does the aloe cream work on oily skin?'),
    hit('does aloe cream suit oily skin?'),
    hit('Loving the summer collection, so pretty', 'POSITIVE'),
    hit('The summer collection is gorgeous', 'POSITIVE'),
    hit('random unrelated words here'),
  ];
  const previous: ClusterHit[] = [
    hit('delivery slow', 'NEGATIVE'),
    hit('summer collection photos', 'POSITIVE'),
    hit('summer collection', 'POSITIVE'),
    hit('summer collection again', 'POSITIVE'),
    hit('summer collection dress', 'POSITIVE'),
  ];
  const clusters = clusterListeningHits(current, previous);

  it('splits complaints, questions and topics', () => {
    const kinds = clusters.map((c) => c.kind);
    expect(kinds).toContain('COMPLAINT');
    expect(kinds).toContain('QUESTION');
    expect(kinds).toContain('TOPIC');
  });

  it('counts mentions, sentiment mix and examples; most engaged example first', () => {
    const delivery = clusters.find((c) => c.kind === 'COMPLAINT' && c.label.includes('delivery'))!;
    expect(delivery.mentions).toBe(3);
    expect(delivery.sentiment).toEqual({ positive: 0, neutral: 0, negative: 3 });
    expect(delivery.examples[0]!.text).toContain('slow delivery again');
    expect(delivery.examples.length).toBeLessThanOrEqual(3);
  });

  it('uses the actual audience question as the question label', () => {
    const q = clusters.filter((c) => c.kind === 'QUESTION');
    expect(q.length).toBeGreaterThan(0);
    expect(q.some((c) => /\?|؟/.test(c.label))).toBe(true);
  });

  it('computes the trend vs the previous week', () => {
    const delivery = clusters.find((c) => c.kind === 'COMPLAINT' && c.label.includes('delivery'))!;
    expect(delivery.prevMentions).toBe(1);
    expect(delivery.trend).toBe('up');
    expect(delivery.trendPct).toBe(200);
    expect(isRisingCluster(delivery)).toBe(true);
    const summer = clusters.find((c) => c.kind === 'TOPIC' && c.label.includes('summer'))!;
    expect(summer.prevMentions).toBeGreaterThan(summer.mentions);
    expect(summer.trend).toBe('down');
  });

  it('marks clusters with no previous mentions as new', () => {
    const fresh = clusterListeningHits(
      [hit('خصم الجمعة البيضاء', 'POSITIVE'), hit('عروض الجمعة البيضاء', 'POSITIVE')],
      [],
    );
    expect(fresh[0]!.trend).toBe('new');
    expect(fresh[0]!.trendPct).toBeNull();
  });

  it('excludes brand terms and ignores clusters below the minimum', () => {
    const out = clusterListeningHits(
      [hit('Velvet delivery fast', 'POSITIVE'), hit('Velvet packaging nice', 'POSITIVE')],
      [],
      { excludeTerms: ['Velvet'] },
    );
    expect(out.every((c) => !c.terms.includes('velvet'))).toBe(true);
    expect(out).toEqual([]);
  });

  it('is deterministic', () => {
    expect(clusterListeningHits(current, previous)).toEqual(clusters);
  });
});

describe('product matching', () => {
  const clusters = clusterListeningHits(
    [
      hit('Does the aloe cream work on oily skin?'),
      hit('does aloe cream suit oily skin?'),
      hit('Is aloe cream safe in summer?'),
      hit('shipping took ages', 'NEGATIVE'),
      hit('shipping is slow', 'NEGATIVE'),
    ],
    [],
  );
  it('picks the question cluster matching the product name/category', () => {
    const best = bestClusterForProduct(clusters, { name: 'Aloe Face Cream', category: 'Skincare' });
    expect(best?.kind).toBe('question');
    expect(best?.cluster.label).toMatch(/aloe/i);
    expect(bestClusterForProduct(clusters, { name: 'Leather Wallet' })).toBeNull();
  });
  it('lists rising clusters for the weekly-pick boost', () => {
    const rising = risingClustersForProduct(clusters, { name: 'Aloe Face Cream' });
    expect(rising.length).toBeGreaterThan(0);
    expect(risingClustersForProduct(clusters, { name: 'Leather Wallet' })).toEqual([]);
  });
});
