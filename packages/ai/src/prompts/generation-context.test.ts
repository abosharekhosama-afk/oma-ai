import { describe, expect, it } from 'vitest';
import {
  ANGLE_CLOSE,
  ANGLE_OPEN,
  TOP_EXAMPLES_CLOSE,
  TOP_EXAMPLES_OPEN,
  formatSpec,
  type BrandContext,
} from '@oma/domain';
import { buildContentGenerationPrompt } from './content-generation';
import { buildPostGenerationPrompt } from './post-generation';

const brand = {
  brandName: 'Velvet',
  usedApprovedProfile: false,
  groundingRefs: [],
  compactText: 'Brand: Velvet',
  profileVersionId: null,
  languages: ['ar'],
} as unknown as BrandContext;

const EXAMPLES = 'Example 1 [same platform + format · instagram · REEL]\nopening: Stop scrolling!';
const ANGLE = 'Answer this audience question: "Does it work?"';

describe('post prompt with generation context', () => {
  const base = () => ({
    language: 'en' as const,
    brand,
    spec: formatSpec('instagram', 'REEL'),
    maxChars: 600,
  });

  it('is byte-identical when there is nothing to add', () => {
    const plain = buildPostGenerationPrompt(base());
    expect(buildPostGenerationPrompt({ ...base(), topExamples: null, contentAngle: null })).toEqual(
      plain,
    );
    expect(buildPostGenerationPrompt({ ...base(), topExamples: '  ', contentAngle: '' })).toEqual(
      plain,
    );
    expect(plain.user).not.toContain(TOP_EXAMPLES_OPEN);
    expect(plain.user).not.toContain(ANGLE_OPEN);
  });

  it('adds fenced examples and angle with rules when provided', () => {
    const p = buildPostGenerationPrompt({ ...base(), topExamples: EXAMPLES, contentAngle: ANGLE });
    expect(p.user).toContain(TOP_EXAMPLES_OPEN);
    expect(p.user).toContain(EXAMPLES);
    expect(p.user).toContain(TOP_EXAMPLES_CLOSE);
    expect(p.user).toContain(ANGLE_OPEN);
    expect(p.user).toContain(ANGLE);
    expect(p.user).toContain(ANGLE_CLOSE);
    expect(p.system).toMatch(/example/i);
    expect(p.estimatedTokens).toBeGreaterThan(buildPostGenerationPrompt(base()).estimatedTokens);
  });
});

describe('caption prompt with generation context', () => {
  const base = (kind: 'caption' | 'hashtags' | 'alt') => ({
    kind,
    language: 'en' as const,
    brand,
    channel: 'instagram',
  });

  it('is unchanged without context', () => {
    const plain = buildContentGenerationPrompt(base('caption') as never);
    expect(
      buildContentGenerationPrompt({
        ...base('caption'),
        topExamples: null,
        contentAngle: null,
      } as never),
    ).toEqual(plain);
  });

  it('adds blocks for copy kinds only (not hashtags / alt text)', () => {
    const withCtx = (kind: 'caption' | 'hashtags' | 'alt') =>
      buildContentGenerationPrompt({
        ...base(kind),
        topExamples: EXAMPLES,
        contentAngle: ANGLE,
      } as never);
    expect(withCtx('caption').user).toContain(TOP_EXAMPLES_OPEN);
    expect(withCtx('caption').user).toContain(ANGLE_OPEN);
    expect(withCtx('hashtags').user).not.toContain(TOP_EXAMPLES_OPEN);
    expect(withCtx('alt').user).not.toContain(ANGLE_OPEN);
  });
});
