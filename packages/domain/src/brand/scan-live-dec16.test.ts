import { parse } from 'node-html-parser';
import { describe, expect, it } from 'vitest';
import { ProductCatalogAccumulator } from './product-catalog';
import { detectPageProducts, productsFromJsonLd } from './product-detection';
import { parseSitemapXml } from './sitemap-parser';
import { computeScanCoverage } from './smart-scan';

describe('sitemap child documents (Starbucks live defect)', () => {
  it('index entries are sitemaps only, never page entries', () => {
    const parsed = parseSitemapXml(`<sitemapindex>
      <sitemap><loc>https://www.starbucks.com/sitemap-pages.xml</loc></sitemap>
      <sitemap><loc>https://www.starbucks.com/sitemap-menu.xml</loc></sitemap>
      <sitemap><loc>https://www.starbucks.com/sitemap-stores.xml</loc></sitemap>
    </sitemapindex>`);
    expect(parsed.sitemaps).toHaveLength(3);
    expect(parsed.entries).toEqual([]);
    expect(parsed.urls).toEqual([]);
  });

  it('urlset .xml entries route to sitemap queue, not pages', () => {
    const parsed = parseSitemapXml(`<urlset>
      <url><loc>https://example.test/menu</loc></url>
      <url><loc>https://example.test/sitemap-menu.xml</loc></url>
    </urlset>`);
    expect(parsed.urls).toEqual(['https://example.test/menu']);
    expect(parsed.sitemaps).toEqual(['https://example.test/sitemap-menu.xml']);
    expect(parsed.entries.map((e) => e.url)).toEqual(['https://example.test/menu']);
  });
});

describe('menu product extraction', () => {
  it('MenuItem JSON-LD nested in MenuSection becomes a product', () => {
    const products = productsFromJsonLd(
      [
        {
          '@type': 'Menu',
          hasMenuSection: [
            {
              '@type': 'MenuSection',
              name: 'Hot Coffees',
              hasMenuItem: [
                {
                  '@type': 'MenuItem',
                  name: 'Caffè Latte',
                  offers: { '@type': 'Offer', price: '4.95', priceCurrency: 'USD' },
                },
              ],
            },
          ],
        },
      ],
      'https://www.starbucks.com/menu/drinks/hot-coffees',
    );
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      kind: 'PRODUCT',
      name: 'Caffè Latte',
      priceAmount: '4.95',
      priceCurrency: 'USD',
    });
  });

  it('menu listing cards extract unpriced items as incomplete, reject store links', () => {
    const html = `<body><h1>Hot Coffees</h1>
      <ul>
        <li><a href="/menu/product/406/iced"><img src="/img/latte.jpg" alt="Caffè Latte" /><h3>Caffè Latte</h3><span>190 calories</span></a></li>
        <li><a href="/menu/product/407/hot"><img src="/img/mocha.jpg" alt="Caffè Mocha" /><h3>Caffè Mocha</h3><span class="price">$5.45</span></a></li>
        <li><a href="/store-locator/store/123"><img src="/img/store.jpg" alt="Airport Plaza" /><h3>Airport Plaza</h3></a></li>
      </ul></body>`;
    const r = detectPageProducts({
      root: parse(html),
      pageUrl: 'https://www.starbucks.com/menu/drinks/hot-coffees',
      jsonLdNodes: [],
    });
    expect(r.products.map((p) => p.name)).toEqual(['Caffè Latte', 'Caffè Mocha']);
    expect(r.products[0]).toMatchObject({
      category: 'Hot Coffees',
      extractionSource: 'DOM_LISTING',
    });
    expect(r.products[0]!.priceAmount).toBeUndefined();
    expect(r.products[1]).toMatchObject({ priceAmount: '5.45', priceCurrency: 'USD' });

    const catalog = new ProductCatalogAccumulator();
    for (const p of r.products) catalog.add(p);
    catalog.add({
      kind: 'PRODUCT',
      name: 'Airport Plaza - Renton',
      sourceUrl: 'https://www.starbucks.com/store-locator/store/123',
    });
    const summary = catalog.qualitySummary();
    expect(summary.rejectedStoreLocations).toBe(1);
    expect(summary.incompleteProducts).toBeGreaterThanOrEqual(1);
    expect(summary.incompleteReasons.price).toBeGreaterThanOrEqual(1);
  });
});

describe('coverage counter reconciliation', () => {
  it('fetched/total/skipped derive from one source', () => {
    const report = computeScanCoverage({
      discovered: 541,
      scanned: 74,
      unchanged: 38,
      failed: 5,
      deduped: 422,
      skippedRobots: 0,
      skippedOther: 2,
      remaining: 0,
    });
    expect(report.discovered).toBe(119);
    expect(report.fetched).toBe(112);
    expect(report.skipped).toBe(2);
    expect(report.total_accounted).toBe(119);
    expect(report.coverage_percent).toBe(94.1);
  });
});
