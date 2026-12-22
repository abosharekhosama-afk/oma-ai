import {
  extractFromHtml,
  type ExtractedField,
  type ExtractedLink,
  type ExtractedProduct,
} from './extractors';
import { extractHydrationProducts } from './hydration-json-extract';
import {
  analyzePageIntelligence,
  mergeProductStrategies,
  type PageIntelligence,
  type ProductFieldEvidence,
} from './scanner-intelligence';
import type { PageProductKind } from './product-detection';

export type PageExtraction = ReturnType<typeof extractFromHtml> & {
  /** Multi-strategy intelligence: clean markdown, feeds/hreflang, GraphQL
   * discovery, schema items and per-strategy counts for this page. */
  intelligence: PageIntelligence;
  /** Per-product field evidence (strategy/confidence/conflict), by name. */
  productFieldEvidence: Record<string, ProductFieldEvidence>;
};

/**
 * Static HTML extraction plus embedded hydration JSON (no Chromium).
 * Products from every strategy are merged field by field — the strongest
 * evidence wins per field and conflicts stay visible in the evidence map.
 */
export function extractPageContent(url: string, html: string): PageExtraction {
  const base = extractFromHtml(url, html);
  const hydration = extractHydrationProducts(url, html);
  const merged = mergeProductStrategies([...base.products, ...hydration]);
  const products = merged.map((entry) => entry.product);
  const productFieldEvidence: Record<string, ProductFieldEvidence> = {};
  for (const entry of merged) {
    productFieldEvidence[entry.product.name] = entry.fieldEvidence;
  }
  const intelligence = analyzePageIntelligence(url, html, products);
  return { ...base, products, intelligence, productFieldEvidence };
}

export type { ExtractedField, ExtractedLink, ExtractedProduct, PageProductKind };
