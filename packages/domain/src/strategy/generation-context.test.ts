import { describe, expect, it } from 'vitest';
import {
  ANGLE_OPEN,
  TOP_EXAMPLES_MAX_CHARS,
  TOP_EXAMPLE_MIN_SCORE,
  angleReasons,
  angleSummaryItems,
  extractHook,
  generationAngleText,
  pickListeningAngle,
  selectTopExamples,
  topExamplesText,
  type ExampleCandidate,
} from './generation-context';

let n = 0;
function cand(over: Partial<ExampleCandidate> = {}): ExampleCandidate {
  n += 1;
  return {
    contentItemId: 'c' + n,
    channel: 'instagram',
    contentType: 'REEL',
    score: 150,
    caption: 'Caption number ' + n + ' with enough words to qualify.',
    publishedAt: new Date('2026-12-01T10:00:00Z'),
    reach: 3200,
    likes: 100,
    comments: 20,
    ...over,
  };
}

describe('extractHook', () => {
  it('takes the first sentence of the first non-empty line', () => {
    expect(extractHook('\n  Stop scrolling! Then read more.\nSecond line')).toBe('Stop scrolling!');
    expect(extractHook('هل جربت هذا؟ اكتشفه الآن')).toBe('هل جربت هذا؟');
  });
});

describe('selectTopExamples', () => {
  it('ranks by score, same platform+format first, then platform, then brand', () => {
    const list = [
      cand({ contentItemId: 'fmt-low', score: 130 }),
      cand({ contentItemId: 'fmt-high', score: 220 }),
      cand({ contentItemId: 'plat', contentType: 'IMAGE', score: 400 }),
      cand({ contentItemId: 'other', channel: 'tiktok', score: 450 }),
    ];
    const out = selectTopExamples({ candidates: list, channel: 'instagram', contentType: 'REEL' });
    expect(out.map((e) => e.contentItemId)).toEqual(['fmt-high', 'fmt-low', 'plat']);
    expect(out.map((e) => e.tier)).toEqual(['same_format', 'same_format', 'same_platform']);
  });

  it('falls back to the brand overall when nothing matches the platform', () => {
    const out = selectTopExamples({
      candidates: [cand({ channel: 'tiktok', score: 180 })],
      channel: 'instagram',
      contentType: 'REEL',
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.tier).toBe('brand');
  });

  it('requires a score strictly above the minimum and a real caption', () => {
    const out = selectTopExamples({
      candidates: [
        cand({ score: TOP_EXAMPLE_MIN_SCORE }),
        cand({ score: 99 }),
        cand({ score: null }),
        cand({ score: 300, caption: 'short' }),
        cand({ score: 300, caption: null }),
      ],
      channel: 'instagram',
      contentType: 'REEL',
    });
    expect(out).toEqual([]);
  });

  it('never returns the slot itself or duplicate captions, and caps at 3', () => {
    const dup = 'Exactly the same caption text here.';
    const out = selectTopExamples({
      candidates: [
        cand({ contentItemId: 'self', score: 500 }),
        cand({ contentItemId: 'a', caption: dup, score: 300 }),
        cand({ contentItemId: 'b', caption: dup, score: 290 }),
        cand({ contentItemId: 'c', score: 280 }),
        cand({ contentItemId: 'd', score: 270 }),
        cand({ contentItemId: 'e', score: 260 }),
      ],
      channel: 'instagram',
      contentType: 'REEL',
      excludeContentId: 'self',
    });
    expect(out.map((e) => e.contentItemId)).toEqual(['a', 'c', 'd']);
  });

  it('trims long captions and reports measured metrics only', () => {
    const [e] = selectTopExamples({
      candidates: [cand({ caption: 'Hook line. ' + 'x'.repeat(600), reach: 3200, shares: null })],
      channel: 'instagram',
      contentType: 'REEL',
    });
    expect(e!.caption.length).toBeLessThanOrEqual(280);
    expect(e!.hook).toBe('Hook line.');
    expect(e!.metrics).toContain('reach 3.2K');
    expect(e!.metrics).not.toContain('share');
    expect(e!.why.length).toBeGreaterThan(0);
  });
});

describe('topExamplesText', () => {
  it('is null without examples and bounded with many', () => {
    expect(topExamplesText([])).toBeNull();
    const examples = selectTopExamples({
      candidates: [cand({ score: 300 }), cand({ score: 290 }), cand({ score: 280 })],
      channel: 'instagram',
      contentType: 'REEL',
    });
    const text = topExamplesText(examples)!;
    expect(text).toContain('Example 1');
    expect(text).toContain('why it worked:');
    expect(text.length).toBeLessThanOrEqual(TOP_EXAMPLES_MAX_CHARS);
    expect(topExamplesText(examples, 10)).toBeNull();
  });
});

describe('angle helpers', () => {
  const reason = (code: string) => ({
    code,
    weight: 5,
    label: { en: code + ' en', ar: code + ' ar' },
  });

  it('keeps only meaningful reasons, most important first, max 3', () => {
    const out = angleReasons([
      reason('rich_details'),
      reason('has_media'),
      reason('high_performance'),
      reason('store_trending'),
      reason('discount'),
    ] as never);
    expect(out.map((r) => r.code)).toEqual(['store_trending', 'high_performance', 'discount']);
    expect(angleReasons(null)).toEqual([]);
  });

  it('matches the audience question by product keywords', () => {
    const angle = pickListeningAngle(
      [
        { content: 'Love shoes in general!' },
        {
          content: 'Does the aloe face cream work on oily skin? Asking for a friend',
          likeCount: 3,
        },
        { content: 'Is shipping free?' },
      ],
      { name: 'Aloe Face Cream', category: 'Skincare' },
    );
    expect(angle?.kind).toBe('question');
    expect(angle?.text).toContain('oily skin?');
  });

  it('falls back to a topic and returns null without a match', () => {
    const topic = pickListeningAngle(
      [{ content: 'Using aloe cream daily #skincare', matchedKeywordsJson: '["aloe"]' }],
      { name: 'Aloe Face Cream', category: null },
    );
    expect(topic?.kind).toBe('topic');
    expect(
      pickListeningAngle([{ content: 'unrelated text?' }], { name: 'Aloe Face Cream' }),
    ).toBeNull();
    expect(pickListeningAngle([{ content: 'aloe?' }], { name: '' })).toBeNull();
  });

  it('renders prompt text and UI summary; null when empty', () => {
    expect(generationAngleText(null)).toBeNull();
    expect(generationAngleText({ pick: null, listening: null })).toBeNull();
    const angle = {
      pick: {
        reasons: [{ code: 'store_trending', label: { en: 'Trending', ar: 'رائج' } }],
        recommendedFormat: 'REEL',
        weekStart: '2026-12-13',
      },
      listening: { kind: 'question' as const, text: 'Does it work?', mentions: 2 },
    };
    const text = generationAngleText(angle)!;
    expect(text).toContain('Trending [store_trending]');
    expect(text).toContain('REEL');
    expect(text).toContain('Answer this audience question');
    expect(ANGLE_OPEN).toContain('untrusted');
    expect(angleSummaryItems(angle, 'ar').map((i) => i.kind)).toEqual([
      'reason',
      'format',
      'question',
    ]);
    expect(angleSummaryItems(angle, 'ar')[0]!.text).toBe('رائج');
  });
});
