import { describe, expect, it } from 'vitest';
import { computeNormalizedScores, type ScorablePostInput } from '../analytics/normalized-score';
import {
  EVIDENCE_PACK_MAX_CHARS,
  buildStrategyEvidencePack,
  clampEvidenceDays,
  evidencePackText,
  summarizeListening,
} from './evidence-pack';
import { orderFormatsByEvidence } from './plan-work-requests';

const now = new Date('2026-12-13T12:00:00Z');

function post(id: string, over: Partial<ScorablePostInput> = {}): ScorablePostInput {
  return {
    id,
    publishedAt: new Date('2026-12-01T10:00:00Z'),
    channel: 'instagram',
    contentType: 'REEL',
    likes: 100,
    reach: 1000,
    followers: 1000,
    source: 'd7',
    ...over,
  };
}

const scored = computeNormalizedScores([
  post('r1', { likes: 300, reach: 3000, pillarKey: 'edu', brandProductId: 'p1' }),
  post('r2', { likes: 300, reach: 3000, pillarKey: 'edu', brandProductId: 'p1' }),
  post('c1', { contentType: 'CAROUSEL', likes: 100, pillarKey: 'promo', brandProductId: 'p2' }),
  post('c2', { contentType: 'CAROUSEL', likes: 100, pillarKey: 'promo', brandProductId: 'p2' }),
  post('s1', {
    contentType: 'STATIC',
    likes: 20,
    reach: 200,
    pillarKey: 'bts',
    brandProductId: 'p3',
  }),
  post('s2', {
    contentType: 'STATIC',
    likes: 20,
    reach: 200,
    pillarKey: 'bts',
    brandProductId: 'p3',
  }),
]);

describe('strategy evidence pack', () => {
  it('is null with no measured data (prompts stay unchanged)', () => {
    expect(buildStrategyEvidencePack({ now, windowDays: 60, scored: [] })).toBeNull();
    expect(evidencePackText(null)).toBeNull();
  });

  it('clamps the window to 30–90 days', () => {
    expect(clampEvidenceDays(undefined)).toBe(60);
    expect(clampEvidenceDays(7)).toBe(30);
    expect(clampEvidenceDays('400')).toBe(90);
  });

  it('lists best and weakest groups with labels, times, audience and listening', () => {
    const pack = buildStrategyEvidencePack({
      now,
      windowDays: 60,
      scored,
      productNames: new Map([['p1', 'Blue Kettle']]),
      pillarLabels: { edu: 'Education' },
      bestTimes: [
        { network: 'INSTAGRAM', dayOfWeek: 2, minuteOfDay: 19 * 60 + 30, score: 0.9 },
        { network: 'facebook', dayOfWeek: 5, minuteOfDay: 12 * 60, score: 0.5 },
      ],
      audience: [{ network: 'instagram', followers: 1100, followersStart: 1000 }],
      listening: summarizeListening([
        {
          content: 'Do you ship to Jeddah? love the #bluekettle',
          sentiment: 'POSITIVE',
          matchedKeywordsJson: '["kettle"]',
          likeCount: 5,
        },
        { content: 'هل يتوفر بلون أسود؟', sentiment: 'NEUTRAL', matchedKeywordsJson: '["kettle"]' },
        { content: 'broke after a week', sentiment: 'NEGATIVE' },
      ]),
    })!;
    expect(pack.formats.top[0]!.key).toBe('REEL');
    expect(pack.formats.bottom.map((g) => g.key)).toEqual(['STATIC']);
    expect(pack.products.top[0]!.label).toBe('Blue Kettle');
    expect(pack.pillars.top[0]!.label).toBe('Education');
    expect(pack.best_times[0]).toEqual({ network: 'instagram', weekday: 'Tue', time: '19:30' });
    expect(pack.audience[0]!.growth_pct).toBe(10);
    expect(pack.listening!.sentiment).toEqual({
      positive_pct: 33,
      neutral_pct: 33,
      negative_pct: 33,
    });
    expect(pack.listening!.top_topics[0]).toEqual({ topic: 'kettle', mentions: 2 });
    expect(pack.listening!.top_questions).toContain('Do you ship to Jeddah?');
    expect(pack.listening!.top_questions).toContain('هل يتوفر بلون أسود؟');
    const text = evidencePackText(pack)!;
    expect(text).toContain('Formats — best: REEL');
    expect(text).toContain('weakest: STATIC');
    expect(text).toContain('instagram Tue 19:30');
    expect(text).toContain('instagram 1100 followers (+10%)');
    expect(text.length).toBeLessThanOrEqual(EVIDENCE_PACK_MAX_CHARS);
  });

  it('keeps the text bounded no matter how much listening text there is', () => {
    const hits = Array.from({ length: 400 }, (_, i) => ({
      content: 'Question number ' + i + ' ' + 'x'.repeat(300) + '?',
      sentiment: 'NEUTRAL',
      matchedKeywordsJson: JSON.stringify(['topic' + (i % 50)]),
    }));
    const pack = buildStrategyEvidencePack({
      now,
      windowDays: 90,
      scored,
      listening: summarizeListening(hits),
    })!;
    expect(pack.listening!.top_topics.length).toBeLessThanOrEqual(6);
    expect(pack.listening!.top_questions.length).toBeLessThanOrEqual(3);
    expect(pack.listening!.top_questions.every((q) => q.length <= 140)).toBe(true);
    expect(evidencePackText(pack, 300)!.length).toBeLessThanOrEqual(300);
  });

  it('degrades to listening-only evidence when nothing was published', () => {
    const pack = buildStrategyEvidencePack({
      now,
      windowDays: 30,
      scored: [],
      listening: summarizeListening([{ content: 'nice', sentiment: null }]),
    })!;
    expect(pack.posts_scored).toBe(0);
    expect(pack.listening!.sentiment).toBeNull();
    expect(evidencePackText(pack)).toContain('Listening: 1 mentions');
  });
});

