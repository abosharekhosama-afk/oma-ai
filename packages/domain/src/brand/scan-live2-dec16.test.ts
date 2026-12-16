import { parse } from 'node-html-parser';
import { describe, expect, it } from 'vitest';
import { looksLikeSpaShell, shouldUseJsRender } from './js-render-heuristic';
import { detectPageProducts, productsFromListingCards } from './product-detection';

// Trimmed shape of the real Starbucks menu shell fetched 2026-12-16:
// skeleton + "requires JavaScript", zero links/images/JSON-LD statically.
const STARBUCKS_SHELL = `<!DOCTYPE html><html><head><title>Starbucks</title></head>
<body><div id="js-content"></div><div id="skeleton-logo"></div>
<noscript>This site requires JavaScript.</noscript>
<p>This site requires JavaScript.</p>
<script src="/app-assets/coreApp.js"></script></body></html>`;

// Rendered menu category page shape: menu containers + product cards,
// data-e2e names, srcset images, calories but no prices, store links mixed in.
const RENDERED_MENU = `<html><body><main>
<h1>Hot Coffees</h1>
<div class="menu-category-grid">
  <div class="product-card menu-item">
    <a href="/menu/product/2123209/iced" aria-label="Caffè Latte">
      <img alt="Caffè Latte" srcset="https://cdn.test/latte-180.jpg 180w, https://cdn.test/latte-360.jpg 360w" />
      <span data-e2e="product-name">Caffè Latte</span>
      <span>190 calories</span>
    </a>
  </div>
  <div class="product-card menu-item">
    <a href="/menu/product/2123208/hot">
      <img alt="Cappuccino" src="https://cdn.test/capp.jpg" />
      <span data-e2e="product-name">Cappuccino</span>
      <span>120 calories</span>
    </a>
  </div>
  <div class="product-card">
    <a href="/store-locator/store/12345">
      <img alt="Airport Plaza - Renton" src="https://cdn.test/store.jpg" />
      <span>Airport Plaza - Renton</span>
    </a>
  </div>
</div>
<nav class="menu-nav"><a href="/menu/drinks/cold-coffees">Cold Coffees</a></nav>
</main></body></html>`;

describe('JS shell detection + smart render gate (Darna rescan #2)', () => {
  it('detects requires-JavaScript shell', () => {
    expect(looksLikeSpaShell(STARBUCKS_SHELL)).toBe(true);
  });

  it('auto mode renders menu shell with zero products', () => {
    expect(
      shouldUseJsRender({
        mode: 'auto',
        html: STARBUCKS_SHELL,
        pageUrl: 'https://www.starbucks.com/menu/drinks/hot-coffees',
        productCount: 0,
      }),
    ).toBe(true);
  });

  it('never burns render budget on store-locator pages', () => {
    expect(
      shouldUseJsRender({
        mode: 'auto',
        html: STARBUCKS_SHELL,
        pageUrl: 'https://www.starbucks.com/store-locator/store/12345',
        productCount: 0,
      }),
    ).toBe(false);
  });
});

describe('rendered menu card extraction', () => {
  it('extracts menu items as incomplete products, rejects store link', () => {
    const root = parse(RENDERED_MENU);
    const products = productsFromListingCards(
      root,
      'https://www.starbucks.com/menu/drinks/hot-coffees',
    );
    expect(products.map((p) => p.name)).toEqual(['Caffè Latte', 'Cappuccino']);
    expect(products[0]).toMatchObject({
      kind: 'PRODUCT',
      category: 'Hot Coffees',
      extractionSource: 'DOM_LISTING',
    });
    // Calories are not prices; unpriced items stay, marked incomplete later.
    expect(products[0]!.priceAmount).toBeUndefined();
    expect(products[0]!.media?.[0]?.url).toContain('latte-360');
  });

  it('detectPageProducts surfaces menu items on rendered page', () => {
    const detection = detectPageProducts({
      root: parse(RENDERED_MENU),
      pageUrl: 'https://www.starbucks.com/menu/drinks/hot-coffees',
      jsonLdNodes: [],
    });
    expect(detection.products.filter((p) => p.kind === 'PRODUCT')).toHaveLength(2);
    expect(detection.pageKind).toBe('LISTING');
  });
});
