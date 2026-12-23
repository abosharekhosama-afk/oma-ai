import { describe, expect, it } from 'vitest';
import {
  ScannerRequestQueue,
  analyzePageIntelligence,
  discoverGraphql,
  discoverPageAlternates,
  enrichSchemaWithAi,
  extractionQualityReport,
  extractSchemaItems,
  htmlToCleanMarkdown,
  isReadOnlyGraphqlQuery,
  mergeFieldCandidates,
  mergeProductStrategies,
  parseFeedXml,
  parseSitemapExtensions,
  productChangeEvents,
  semanticDuplicateGroups,
  strategyConfidenceAverage,
} from './scanner-intelligence';
import type { ExtractedProduct } from './product-values';

const PAGE = `
<html lang="ar"><head><title>قهوة دارنا</title>
<link rel="canonical" href="https://shop.example/ar/">
<link rel="alternate" hreflang="en" href="https://shop.example/en/">
<link rel="alternate" type="application/rss+xml" href="/feed.xml">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"لاتيه","description":"قهوة بالحليب","offers":{"price":"18.50","priceCurrency":"ILS","availability":"https://schema.org/InStock"}}</script>
<script type="application/ld+json">{"@type":"Event","name":"تذوق","startDate":"2026-12-30T10:00:00+02:00"}</script>
</head><body>
<header class="site-header">تنقل رئيسي روابط كثيرة</header>
<nav>الرئيسية المنتجات تواصل</nav>
<main><h1>مشروبات الشتاء</h1><p>وصف <strong>غني</strong> مع <a href="/menu">القائمة</a>.</p>
<ul><li>لاتيه</li><li>كابتشينو</li></ul>
<table><tr><th>المشروب</th><th>السعر</th></tr><tr><td>لاتيه</td><td>18.5</td></tr></table>
<img src="/img/latte.jpg" alt="لاتيه"></main>
<footer>حقوق النشر وروابط التذييل</footer>
<script>fetch("/graphql?query={products{name}}"); fetch("https://evil.example/graphql");</script>
</body></html>`;