describe('orderFormatsByEvidence (weekly plan)', () => {
  it('puts proven formats first and keeps only plan formats', () => {
    expect(orderFormatsByEvidence(['Carousel', 'Static', 'Reel'], ['REEL', 'CAROUSEL'])).toEqual([
      'Reel',
      'Carousel',
      'Static',
    ]);
    expect(orderFormatsByEvidence(['Static'], ['REEL'])).toEqual(['Static']);
    expect(orderFormatsByEvidence(['A', 'B'], null)).toEqual(['A', 'B']);
  });
});

describe('evidence pack hook / CTA winners', () => {
  const hooks = {
    overall: {
      hook: { type: 'QUESTION', avg_score: 128, posts: 5, ab_wins: 1 },
      cta: { type: 'DM', avg_score: 118, posts: 4, ab_wins: 0 },
    },
    platforms: [
      {
        platform: 'instagram',
        hook: { type: 'QUESTION', avg_score: 130, posts: 4, ab_wins: 1 },
        cta: null,
      },
    ],
  };

  it('carries the winners into the pack and its prompt text', () => {
    const pack = buildStrategyEvidencePack({ now, windowDays: 60, scored, hooks })!;
    expect(pack.hooks?.overall.hook?.type).toBe('QUESTION');
    const text = evidencePackText(pack)!;
    expect(text).toMatch(/question/i);
    expect(text.length).toBeLessThanOrEqual(EVIDENCE_PACK_MAX_CHARS);
  });

  it('leaves the pack unchanged without hook data', () => {
    const plain = buildStrategyEvidencePack({ now, windowDays: 60, scored })!;
    const withNull = buildStrategyEvidencePack({ now, windowDays: 60, scored, hooks: null })!;
    expect(evidencePackText(withNull)).toEqual(evidencePackText(plain));
    expect(plain.hooks).toBeUndefined();
  });
});
