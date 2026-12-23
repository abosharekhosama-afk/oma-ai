import { describe, expect, it } from 'vitest';
import { extractFromHtml } from './extractors';
import {
  detectStorefrontPlatform,
  parseShopifyProducts,
  parseWooStoreProducts,
} from './platform-catalog';
import { isProductDetailUrl, isListingUrl } from './product-detection';

const ALLBIRDS_LIKE_PRODUCT = `<!doctype html><html lang="en"><head>
<title>Men's Tree Runners | Allbirds</title>
<meta property="og:type" content="product">
<meta property="og:title" content="Men's Tree Runners">
<meta property="og:description" content="Lightweight breathable running shoes.">
<meta property="og:image" content="https://cdn.example.com/tree-runners.jpg">
<meta property="product:price:amount" content="98.00">
<meta property="product:price:currency" content="USD">
<meta property="product:availability" content="in stock">
</head><body><main><h1>Men's Tree Runners</h1><div id="app"></div>
<script src="/cdn/shop/t/1/assets/theme.js"></script></main></body></html>`;

describe('scanner architecture v2 — Shopify/Allbirds fixtures', () => {
  it('classifies /products/<slug> as product detail, never collection', () => {
    expect(isProductDetailUrl('https://www.allbirds.com/products/mens-tree-runners')).toBe(true);
    expect(isListingUrl('https://www.allbirds.com/products/mens-tree-runners')).toBe(false);
    expect(isListingUrl('https://www.allbirds.com/collections/mens')).toBe(true);
    const extracted = extractFromHtml(
      'https://www.allbirds.com/products/mens-tree-runners',
      ALLBIRDS_LIKE_PRODUCT,
    );
    expect(extracted.classification).toBe('PRODUCT');
    expect(extracted.products).toHaveLength(1);
    expect(extracted.products[0]).toMatchObject({
      kind: 'PRODUCT',
      name: "Men's Tree Runners",
      priceAmount: '98',
      priceCurrency: 'USD',
    });
  });

  it('keeps a JS-priced detail page as an incomplete product instead of zero', () => {
    const html = `<!doctype html><html><head><title>Wool Runner Mizzles</title>
      <meta property="og:title" content="Wool Runner Mizzles"></head>
      <body><main><h1>Wool Runner Mizzles</h1><div id="root"></div></main></body></html>`;
    const extracted = extractFromHtml(
      'https://shop.example.com/products/wool-runner-mizzles',
      html,
    );
    expect(extracted.classification).toBe('PRODUCT');
    expect(extracted.products).toHaveLength(1);
    expect(extracted.products[0]?.name).toBe('Wool Runner Mizzles');
    expect(extracted.products[0]?.priceAmount).toBeUndefined();
  });

  it('extracts JSON-LD Product with offer price and availability', () => {
    const html = `<!doctype html><html><head><title>Shoe</title>
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Trail Shoe',
        sku: 'TS-1',
        image: ['https://cdn.example.com/trail.jpg'],
        offers: {
          '@type': 'Offer',
          price: '120.00',
          priceCurrency: 'USD',
          availability: 'https://schema.org/InStock',
        },
      })}</script></head><body><h1>Trail Shoe</h1></body></html>`;
    const extracted = extractFromHtml('https://shop.example.com/products/trail-shoe', html);
    expect(extracted.products[0]).toMatchObject({
      name: 'Trail Shoe',
      priceAmount: '120',
      priceCurrency: 'USD',
      skuPublic: 'TS-1',
    });
  });

  it('detects headless Shopify markers and parses products.json', () => {
    expect(detectStorefrontPlatform(ALLBIRDS_LIKE_PRODUCT)?.platform).toBe('shopify');
    const products = parseShopifyProducts(
      {
        products: [
          {
            id: 42,
            title: "Men's Tree Runners",
            handle: 'mens-tree-runners',
            product_type: 'Shoes',
            variants: [
              { sku: 'TR-1', price: '98.00', compare_at_price: '120.00', available: true },
            ],
            images: [{ src: 'https://cdn.example.com/tree.jpg', position: 1 }],
          },
        ],
      },
      'https://www.allbirds.com',
      { currency: 'USD' },
    );
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      name: "Men's Tree Runners",
      priceAmount: '98',
      priceCurrency: 'USD',
      sourceUrl: 'https://www.allbirds.com/products/mens-tree-runners',
      extractionSource: 'PLATFORM_API',
    });
    expect(products[0]?.media?.length).toBeGreaterThan(0);
  });

  it('parses WooCommerce Store API products with minor-unit prices', () => {
    const products = parseWooStoreProducts(
      [
        {
          id: 7,
          name: 'Woo Shoe',
          slug: 'woo-shoe',
          permalink: 'https://shop.example.com/product/woo-shoe/',
          sku: 'WS-1',
          prices: {
            price: '4999',
            regular_price: '5999',
            currency_code: 'USD',
            currency_minor_unit: 2,
          },
          images: [{ src: 'https://cdn.example.com/woo.jpg' }],
          is_in_stock: true,
        },
      ],
      'https://shop.example.com',
    );
    expect(products[0]).toMatchObject({
      name: 'Woo Shoe',
      priceAmount: '49.99',
      priceCurrency: 'USD',
    });
  });
});
