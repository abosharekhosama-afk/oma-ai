import { describe, expect, it } from 'vitest';
import { basedOnItems, type GenerationContextView } from '../../apps/web/src/lib/content-ai';

const ctx: GenerationContextView = {
  examples: [
    {
      content_id: 'c1',
      tier: 'same_format',
      channel: 'instagram',
      format: 'REEL',
      score: 180,
      hook: 'Stop scrolling!',
      metrics: 'reach 3K',
      why: 'Reels do well',
    },
  ],
  pick: {
    reasons: [{ code: 'store_trending', label: { en: 'Trending', ar: 'رائج' } }],
    recommended_format: 'REEL',
    week_start: '2026-12-13',
  },
  listening: { kind: 'question', text: 'Does it work?', mentions: 2 },
};

describe('basedOnItems', () => {
  it('is empty with no context', () => {
    expect(basedOnItems(null, 'ar')).toEqual([]);
    expect(basedOnItems({ examples: [], pick: null, listening: null }, 'en')).toEqual([]);
  });

  it('lists reason, format, audience question and example count in the UI language', () => {
    const ar = basedOnItems(ctx, 'ar');
    expect(ar.map((i) => i.kind)).toEqual(['reason', 'format', 'question', 'examples']);
    expect(ar[0]!.text).toBe('رائج');
    expect(basedOnItems(ctx, 'en')[0]!.text).toBe('Trending');
    expect(ar[3]!.text).toBe('1');
  });
});
