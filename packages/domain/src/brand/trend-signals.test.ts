import { describe, expect, it } from 'vitest';
import {
  detectStoreTrendSignals,
  discriminativeTrendTopics,
  extractTrendTopics,
  productAttributesJson,
  storeTrendSignalsFromAttributes,
  withStoreTrendAttribute,
} from './trend-signals';
import { parseShopifyProducts, parseWooStoreProducts } from './platform-catalog';

describe('store trend signals', () => {
  it('detects English and Arabic merchandising labels', () => {
    expect(detectStoreTrendSignals(['Best-Seller · summer'])).toEqual(['bestseller']);
    expect(detectStoreTrendSignals(['trending_now', 'Top Rated'])).toEqual([
      'trending',
      'top_rated',
    ]);
    expect(detectStoreTrendSignals(['الأكثر مبيعاً'])).toEqual(['bestseller']);
    expect(detectStoreTrendSignals(['ترند', 'منتج مميز', 'رائج'])).toEqual([
      'trending',
      'featured',
    ]);
    expect(detectStoreTrendSignals(['Most Popular', 'hot-sale'])).toEqual(['popular', 'hot']);
    // No false positives on ordinary words.
    expect(detectStoreTrendSignals(['hot sauce', 'مميزات المنتج', 'cotton'])).toEqual([]);
  });

  it('stores signals as a trend_signals attribute and reads legacy tags', () => {
    const attrs = withStoreTrendAttribute([{ label: 'tags', value: 'bestseller · vegan' }]);
    expect(attrs.at(-1)).toEqual({ label: 'trend_signals', value: 'bestseller' });
    expect(storeTrendSignalsFromAttributes(JSON.stringify(attrs))).toEqual(['bestseller']);
    // Old scans (no trend_signals attribute) still work from their tags.
    expect(
      storeTrendSignalsFromAttributes(JSON.stringify([{ label: 'tags', value: 'Featured' }])),
    ).toEqual(['featured']);
    expect(storeTrendSignalsFromAttributes('not json')).toEqual([]);
    expect(storeTrendSignalsFromAttributes(null)).toEqual([]);
  });

  it('keeps Shopify tags, Woo categories and badges through productAttributesJson', () => {
    const [shop] = parseShopifyProducts(
      {
        products: [
          {
            id: 1,
            title: 'Aloe Cream',
            handle: 'aloe',
            tags: ['Best Seller', 'skin'],
            variants: [],
          },
        ],
      },
      'https://shop.example',
    );
    expect(storeTrendSignalsFromAttributes(productAttributesJson(shop!))).toEqual(['bestseller']);
    const [woo] = parseWooStoreProducts(
      [{ id: 2, name: 'Serum', categories: [{ name: 'Skincare' }, { name: 'الأكثر مبيعا' }] }],
      'https://woo.example',
    );
    expect(woo!.merchandisingLabels).toContain('الأكثر مبيعا');
    expect(storeTrendSignalsFromAttributes(productAttributesJson(woo!))).toEqual(['bestseller']);
    expect(
      productAttributesJson({ kind: 'PRODUCT', name: 'X', merchandisingLabels: ['Trending'] }),
    ).toContain('trend_signals');
    expect(productAttributesJson({ kind: 'PRODUCT', name: 'X' })).toBeNull();
  });
});

describe('market trend topics', () => {
  it('extracts repeated, engagement-weighted topics and skips stopwords and brand names', () => {
    const topics = extractTrendTopics(
      [
        { text: 'Our new vitamin serum routine for glowing skin', engagement: 900 },
        { text: 'Serum layering tips: vitamin first', engagement: 300 },
        { text: 'Velvet giveaway today', engagement: 5000 },
        { text: 'Velvet sunscreen', engagement: 10, keywords: ['sunscreen'] },
      ],
      { exclude: ['Velvet'] },
    );
    expect(topics).toContain('serum');
    expect(topics).toContain('vitamin');
    expect(topics).toContain('sunscreen');
    expect(topics).not.toContain('velvet');
    expect(topics).not.toContain('our');
    expect(topics).not.toContain('giveaway');
    expect(extractTrendTopics([])).toEqual([]);
  });

  it('drops topics shared by most products', () => {
    const products = ['Velvet A', 'Velvet B', 'Velvet C', 'Velvet D Serum', 'Velvet E'].map(
      (name) => ({ name }),
    );
    expect(discriminativeTrendTopics(['velvet', 'serum'], products)).toEqual(['serum']);
    expect(discriminativeTrendTopics(['velvet'], products.slice(0, 2))).toEqual(['velvet']);
  });
});
