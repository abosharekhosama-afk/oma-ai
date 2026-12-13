import { describe, expect, it } from 'vitest';
import { buildBrandContext, emptyBrandContext } from './brand-context';
import { PROVIDER_UNSUPPORTED_KEYWORDS, strictSchemaIssues } from './contracts';
import {
  formatSpec,
  lengthBudget,
  normalizePostContentType,
  POST_CONTENT_TYPES,
} from './generation';
import {
  buildPostContract,
  clampPostVariantCount,
  composePostCaption,
  deterministicPostGeneration,
  moderatePostGeneration,
  normalizePostTone,
  postGenerationMaxOutputTokens,
  postOutputForContract,
} from './post-generation';
import { AI_PROPOSAL_BANNER } from './proposal';
import type { ProductContentContext } from '../strategy/content-context';

const brand = buildBrandContext({
  tenantId: 't1',
  brandId: 'b1',
  brandName: 'Velvet',
  profile: {
    id: 'p1',
    tenantId: 't1',
    brandId: 'b1',
    status: 'APPROVED',
    sectionsJson: JSON.stringify({
      overview: { description: 'Organic skincare' },
      banned_words: ['miracle'],
    }),
  },
  claims: [],
});
const generic = emptyBrandContext({ tenantId: 't1', brandId: 'b1', brandName: 'Velvet' });

const product: ProductContentContext = {
  brand_product_id: 'bp1',
  discovered_product_id: 'dp1',
  name: 'Aloe Face Cream',
  description: 'Daily moisturizer.',
  category: 'Skincare',
  price: '75',
  compare_at_price: null,
  currency: 'SAR',
  discount_pct: null,
  availability: 'InStock',
  attributes: [],
  media_count: 3,
  post_media_count: 0,
  source_url: null,
};

function keysDeep(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => keysDeep(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'properties') out.add(k);
      keysDeep(v, out);
    }
  }
  return out;
}

describe('formatSpec', () => {
  it('covers every format with aspect ratio and structure bounds', () => {
    const reel = formatSpec('instagram', 'REEL');
    expect(reel).toMatchObject({ channel: 'instagram', contentType: 'REEL', aspectRatio: '9:16' });
    expect(reel.reel).toMatchObject({ recommendedSeconds: 20, minScenes: 3, maxScenes: 7 });
    expect(reel.carousel).toBeNull();

    const carousel = formatSpec('instagram', 'CAROUSEL');
    expect(carousel.aspectRatio).toBe('4:5');
    expect(carousel.carousel).toEqual({ minSlides: 3, maxSlides: 10, recommendedSlides: 5 });

    const story = formatSpec('instagram', 'STORY');
    expect(story.story).toMatchObject({ minFrames: 2, maxFrames: 6, frameTextMax: 120 });
    expect(story.captionMax).toBeLessThanOrEqual(500);

    expect(formatSpec('x', 'CAROUSEL').carousel?.maxSlides).toBe(4);
    expect(formatSpec('tiktok', 'POST').aspectRatio).toBe('9:16');
    expect(formatSpec('linkedin', 'STATIC').aspectRatio).toBe('1.91:1');
    expect(formatSpec('youtube', 'REEL').reel?.maxSeconds).toBe(60);
    // Caption/hashtag limits come from channelLimits.
    expect(formatSpec('x', 'POST')).toMatchObject({ captionMax: 280, hashtagMax: 3 });
  });

  it('normalizes formats, defaulting unknown ones to POST', () => {
    expect(normalizePostContentType('video')).toBe('REEL');
    expect(normalizePostContentType('carousel')).toBe('CAROUSEL');
    expect(normalizePostContentType('weird')).toBe('POST');
    expect(normalizePostContentType(null)).toBe('POST');
    for (const t of POST_CONTENT_TYPES) expect(formatSpec('facebook', t).contentType).toBe(t);
  });
});

