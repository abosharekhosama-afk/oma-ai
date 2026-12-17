import { parse as parseHtml } from 'node-html-parser';
import {
  normalizePriceAmount,
  type ExtractedProduct,
  type ProductExtractionSource,
} from './product-values';

type JsonRecord = Record<string, unknown>;

const MAX_DOC_BYTES = 2_000_000;
const MAX_PRODUCTS_PER_DOC = 300;
const MAX_DEPTH = 14;

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

/**
 * Extract a balanced JSON object/array starting at `start` in script text.
 * String- and escape-aware; returns null for JS literals that are not JSON
 * (unquoted keys, functions, undefined) — we never eval page JavaScript.
 */
export function extractBalancedJson(text: string, start: number): string | null {
  const open = text[start];
  if (open !== '{' && open !== '[') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length && i - start <= MAX_DOC_BYTES; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const WINDOW_STATE_NAMES = [
  '__INITIAL_STATE__',
  '__PRELOADED_STATE__',
  '__APOLLO_STATE__',
  '__NUXT__',
  '__NEXT_DATA__',
  '__INITIAL_DATA__',
  '__STATE__',
  '__DATA__',
];

/** JSON documents embedded in static HTML: script tags + window state assignments. */
export function collectEmbeddedJsonDocuments(html: string): unknown[] {
  const root = parseHtml(html, { lowerCaseTagName: true });
  const docs: unknown[] = [];
  const seenTexts = new Set<string>();
  const push = (text: string | undefined | null) => {
    const trimmed = text?.trim();
    if (!trimmed || trimmed.length > MAX_DOC_BYTES || seenTexts.has(trimmed)) return;
    seenTexts.add(trimmed);
    const parsed = safeJsonParse(trimmed);
    if (parsed && typeof parsed === 'object') docs.push(parsed);
  };

  for (const id of ['__NEXT_DATA__', '__NUXT_DATA__', '__INITIAL_STATE__', '__APOLLO_STATE__']) {
    push(root.querySelector(`script[id="${id}"]`)?.text);
  }
  // application/json only — ld+json is already covered by structured-data extraction.
  for (const script of root.querySelectorAll('script[type="application/json"]')) {
    push(script.text);
  }
  // window.__INITIAL_STATE__ = {...} style assignments inside inline scripts.
  for (const script of root.querySelectorAll('script:not([src])')) {
    const text = script.text ?? '';
    if (!text || text.length > MAX_DOC_BYTES) continue;
    for (const name of WINDOW_STATE_NAMES) {
      const pattern = new RegExp(
        `(?:window\\.|globalThis\\.|self\\.)?${name.replace(/[$]/g, '\\$&')}\\s*=\\s*`,
        'g',
      );
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        const jsonStart = match.index + match[0].length;
        const jsonText = extractBalancedJson(text, jsonStart);
        if (jsonText) push(jsonText);
      }
    }
  }
  return docs;
}

type WalkContext = { category?: string; catalogContext: boolean };

const CATALOG_KEYS =
  /^(menu|menus|menuitems|menu_items|items|products|catalog|dishes|drinks|food|beverages|offerings|services|children|categories|sections|menusections|menu_sections|groups|collections)$/i;

function priceFromValue(value: unknown): { amount?: string; currency?: string } {
  const direct = normalizePriceAmount(value);
  if (direct) return { amount: direct };
  const record = asRecord(value);
  if (!record) return {};
  const amount =
    normalizePriceAmount(record.amount) ??
    normalizePriceAmount(record.value) ??
    normalizePriceAmount(record.price) ??
    normalizePriceAmount(record.current) ??
    normalizePriceAmount(record.formatted);
  const currency =
    asString(record.currency) ?? asString(record.currencyCode) ?? asString(record.isoCode);
  return { amount, currency };
}

function extractPrice(record: JsonRecord): { amount?: string; currency?: string } {
  // Deliberately never calories/nutrition/weight fields — they are not prices.
  for (const key of [
    'price',
    'priceAmount',
    'currentPrice',
    'salePrice',
    'unitPrice',
    'basePrice',
    'amount',
  ]) {
    const found = priceFromValue(record[key]);
    if (found.amount) {
      return {
        amount: found.amount,
        currency:
          found.currency ??
          asString(record.priceCurrency) ??
          asString(record.currency) ??
          asString(record.currencyCode),
      };
    }
  }
  const offers = Array.isArray(record.offers) ? record.offers[0] : record.offers;
  const offerPrice = priceFromValue(asRecord(offers)?.price ?? offers);
  if (offerPrice.amount) {
    return {
      amount: offerPrice.amount,
      currency: offerPrice.currency ?? asString(asRecord(offers)?.priceCurrency),
    };
  }
  const variant = Array.isArray(record.variants) ? asRecord(record.variants[0]) : undefined;
  if (variant) return extractPrice(variant);
  return {};
}

function collectImages(record: JsonRecord, pageUrl: string): string[] {
  const images: string[] = [];
  const pushImage = (img: unknown) => {
    const rec = asRecord(img);
    const url =
      asString(img) ??
      asString(rec?.url) ??
      asString(rec?.src) ??
      asString(rec?.href) ??
      asString(rec?.imageUrl);
    if (!url || url.startsWith('data:')) return;
    try {
      const absolute = new URL(url, pageUrl).toString();
      if (!images.includes(absolute)) images.push(absolute);
    } catch {
      // skip malformed image URL
    }
  };
  for (const key of ['image', 'imageUrl', 'thumbnailUrl', 'thumbnail', 'photo', 'picture']) {
    if (record[key]) pushImage(record[key]);
  }
  for (const key of ['images', 'media', 'gallery', 'photos']) {
    if (Array.isArray(record[key])) record[key].forEach(pushImage);
  }
  return images.slice(0, 8);
}

