import { describe, expect, it } from 'vitest';
import { ProductCatalogAccumulator } from './product-catalog';
import {
  acceptLanguageForLocale,
  assessExtractedProduct,
  detectActivityMismatch,
} from './product-quality';
import type { ExtractedProduct } from './product-values';

const complete: ExtractedProduct = {
  kind: 'PRODUCT',
  name: 'Winter Coat',
  category: 'Fashion',
  priceAmount: '199',
  priceCurrency: 'ILS',
  media: [{ kind: 'IMAGE', url: 'https://shop.test/coat.jpg' }],
  sourceUrl: 'https://shop.test/products/winter-coat',
};

describe('product quality gate (OMA-005)', () => {
  it('classifies store locations and rejects them from the catalog', () => {
    const location: ExtractedProduct = {
      kind: 'PRODUCT',
      name: 'Seattle Pike Place',
      sourceUrl: 'https://coffee.test/store-locator/seattle-pike-place',
      attributes: [{ label: 'address', value: '1912 Pike Pl' }],
    };
    expect(assessExtractedProduct(location).classification).toBe('STORE_LOCATION');
    const catalog = new ProductCatalogAccumulator();
    expect(catalog.add(location)).toBeNull();
    expect(catalog.size).toBe(0);
    expect(catalog.rejectedStoreLocations).toBe(1);
  });

  it('keeps a priced item on a store page as a product', () => {
    const priced = { ...complete, sourceUrl: 'https://shop.test/locations/coat' };
    expect(assessExtractedProduct(priced).classification).toBe('PRODUCT');
  });

  it('marks incomplete products with exact missing fields and tags them', () => {
    const incomplete: ExtractedProduct = { kind: 'PRODUCT', name: 'Sofa', category: 'Home' };
    const quality = assessExtractedProduct(incomplete);
    expect(quality.classification).toBe('INCOMPLETE_PRODUCT');
    expect(quality.missingFields).toEqual(['price', 'currency', 'image']);
    const catalog = new ProductCatalogAccumulator();
    const entry = catalog.add(incomplete);
    expect(entry?.product.attributes).toContainEqual({
      label: 'quality',
      value: 'incomplete:price,currency,image',
    });
  });

  it('accepts complete products and services', () => {
    expect(assessExtractedProduct(complete)).toMatchObject({ complete: true });
    expect(assessExtractedProduct({ kind: 'SERVICE', name: 'Whitening' }).complete).toBe(true);
  });

  it('honors brand locale in Accept-Language, Arabic first by default', () => {
    expect(acceptLanguageForLocale('ar')).toBe('ar,en;q=0.8');
    expect(acceptLanguageForLocale(null)).toBe('ar,en;q=0.8');
    expect(acceptLanguageForLocale('en-US')).toBe('en,ar;q=0.8');
  });

  it('detects dominant activity mismatch (home content for a fashion brand)', () => {
    const mismatch = detectActivityMismatch({
      brandText: 'متجر لينا للأزياء',
      extractedTexts: ['Furniture Sofa', 'Kitchen Cabinet', 'Home Wardrobe', 'Fashion Dress'],
    });
    expect(mismatch.detected).toBe(true);
    expect(mismatch.brandFamily).toBe('fashion');
    expect(mismatch.extractedFamily).toBe('home');
  });

  it('does not flag matching or unknown activity', () => {
    expect(
      detectActivityMismatch({
        brandText: 'قهوة دارنا',
        extractedTexts: ['Coffee Latte', 'Cafe Menu'],
      }).detected,
    ).toBe(false);
    expect(
      detectActivityMismatch({ brandText: 'Acme', extractedTexts: ['Furniture Sofa'] }).detected,
    ).toBe(false);
  });

  it('re-assesses stored Arabic store locations on read (OMA-005 existing data)', () => {
    const stored: ExtractedProduct = {
      kind: 'PRODUCT',
      name: 'ستاربكس فرع مول العرب',
      description: 'العنوان: مول العرب، ساعات العمل 8 صباحًا – 11 مساءً',
      category: 'Stores',
      priceAmount: '0.00',
      sourceUrl: 'https://coffee.test/ar/stores/mall-of-arabia',
      attributes: [{ label: 'العنوان', value: 'مول العرب' }],
    };
    expect(assessExtractedProduct(stored).classification).toBe('STORE_LOCATION');
    // Zero price alone is missing, not complete.
    const zeroPriced = { ...complete, priceAmount: '0' };
    expect(assessExtractedProduct(zeroPriced).missingFields).toContain('price');
  });

  it('detects Spanish home catalog mismatch from names/categories/descriptions', () => {
    const mismatch = detectActivityMismatch({
      brandText: 'متجر لينا للأزياء',
      extractedTexts: [
        'Estantería KALLAX Muebles de almacenaje para el hogar',
        'Sofá cama para el salón',
        'Mesa de comedor y sillas de cocina',
        'Lámpara de escritorio Decoración',
      ],
    });
    expect(mismatch.detected).toBe(true);
    expect(mismatch.extractedFamily).toBe('home');
  });
});