describe('post generation contract', () => {
  for (const type of POST_CONTENT_TYPES) {
    for (const language of ['en', 'ar'] as const) {
      it(type + ' / ' + language + ': strict provider schema and valid template output', () => {
        const spec = formatSpec('instagram', type);
        const maxChars = lengthBudget('medium', spec);
        const contract = buildPostContract({
          contentType: type,
          spec,
          maxChars,
          brand,
          language,
          variantCount: 2,
          extraLanguageIgnore: [product.name],
        });
        const schema = contract.jsonSchema();
        expect(strictSchemaIssues(schema)).toEqual([]);
        const keys = keysDeep(schema);
        for (const k of PROVIDER_UNSUPPORTED_KEYWORDS) expect(keys.has(k), k).toBe(false);

        const value = deterministicPostGeneration({
          contentType: type,
          spec,
          language,
          brand,
          product,
          tone: 'bold',
          variantCount: 2,
          maxChars,
        });
        const parsed = contract.parse(postOutputForContract(value));
        expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.contentType).toBe(type);
        expect(parsed.value.variants).toHaveLength(2);
        const v = parsed.value.variants[0]!;
        if (type === 'REEL') expect(v.scenes.length).toBeGreaterThanOrEqual(3);
        if (type === 'CAROUSEL') {
          expect(v.slides.length).toBeGreaterThan(0);
          expect(v.ctaSlide).not.toBe('');
        }
        if (type === 'STORY') expect(v.frames.some((f) => f.stickerPrompt)).toBe(true);
        if (type === 'POST' || type === 'STATIC') expect(v.mediaBrief).not.toBe('');
      });
    }
  }

  it('rejects prices without a grounding ref, wrong language and extra variants', () => {
    const spec = formatSpec('instagram', 'POST');
    const contract = buildPostContract({
      contentType: 'POST',
      spec,
      maxChars: 500,
      brand: generic,
      language: 'en',
      variantCount: 1,
    });
    const variant = {
      hook: 'Meet our cream',
      caption: 'Only 75 SAR today',
      cta: 'Shop now',
      hashtags: ['#velvet'],
      mediaBrief: '',
      rationale: '',
      factual: false,
      groundingRefs: [],
    };
    const envelope = {
      promptId: 'oma.post_generation',
      promptVersion: '1',
      schemaVersion: '2',
      language: 'en',
      sourceVersion: 'none',
      banner: AI_PROPOSAL_BANNER,
      contentType: 'POST',
      warnings: [],
    };
    expect(contract.parse({ ...envelope, variants: [variant] }).ok).toBe(false);
    const clean = { ...variant, caption: 'Soft skin every day' };
    expect(contract.parse({ ...envelope, variants: [clean] }).ok).toBe(true);
    expect(contract.parse({ ...envelope, variants: [clean, clean] }).ok).toBe(false);
    expect(
      contract.parse({ ...envelope, variants: [{ ...clean, caption: 'بشرة ناعمة كل يوم' }] }).ok,
    ).toBe(false);
    // Reel fields are not allowed on a POST.
    expect(contract.parse({ ...envelope, variants: [{ ...clean, scenes: [] }] }).ok).toBe(false);
  });

  it('moderation drops variants with banned words anywhere in the script', () => {
    const spec = formatSpec('instagram', 'REEL');
    const value = deterministicPostGeneration({
      contentType: 'REEL',
      spec,
      language: 'en',
      brand,
      variantCount: 2,
      maxChars: 500,
    });
    value.variants[0]!.scenes[1]!.voiceover = 'A miracle in a jar';
    const out = moderatePostGeneration(value, brand);
    expect(out.dropped).toBe(1);
    expect(out.value.variants).toHaveLength(1);
    expect(out.warnings[0]).toMatch(/^banned_claim:/);
  });

  it('composes a publishable caption within the limit', () => {
    const spec = formatSpec('instagram', 'POST');
    const v = deterministicPostGeneration({
      contentType: 'POST',
      spec,
      language: 'en',
      brand,
      product,
      variantCount: 1,
      maxChars: 400,
    }).variants[0]!;
    const caption = composePostCaption(v, 'POST', spec.captionMax);
    expect(caption).toContain(v.caption);
    expect(caption).toContain(v.cta);
    expect(caption).toContain('#Velvet');
    expect(composePostCaption(v, 'POST', 40).length).toBeLessThanOrEqual(40);
  });

  it('budgets output tokens and clamps variants and tone', () => {
    expect(postGenerationMaxOutputTokens('REEL', 'ar', 2)).toBe(2600);
    expect(postGenerationMaxOutputTokens('CAROUSEL', 'en', 2)).toBe(2200);
    expect(postGenerationMaxOutputTokens('POST', 'en', 2)).toBe(1600);
    expect(postGenerationMaxOutputTokens('REEL', 'ar', 3)).toBe(3000);
    expect(clampPostVariantCount(undefined)).toBe(2);
    expect(clampPostVariantCount(9)).toBe(3);
    expect(clampPostVariantCount(0)).toBe(1);
    expect(normalizePostTone('BOLD')).toBe('bold');
    expect(normalizePostTone('angry')).toBeNull();
  });
});