function isStoreObject(record: JsonRecord): boolean {
  const type = asString(record['@type']) ?? asString(record.type) ?? '';
  if (/^(Store|LocalBusiness|Restaurant|CafeOrCoffeeShop)$/i.test(type)) return true;
  const hasAddress = Boolean(record.address || record.streetAddress || record.postalCode);
  const hasGeo = Boolean(
    record.latitude ?? record.longitude ?? record.lat ?? record.lng ?? record.geo,
  );
  const hasStoreId = Boolean(record.storeNumber ?? record.storeId ?? record.locationId);
  return hasAddress && (hasGeo || hasStoreId);
}

function walkProductCandidates(
  value: unknown,
  pageUrl: string,
  source: ProductExtractionSource,
  out: ExtractedProduct[],
  seen: Set<string>,
  depth: number,
  context: WalkContext,
): void {
  if (depth > MAX_DEPTH || out.length >= MAX_PRODUCTS_PER_DOC) return;
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      walkProductCandidates(item, pageUrl, source, out, seen, depth + 1, context);
    }
    return;
  }
  const record = asRecord(value);
  if (!record) return;

  const name =
    asString(record.name) ??
    asString(record.title) ??
    asString(record.productTitle) ??
    asString(record.productName) ??
    asString(record.itemName) ??
    asString(record.displayName);
  const type = asString(record['@type']) ?? '';
  const price = extractPrice(record);
  const images = collectImages(record, pageUrl);
  const sku = asString(record.sku) ?? asString(record.skuPublic);
  const hasChildren = Object.entries(record).some(
    ([key, child]) => CATALOG_KEYS.test(key) && Array.isArray(child) && child.length > 0,
  );
  const menuSignals = Boolean(
    record.calories ?? record.nutrition ?? record.servingSize ?? record.allergens,
  );
  const strongSignal = Boolean(
    /^(Product|MenuItem|Service)$/i.test(type) ||
    sku ||
    price.amount ||
    record.offers ||
    record.variants,
  );
  const catalogSignal = context.catalogContext && Boolean(images.length || menuSignals);
  const isCandidate =
    name &&
    name.length >= 2 &&
    name.length <= 240 &&
    !hasChildren &&
    !isStoreObject(record) &&
    (strongSignal || catalogSignal);

  if (isCandidate && name) {
    const key = `${name.toLowerCase()}|${sku ?? asString(record.id) ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      // No own URL: leave undefined. Stamping the listing page URL on every
      // item would make the catalog accumulator merge distinct items by URL.
      let sourceUrl = asString(record.url) ?? asString(record.link) ?? asString(record.href);
      if (sourceUrl) {
        try {
          sourceUrl = new URL(sourceUrl, pageUrl).toString();
        } catch {
          sourceUrl = undefined;
        }
      }
      const category =
        asString(record.category) ??
        asString(record.categoryName) ??
        asString(record.collection) ??
        asString(asRecord(record.category)?.name) ??
        context.category;
      out.push({
        kind: /^Service$/i.test(type) ? 'SERVICE' : 'PRODUCT',
        name,
        description:
          asString(record.description) ??
          asString(record.shortDescription) ??
          asString(record.body_html),
        category,
        skuPublic: sku ?? asString(record.id),
        priceAmount: price.amount,
        priceCurrency: price.currency,
        sourceUrl,
        media: images.map((url) => ({ kind: 'IMAGE' as const, url })),
        extractionSource: source,
        confidence: source === 'JSON_API' ? 0.88 : 0.84,
      });
    }
  }

  for (const [key, child] of Object.entries(record)) {
    if (!child || typeof child !== 'object') continue;
    const childContext: WalkContext = {
      catalogContext: context.catalogContext || CATALOG_KEYS.test(key),
      // A named section/category node lends its name to items beneath it.
      category:
        hasChildren && name && depth > 0 && CATALOG_KEYS.test(key) ? name : context.category,
    };
    walkProductCandidates(child, pageUrl, source, out, seen, depth + 1, childContext);
  }
}

/** Walk one parsed JSON document (embedded state or API response) for products. */
export function extractProductsFromJsonDocument(
  pageUrl: string,
  document: unknown,
  source: ProductExtractionSource,
): ExtractedProduct[] {
  const products: ExtractedProduct[] = [];
  walkProductCandidates(document, pageUrl, source, products, new Set<string>(), 0, {
    catalogContext: false,
  });
  return products;
}

/**
 * Products from JavaScript data embedded in static HTML — __NEXT_DATA__,
 * __NUXT__, window.__INITIAL_STATE__/__APOLLO_STATE__, application/json —
 * parsed as JSON only, without executing page JavaScript in a browser.
 */
export function extractEmbeddedStateProducts(pageUrl: string, html: string): ExtractedProduct[] {
  const products: ExtractedProduct[] = [];
  const seen = new Set<string>();
  for (const doc of collectEmbeddedJsonDocuments(html)) {
    const found: ExtractedProduct[] = [];
    walkProductCandidates(doc, pageUrl, 'EMBEDDED_STATE', found, new Set<string>(), 0, {
      catalogContext: false,
    });
    for (const product of found) {
      const key = `${product.name.toLowerCase()}|${product.skuPublic ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      products.push(product);
    }
  }
  return products;
}

/** Back-compat name: hydration JSON is embedded state. */
export function extractHydrationProducts(pageUrl: string, html: string): ExtractedProduct[] {
  return extractEmbeddedStateProducts(pageUrl, html);
}
