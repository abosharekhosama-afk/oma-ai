import { describe, expect, it, vi } from 'vitest';
import {
  extractEmbeddedStateProducts,
  extractProductsFromJsonDocument,
} from './hydration-json-extract';
import {
  discoverJsonApiEndpoints,
  discoverJsonApiEndpointsWithStats,
  discoverScriptBundleUrls,
  fetchJsonApiProducts,
} from './json-api-discovery';
import { ProductCatalogAccumulator } from './product-catalog';

describe('embedded-state extraction (no browser)', () => {
  it('extracts menu items from a Starbucks-like JS shell window state', () => {
    const html = `<!DOCTYPE html><html><head><title>Menu</title></head><body>
      <div id="js-content">This site requires JavaScript</div>
      <script>window.__INITIAL_STATE__ = {"menu":{"sections":[
        {"name":"Hot Coffees","children":[
          {"name":"Caffè Latte","calories":190,"imageUrl":"/images/latte.jpg","url":"/menu/product/406"},
          {"name":"Cappuccino","calories":140,"imageUrl":"/images/cap.jpg"}
        ]},
        {"name":"Cold Coffees","children":[
          {"name":"Iced Shaken Espresso","calories":100,"imageUrl":"/images/iced.jpg"}
        ]}
      ]},"stores":[{"name":"Downtown","address":"1 Main St","latitude":1,"longitude":2,"storeNumber":"42","image":"/s.jpg"}]};</script>
      </body></html>`;
    const products = extractEmbeddedStateProducts('https://coffee.example/menu', html);
    expect(products.map((p) => p.name)).toEqual([
      'Caffè Latte',
      'Cappuccino',
      'Iced Shaken Espresso',
    ]);
    expect(products[0]).toMatchObject({
      category: 'Hot Coffees',
      extractionSource: 'EMBEDDED_STATE',
    });
    // Calories are never a price; unpriced menu items stay incomplete.
    expect(products[0]!.priceAmount).toBeUndefined();
    expect(products[0]!.media?.[0]?.url).toBe('https://coffee.example/images/latte.jpg');
    const catalog = new ProductCatalogAccumulator();
    for (const p of products) catalog.add(p);
    expect(catalog.qualitySummary().incompleteProducts).toBe(3);
    expect(catalog.qualitySummary().incompleteReasons.price).toBe(3);
  });

  it('reads __NEXT_DATA__ catalog with price objects', () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"products":[
      {"name":"Wireless Headset","sku":"WH-1","price":{"amount":99.5,"currencyCode":"USD"},"categoryName":"Audio","images":[{"url":"https://cdn.example/wh.jpg"}]}
    ]}}}</script>`;
    const products = extractEmbeddedStateProducts('https://shop.example/', html);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      name: 'Wireless Headset',
      priceAmount: '99.5',
      priceCurrency: 'USD',
      category: 'Audio',
      extractionSource: 'EMBEDDED_STATE',
    });
  });

  it('reads __APOLLO_STATE__ and ignores non-JSON JS assignments', () => {
    const html = `<script>window.__APOLLO_STATE__={"Product:1":{"__typename":"Product","name":"Mug","price":12,"currency":"EUR","image":"/mug.jpg"}};
    window.__INITIAL_STATE__={broken:undefined};</script>`;
    const products = extractEmbeddedStateProducts('https://shop.example/', html);
    expect(products.map((p) => p.name)).toEqual(['Mug']);
    expect(products[0]!.priceCurrency).toBe('EUR');
  });
});

describe('JSON API discovery (same origin only)', () => {
  it('finds referenced catalog endpoints and rejects cross-origin/auth ones', () => {
    const html = `<script src="/static/app.js"></script>
      <script>fetch("/api/menu/items");fetch("https://evil.example/api/products");
      fetch("/api/products?token=abc");fetch("/api/users");fetch("/static/logo.png");</script>`;
    expect(discoverJsonApiEndpoints('https://coffee.example/menu', html)).toEqual([
      'https://coffee.example/api/menu/items',
    ]);
    expect(discoverScriptBundleUrls('https://coffee.example/menu', html)).toEqual([
      'https://coffee.example/static/app.js',
    ]);
  });

  it('mines endpoints from bundle text', () => {
    const bundle = `const u="/bff/catalog/products.json";const v='/api/categories';`;
    expect(discoverJsonApiEndpoints('https://shop.example/', bundle)).toContain(
      'https://shop.example/bff/catalog/products.json',
    );
  });

  it('fetches endpoints via mocked fetch and extracts JSON_API products', async () => {
    const fetchJson = vi.fn(async (url: string) => {
      if (url.endsWith('/api/menu')) {
        return {
          status: 200,
          contentType: 'application/json; charset=utf-8',
          finalUrl: url,
          body: JSON.stringify({
            sections: [
              {
                name: 'Teas',
                children: [{ name: 'Matcha Latte', calories: 240, image: '/matcha.jpg' }],
              },
            ],
          }),
        };
      }
      return { status: 404, contentType: 'application/json', finalUrl: url, body: '{}' };
    });
    const stats = await fetchJsonApiProducts({
      pageUrl: 'https://coffee.example/menu',
      endpoints: ['https://coffee.example/api/menu', 'https://coffee.example/api/products'],
      fetchJson,
      robotsAllows: async () => true,
    });
    expect(stats.endpointsTried).toBe(2);
    expect(stats.endpointsFailed).toBe(1);
    expect(stats.failures[0]!.reason).toBe('HTTP_404');
    expect(stats.products).toHaveLength(1);
    expect(stats.products[0]).toMatchObject({
      name: 'Matcha Latte',
      category: 'Teas',
      extractionSource: 'JSON_API',
    });
  });

  it('honours robots and rejects non-JSON responses', async () => {
    const stats = await fetchJsonApiProducts({
      pageUrl: 'https://coffee.example/',
      endpoints: ['https://coffee.example/api/menu', 'https://coffee.example/api/products'],
      fetchJson: async (url) => ({
        status: 200,
        contentType: 'text/html',
        finalUrl: url,
        body: '<html></html>',
      }),
      robotsAllows: async (url) => !url.endsWith('/api/menu'),
    });
    expect(stats.endpointsTried).toBe(1);
    expect(stats.failures.map((f) => f.reason)).toEqual([
      'ROBOTS_DISALLOW',
      'CONTENT_TYPE_text/html',
    ]);
    expect(stats.products).toHaveLength(0);
  });

  it('walks API documents with the same quality signals', () => {
    const products = extractProductsFromJsonDocument(
      'https://shop.example/api/products',
      { data: [{ title: 'Shoes', price: '49.99', currency: 'USD', image: '/shoes.jpg' }] },
      'JSON_API',
    );
    expect(products[0]).toMatchObject({ name: 'Shoes', priceAmount: '49.99' });
  });
  it('mines template literals, relative paths and concatenation joins', () => {
    const bundle = [
      'fetch(`${base}/api/menu/items`)',
      'axios.get("/api/catalog/" + "products")',
      "const u = 'api/menu/drinks';",
      'fetch(`https://api.other.example/api/menu`)',
      'fetch("/api/menu/" + storeId)',
    ].join(';');
    const stats = discoverJsonApiEndpointsWithStats('https://coffee.example/menu', bundle);
    expect(stats.endpoints).toContain('https://coffee.example/api/menu/items');
    expect(stats.endpoints).toContain('https://coffee.example/api/catalog/products');
    expect(stats.endpoints).toContain('https://coffee.example/api/menu/drinks');
    expect(stats.endpoints).toContain('https://coffee.example/api/menu/');
    expect(stats.endpoints.some((e) => e.includes('other.example'))).toBe(false);
    expect(stats.rejectedCrossOrigin).toBeGreaterThan(0);
    expect(stats.patternsSeen).toBeGreaterThan(0);
  });
});