describe('scanner intelligence', () => {
  it('merges field candidates: best wins, evidence kept, conflict lowers confidence', () => {
    const merged = mergeFieldCandidates([
      { field: 'price', value: '20', strategy: 'SEMANTIC_DOM', confidence: 0.7 },
      { field: 'price', value: '18.5', strategy: 'STRUCTURED_DATA', confidence: 0.92 },
      { field: 'name', value: 'لاتيه', strategy: 'STRUCTURED_DATA', confidence: 0.92 },
      { field: 'name', value: 'لاتيه', strategy: 'EMBEDDED_STATE', confidence: 0.84 },
    ]);
    const price = merged.find((f) => f.field === 'price')!;
    expect(price.value).toBe('18.5');
    expect(price.conflict).toBe(true);
    expect(price.evidence).toHaveLength(2);
    const name = merged.find((f) => f.field === 'name')!;
    expect(name.conflict).toBe(false);
    expect(name.confidence).toBeGreaterThan(0.92);
  });

  it('merges the same product across strategies field by field', () => {
    const products: ExtractedProduct[] = [
      {
        kind: 'PRODUCT',
        name: 'لاتيه',
        skuPublic: 'L1',
        priceAmount: '20',
        extractionSource: 'DOM_LISTING',
        confidence: 0.6,
      },
      {
        kind: 'PRODUCT',
        name: 'لاتيه',
        skuPublic: 'L1',
        priceAmount: '18.5',
        priceCurrency: 'ILS',
        description: 'قهوة بالحليب',
        extractionSource: 'JSON_LD',
        confidence: 0.92,
        media: [{ kind: 'IMAGE', url: 'https://shop.example/l.jpg' }],
      },
    ];
    const [merged] = mergeProductStrategies(products);
    expect(merged!.product.priceAmount).toBe('18.5');
    expect(merged!.product.description).toBe('قهوة بالحليب');
    expect(merged!.product.media).toHaveLength(1);
    expect(merged!.fieldEvidence.priceAmount!.strategy).toBe('STRUCTURED_DATA');
    expect(merged!.fieldEvidence.priceAmount!.conflict).toBe(true);
  });

  it('converts main content to clean markdown without chrome', () => {
    const clean = htmlToCleanMarkdown('https://shop.example/ar/', PAGE);
    expect(clean.markdown).toContain('# مشروبات الشتاء');
    expect(clean.markdown).toContain('[القائمة](https://shop.example/menu)');
    expect(clean.markdown).toContain('| المشروب | السعر |');
    expect(clean.markdown).toContain('![لاتيه](https://shop.example/img/latte.jpg)');
    expect(clean.markdown).not.toContain('حقوق النشر');
    expect(clean.markdown).not.toContain('تنقل رئيسي');
    expect(clean.wordCount).toBeGreaterThan(5);
  });

  it('queue: respectful retry, bot walls never retried, adaptive slowdown, checkpoint', () => {
    const queue = new ScannerRequestQueue({ politenessMs: 500 });
    expect(queue.retryDelayMs({ status: 403, attempt: 0 })).toBeNull();
    expect(queue.retryDelayMs({ status: 404, attempt: 0 })).toBeNull();
    expect(queue.retryDelayMs({ status: 429, attempt: 0, retryAfterSeconds: 10 })).toBe(10_000);
    expect(queue.retryDelayMs({ status: 503, attempt: 3 })).toBeNull();
    queue.observeResponse(429, 100);
    expect(queue.concurrency).toBe(1);
    expect(queue.politenessMs).toBeGreaterThanOrEqual(2000);
    queue.enqueue('https://shop.example/a', 1);
    queue.enqueue('https://shop.example/a', 1);
    expect(queue.size).toBe(1);
    queue.markDone('https://shop.example/done');
    const restored = ScannerRequestQueue.restore(queue.checkpoint());
    expect(restored.size).toBe(1);
    expect(restored.enqueue('https://shop.example/done')).toBe(false);
  });

  it('cookies stay same-origin and credential-like cookies are dropped', () => {
    const queue = new ScannerRequestQueue();
    queue.storeCookies('https://shop.example/', [
      'lang=ar; Path=/',
      'session_token=secret; Path=/',
    ]);
    expect(queue.cookieHeader('https://shop.example/menu')).toBe('lang=ar');
    expect(queue.cookieHeader('https://other.example/')).toBeNull();
    expect(JSON.stringify(queue.checkpoint())).not.toContain('lang=ar');
  });

  it('discovers feeds, hreflang and canonical alternates', () => {
    const alternates = discoverPageAlternates('https://shop.example/ar/', PAGE);
    expect(alternates.canonical).toBe('https://shop.example/ar/');
    expect(alternates.hreflang).toEqual([{ lang: 'en', url: 'https://shop.example/en/' }]);
    expect(alternates.feeds).toEqual([{ url: 'https://shop.example/feed.xml', type: 'rss' }]);
  });

  it('parses RSS and Atom feeds with local fixtures only', () => {
    const rss = parseFeedXml(
      '<rss><channel><item><title>جديد</title><link>https://shop.example/new</link><pubDate>Wed, 23 Dec 2026</pubDate><description>وصف</description></item></channel></rss>',
      'https://shop.example/feed.xml',
    );
    expect(rss[0]).toMatchObject({ title: 'جديد', url: 'https://shop.example/new' });
    const atom = parseFeedXml(
      '<feed><entry><title>Post</title><link href="/p1"/><updated>2026-12-23</updated></entry></feed>',
      'https://shop.example/atom.xml',
    );
    expect(atom[0]!.url).toBe('https://shop.example/p1');
  });

  it('parses sitemap image/video/hreflang extensions', () => {
    const ext = parseSitemapExtensions(
      '<urlset><url><loc>https://shop.example/</loc><image:image><image:loc>x</image:loc></image:image><video:video></video:video><xhtml:link rel="alternate" hreflang="en" href="https://shop.example/en/"/></url></urlset>',
    );
    expect(ext.images).toBe(1);
    expect(ext.videos).toBe(1);
    expect(ext.alternates).toHaveLength(1);
  });

  it('GraphQL: read-only same-origin only, mutations and cross-origin rejected', () => {
    expect(isReadOnlyGraphqlQuery('{ products { name } }')).toBe(true);
    expect(isReadOnlyGraphqlQuery('query { products { name } }')).toBe(true);
    expect(isReadOnlyGraphqlQuery('mutation { deleteAll }')).toBe(false);
    const found = discoverGraphql(
      'https://shop.example/',
      'fetch("/graphql?query={products{name}}"); fetch("/graphql?query=mutation{x}"); fetch("https://evil.example/graphql"); fetch("/api/graphql")',
    );
    expect(found.readableGetUrls).toHaveLength(1);
    expect(found.endpoints).toEqual(['https://shop.example/api/graphql']);
    expect(found.rejectedCrossOrigin).toBe(1);
    expect(found.rejectedMutations).toBe(1);
  });

  it('schema-guided extraction validates required fields and declares missing', () => {
    const items = extractSchemaItems('https://shop.example/ar/', PAGE);
    const product = items.find((i) => i.kind === 'PRODUCT')!;
    expect(product.name).toBe('لاتيه');
    expect(product.priceAmount).toBe('18.5');
    expect(product.missingFields).toEqual([]);
    expect(product.confidence).toBeGreaterThan(0.8);
    const event = items.find((i) => i.kind === 'EVENT')!;
    expect(event.missingFields).toEqual([]);
    const incomplete = extractSchemaItems(
      'https://shop.example/',
      '<script type="application/ld+json">{"@type":"Product","name":"بلا سعر"}</script>',
    );
    expect(incomplete[0]!.missingFields).toContain('priceAmount');
  });

  it('AI enrichment rejects invented values and provider failure keeps deterministic', async () => {
    const deterministic = extractSchemaItems('https://shop.example/ar/', PAGE);
    const failed = await enrichSchemaWithAi({
      deterministic,
      sourceText: 'لاتيه 18.5',
      provider: async () => {
        throw new Error('down');
      },
    });
    expect(failed.aiErrorCode).toBe('PROVIDER_ERROR');
    expect(failed.items).toEqual(deterministic);
    const enriched = await enrichSchemaWithAi({
      deterministic: [],
      sourceText: 'كابتشينو بسعر 16 شيكل',
      provider: async () => [
        { kind: 'MENU_ITEM', name: 'كابتشينو', priceAmount: '16' },
        { kind: 'MENU_ITEM', name: 'منتج مخترع', priceAmount: '99' },
      ],
    });
    expect(enriched.items).toHaveLength(1);
    expect(enriched.rejectedInvented).toBe(1);
    expect(enriched.items[0]!.strategy).toBe('AI_SUGGESTION');
  });

  it('semantic dedupe, change events and not-extracted report', () => {
    const before: ExtractedProduct[] = [
      {
        kind: 'PRODUCT',
        name: 'لاتيه كبير بالحليب',
        skuPublic: 'L1',
        priceAmount: '18',
        priceCurrency: 'ILS',
        availability: 'InStock',
      },
      { kind: 'PRODUCT', name: 'قديم', skuPublic: 'OLD', priceAmount: '5' },
    ];
    const after: ExtractedProduct[] = [
      {
        kind: 'PRODUCT',
        name: 'لاتيه كبير بالحليب',
        skuPublic: 'L1',
        priceAmount: '20',
        priceCurrency: 'ILS',
        availability: 'OutOfStock',
      },
      { kind: 'PRODUCT', name: 'لاتيه كبير بالحليب الطازج', priceAmount: '21' },
    ];
    const events = productChangeEvents(before, after);
    expect(events.map((e) => e.type)).toContain('PRICE_CHANGED');
    expect(events.map((e) => e.type)).toContain('AVAILABILITY_CHANGED');
    expect(events.map((e) => e.type)).toContain('REMOVED');
    expect(semanticDuplicateGroups(after, 0.7).length).toBeGreaterThan(0);
    const report = extractionQualityReport(after);
    expect(report.notExtractedReasons.description_missing).toBe(2);
    expect(report.averageConfidence).toBeGreaterThan(0);
  });

  it('page intelligence bundles markdown, alternates, graphql and schema', () => {
    const intel = analyzePageIntelligence('https://shop.example/ar/', PAGE, [
      { kind: 'PRODUCT', name: 'لاتيه', extractionSource: 'JSON_LD', confidence: 0.92 },
    ]);
    expect(intel.schemaItems.length).toBeGreaterThanOrEqual(2);
    expect(intel.alternates.feeds).toHaveLength(1);
    expect(intel.graphql.readableGetUrls).toHaveLength(1);
    expect(intel.strategyCounts.STRUCTURED_DATA).toBeGreaterThan(0);
    expect(intel.markdown.markdown).toContain('مشروبات الشتاء');
    // Clean text and feeds are real strategies with page counts.
    expect(intel.strategyCounts.CLEAN_TEXT).toBe(1);
    expect(intel.strategyCounts.FEED).toBe(1);
  });

  it('confidence reflects clean-text pages even with zero products', () => {
    // Live Darna rescan: 76 clean-text pages, 0 products showed "— · 0%".
    expect(strategyConfidenceAverage({ CLEAN_TEXT: 76 })).toBe(0.55);
    const report = extractionQualityReport([], { CLEAN_TEXT: 76 });
    expect(report.averageConfidence).toBe(0.55);
    expect(extractionQualityReport([]).averageConfidence).toBe(0);
    expect(strategyConfidenceAverage({})).toBe(0);
  });
});
