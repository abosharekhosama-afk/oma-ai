import { describe, expect, it } from 'vitest';
import { selectWeeklyPicks, scoreWeeklyCandidate } from '../brand/weekly-product-picks';
import {
  evidencePackText,
  buildStrategyEvidencePack,
  summarizeListening,
} from '../strategy/evidence-pack';
import { generationAngleText } from '../strategy/generation-context';
import { bestClusterForProduct, type ClusterLike } from './topics';

const NOW = new Date('2026-12-13T12:00:00Z');

const cluster = (over: Partial<ClusterLike> = {}): ClusterLike => ({
  key: 'TOPIC:kettle',
  kind: 'TOPIC',
  label: 'kettle',
  terms: ['kettle'],
  mentions: 6,
  trend: 'up',
  trendPct: 60,
  ...over,
});

const cand = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  brandProductId: id,
  discoveredProductId: 'dp-' + id,
  name,
  mediaCount: 2,
  availability: 'InStock',
  ...extra,
});

describe('weekly picks: audience_demand', () => {
  it('boosts a product matching a rising cluster, with the cluster label as detail', () => {
    const base = scoreWeeklyCandidate(cand('a', 'Blue Kettle') as never, { now: NOW });
    const boosted = scoreWeeklyCandidate(cand('a', 'Blue Kettle') as never, {
      now: NOW,
      audienceClusters: [cluster({ kind: 'QUESTION', label: 'does the kettle boil fast?' })],
    });
    const r = boosted.reasons.find((x) => x.code === 'audience_demand');
    expect(r).toBeDefined();
    expect(r!.detail).toContain('kettle');
    expect(r!.label.ar).toContain('الرصد');
    expect(boosted.score).toBeGreaterThan(base.score);
  });

  it('ignores falling / flat / tiny clusters and non-matching products', () => {
    const none = (clusters: ClusterLike[], name = 'Blue Kettle') =>
      scoreWeeklyCandidate(cand('a', name) as never, {
        now: NOW,
        audienceClusters: clusters,
      }).reasons.some((x) => x.code === 'audience_demand');
    expect(none([cluster({ trend: 'down', trendPct: -40 })])).toBe(false);
    expect(none([cluster({ trend: 'flat', trendPct: 0 })])).toBe(false);
    expect(none([cluster({ mentions: 1 })])).toBe(false);
    expect(none([cluster()], 'Garden Hose')).toBe(false);
  });

  it('lets the boosted product win a one-slot selection', () => {
    const picks = selectWeeklyPicks({
      now: NOW,
      count: 1,
      candidates: [cand('a', 'Garden Hose'), cand('b', 'Blue Kettle')] as never,
      audienceClusters: [cluster()],
    });
    expect(picks[0]!.brandProductId).toBe('b');
  });
});

describe('evidence pack with weekly clusters', () => {
  const hits = [
    {
      content: 'the kettle arrived broken',
      sentiment: 'NEGATIVE',
      matchedKeywordsJson: '["brand"]',
    },
    { content: 'love it', sentiment: 'POSITIVE' },
  ];
  const clusters = [
    { kind: 'TOPIC' as const, label: 'kettle', mentions: 6, trend: 'up' as const },
    {
      kind: 'QUESTION' as const,
      label: 'does it ship to Jeddah?',
      mentions: 4,
      trend: 'new' as const,
    },
    { kind: 'COMPLAINT' as const, label: 'broken on arrival', mentions: 3, trend: 'down' as const },
  ];

  it('replaces keyword-only topics with clusters and keeps trend + complaints', () => {
    const s = summarizeListening(hits, clusters)!;
    expect(s.source).toBe('clusters');
    expect(s.top_topics[0]).toMatchObject({ topic: 'kettle', mentions: 6, trend: 'up' });
    expect(s.top_questions).toContain('does it ship to Jeddah?');
    expect(s.top_complaints![0]).toMatchObject({ topic: 'broken on arrival', trend: 'down' });
  });

  it('falls back to keyword counts without clusters', () => {
    const s = summarizeListening(hits)!;
    expect(s.source).toBe('keywords');
    expect(s.top_topics[0]).toEqual({ topic: 'brand', mentions: 1 });
  });

  it('renders trend marks and complaints in the pack text', () => {
    const pack = buildStrategyEvidencePack({
      now: NOW,
      days: 30,
      scored: [],
      listening: summarizeListening(hits, clusters),
    });
    const text = pack ? evidencePackText(pack) : null;
    expect(text).not.toBeNull();
    expect(text!).toContain('↑');
    expect(text!).toContain('broken on arrival');
  });
});

describe('generation angle from clusters', () => {
  it('picks the best matching audience question and notes a rising trend', () => {
    const match = bestClusterForProduct(
      [
        cluster(),
        cluster({
          key: 'Q:k',
          kind: 'QUESTION',
          label: 'is the kettle noisy?',
          terms: ['kettle', 'noisy'],
        }),
      ],
      { name: 'Blue Kettle' },
    );
    expect(match!.kind).toBe('question');
    const text = generationAngleText({
      pick: null,
      listening: {
        kind: 'question',
        text: match!.cluster.label,
        mentions: 6,
        trend: 'up',
        source: 'cluster',
      },
    } as never);
    expect(text).toContain('is the kettle noisy?');
    expect(text).toContain('rising this week');
  });
});
