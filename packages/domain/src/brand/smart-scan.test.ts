import { describe, expect, it } from 'vitest';
import {
  computeScanCoverage,
  contentHasSettled,
  CrawlFrontier,
  crawlPriorityTier,
  diffPageHashes,
  frontierKey,
  staticDataSufficient,
} from './smart-scan';

describe('crawlPriorityTier', () => {
  it('orders product/pricing before category before about before archive', () => {
    expect(crawlPriorityTier('https://shop.example/products/blue-shirt')).toBe(0);
    expect(crawlPriorityTier('https://shop.example/pricing')).toBe(0);
    expect(crawlPriorityTier('https://shop.example/collections/shirts')).toBe(1);
    expect(crawlPriorityTier('https://shop.example/about-us')).toBe(2);
    expect(crawlPriorityTier('https://shop.example/contact')).toBe(2);
    expect(crawlPriorityTier('https://shop.example/blog/hello')).toBe(4);
    expect(crawlPriorityTier('https://shop.example/privacy')).toBe(4);
  });
});

describe('frontierKey', () => {
  it('collapses www, scheme, tracking params, fragments and trailing slash', () => {
    const a = frontierKey('http://www.shop.example/products/x/?utm_source=ad#reviews');
    const b = frontierKey('https://shop.example/products/x');
    expect(a).toBe(b);
  });
});

describe('CrawlFrontier', () => {
  it('dedupes canonical variants and counts them', () => {
    const f = new CrawlFrontier();
    expect(f.push('https://shop.example/products/x', 1)).toBe(true);
    expect(f.push('http://www.shop.example/products/x/?utm_medium=email', 1)).toBe(false);
    expect(f.discovered).toBe(2);
    expect(f.deduped).toBe(1);
    expect(f.size).toBe(1);
  });

  it('shifts highest priority first, FIFO within tier', () => {
    const f = new CrawlFrontier();
    f.push('https://shop.example/blog/post', 1);
    f.push('https://shop.example/about', 1);
    f.push('https://shop.example/products/a', 1);
    f.push('https://shop.example/products/b', 1);
    f.push('https://shop.example/collections/all', 1);
    expect(f.shift()?.url).toContain('/products/a');
    expect(f.shift()?.url).toContain('/products/b');
    expect(f.shift()?.url).toContain('/collections/all');
    expect(f.shift()?.url).toContain('/about');
    expect(f.shift()?.url).toContain('/blog/post');
    expect(f.shift()).toBeUndefined();
  });

  it('snapshot/restore resumes queue, seen set and counters', () => {
    const f = new CrawlFrontier();
    f.push('https://shop.example/products/a', 1);
    f.push('https://shop.example/blog/post', 2);
    f.push('https://shop.example/products/a?utm_source=x', 1);
    f.shift();
    const restored = CrawlFrontier.restore(f.snapshot());
    expect(restored.size).toBe(1);
    expect(restored.discovered).toBe(3);
    expect(restored.deduped).toBe(1);
    expect(restored.push('https://www.shop.example/products/a', 1)).toBe(false);
    expect(restored.shift()?.url).toContain('/blog/post');
  });
});

describe('computeScanCoverage', () => {
  it('reports coverage and accounted percentages over unique URLs', () => {
    const report = computeScanCoverage({
      discovered: 110,
      scanned: 90,
      unchanged: 5,
      failed: 3,
      deduped: 10,
      skippedRobots: 2,
      remaining: 0,
    });
    expect(report.discovered).toBe(100);
    expect(report.coverage_percent).toBe(95);
    expect(report.accounted_percent).toBe(100);
    expect(report.complete).toBe(true);
  });

  it('marks incomplete when frontier remains', () => {
    const report = computeScanCoverage({
      discovered: 10,
      scanned: 4,
      failed: 0,
      deduped: 0,
      skippedRobots: 0,
      remaining: 6,
    });
    expect(report.coverage_percent).toBe(40);
    expect(report.complete).toBe(false);
  });
});

describe('diffPageHashes', () => {
  it('classifies changed, added, removed and unchanged', () => {
    const prev = new Map([
      ['https://a.example/1', 'h1'],
      ['https://a.example/2', 'h2'],
      ['https://a.example/3', 'h3'],
    ]);
    const curr = new Map([
      ['https://a.example/1', 'h1'],
      ['https://a.example/2', 'h2-new'],
      ['https://a.example/4', 'h4'],
    ]);
    const diff = diffPageHashes(prev, curr);
    expect(diff.unchanged).toEqual(['https://a.example/1']);
    expect(diff.changed).toEqual(['https://a.example/2']);
    expect(diff.added).toEqual(['https://a.example/4']);
    expect(diff.removed).toEqual(['https://a.example/3']);
  });
});

describe('staticDataSufficient', () => {
  it('accepts JSON-LD product pages without rendering', () => {
    const html = '<script type="application/ld+json">{"@type":"Product","name":"x"}</script>';
    expect(staticDataSufficient({ html, productCount: 1 })).toBe(true);
  });

  it('rejects thin shells', () => {
    expect(staticDataSufficient({ html: '<div id="root"></div>', productCount: 0 })).toBe(false);
  });
});

describe('contentHasSettled', () => {
  it('requires a stable window', () => {
    expect(
      contentHasSettled([
        { atMs: 0, contentLength: 1000, textLength: 500 },
        { atMs: 300, contentLength: 1000, textLength: 500 },
      ]),
    ).toBe(false);
    expect(
      contentHasSettled([
        { atMs: 0, contentLength: 1000, textLength: 500 },
        { atMs: 700, contentLength: 1002, textLength: 501 },
      ]),
    ).toBe(true);
    expect(
      contentHasSettled([
        { atMs: 0, contentLength: 1000, textLength: 500 },
        { atMs: 700, contentLength: 2000, textLength: 900 },
      ]),
    ).toBe(false);
  });
});
