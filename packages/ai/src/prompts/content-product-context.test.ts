import { describe, expect, it } from 'vitest';
import { PRODUCT_GROUNDING_REF, type BrandContext, type ProductContentContext } from '@oma/domain';
import { buildContentGenerationPrompt, PRODUCT_DATA_OPEN } from './content-generation';

const brand = {
  brandName: 'Velvet',
  usedApprovedProfile: false,
  groundingRefs: [],
  compactText: 'Brand: Velvet',
  profileVersionId: null,
  languages: ['ar'],
} as unknown as BrandContext;

const product: ProductContentContext = {
  brand_product_id: 'bp1',
  discovered_product_id: 'dp1',
  name: 'Aloe Face Cream',
  description: 'Daily moisturizer with aloe vera.',
  category: 'Skincare',
  price: '75',
  compare_at_price: '100',
  currency: 'SAR',
  discount_pct: 25,
  availability: 'InStock',
  attributes: [{ label: 'size', value: '50ml' }],
  media_count: 3,
  post_media_count: 1,
  source_url: 'https://velvet.example/p/aloe',
};

describe('content prompt product context (content loop phase 1)', () => {
  it('omits product and format blocks when absent', () => {
    const plain = buildContentGenerationPrompt({ kind: 'caption', language: 'ar', brand });
    expect(plain.user).not.toContain(PRODUCT_DATA_OPEN);
    expect(plain.system).not.toContain('specific catalog product');
    expect(plain.user).not.toContain('contentType=');
  });

  it('injects real product facts and the format guidance', () => {
    const prompt = buildContentGenerationPrompt({
      kind: 'caption',
      language: 'ar',
      brand,
      product,
      contentType: 'REEL',
    });
    expect(prompt.user).toContain('product=Aloe Face Cream');
    expect(prompt.user).toContain('price=75 SAR');
    expect(prompt.user).toContain('regularPrice=100 SAR (discount 25%)');
    expect(prompt.user).toContain('attributes=size: 50ml');
    expect(prompt.user).toContain('contentType=REEL');
    expect(prompt.system).toContain('Format REEL');
    expect(prompt.system).toContain('never invent prices');
    // Product data is fenced as data and sits before the untrusted user input.
    expect(prompt.user.indexOf(PRODUCT_DATA_OPEN)).toBeLessThan(
      prompt.user.indexOf('---BEGIN UNTRUSTED USER INPUT'),
    );
    // No approved profile: the product ref is not offered.
    expect(prompt.user).not.toContain('[' + PRODUCT_GROUNDING_REF + ']');
  });

  it('offers the product grounding ref only with an approved profile', () => {
    const grounded = {
      ...brand,
      usedApprovedProfile: true,
      groundingRefs: [
        { ref: PRODUCT_GROUNDING_REF, kind: 'profile', sourceId: 'product:dp1', label: 'x' },
      ],
    } as unknown as BrandContext;
    const prompt = buildContentGenerationPrompt({
      kind: 'caption',
      language: 'en',
      brand: grounded,
      product,
    });
    expect(prompt.user).toContain('product=Aloe Face Cream [' + PRODUCT_GROUNDING_REF + ']');
    expect(prompt.system).toContain(PRODUCT_GROUNDING_REF);
  });

  it('skips format guidance for hashtags and alt text', () => {
    const tags = buildContentGenerationPrompt({
      kind: 'hashtags',
      language: 'en',
      brand,
      contentType: 'CAROUSEL',
    });
    expect(tags.system).not.toContain('Format CAROUSEL');
  });
});
