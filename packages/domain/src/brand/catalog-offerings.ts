import type { CatalogSummaryItem } from './catalog-summary';
import { discoveryRowsToCatalogItems } from './merge-discovery-catalog';

export type CatalogOfferingKind = 'product' | 'service';

export type CatalogOffering = CatalogSummaryItem & {
  kind: CatalogOfferingKind;
  slug: string;
  /** Discovery product id when the offering came from a brand scan. */
  product_id?: string;
  /** Approved catalog media preview URL for briefs and plan → requests. */
  primary_media_view_url?: string;
};

/** Organic plan-to-requests catalog batch cap (products/services per approved strategy commit). */
export const DEFAULT_MAX_CATALOG_PRODUCT_REQUESTS = 500;
export const DEFAULT_MAX_CATALOG_SERVICE_REQUESTS = 500;
/** Paid catalog lines stay capped to keep planning scopes manageable. */
export const DEFAULT_MAX_CATALOG_PAID_PRODUCT_REQUESTS = 50;
/**
 * DEC-029 4.2: how many catalog items are pre-selected for plan → requests.
 * The rest stay listed in the picker but are only created when hand-picked.
 */
export const DEFAULT_SELECTED_CATALOG_PRODUCTS = 10;
export const DEFAULT_SELECTED_CATALOG_SERVICES = 10;
export const DEFAULT_SELECTED_CATALOG_PAID_PRODUCTS = 10;

export function slugForCatalogName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (slug) return slug;
  // Non-Latin names (e.g. Arabic) used to all collapse to "item" and collide on plan keys.
  const trimmed = name.trim();
  if (!trimmed) return 'item';
  let hash = 5381;
  for (let i = 0; i < trimmed.length; i += 1) hash = ((hash * 33) ^ trimmed.charCodeAt(i)) >>> 0;
  return 'item-' + hash.toString(36);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function itemsFromCatalogField(value: unknown): CatalogSummaryItem[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((row) => {
        if (typeof row === 'string') return { name: row.trim() };
        const rec = asRecord(row);
        const name = String(rec.name ?? rec.label ?? rec.title ?? '').trim();
        if (!name) return null;
        return {
          name,
          description: typeof rec.description === 'string' ? rec.description : undefined,
          category: typeof rec.category === 'string' ? rec.category : undefined,
          price: typeof rec.price === 'string' ? rec.price : undefined,
          product_id: typeof rec.product_id === 'string' ? rec.product_id : undefined,
          primary_media_view_url:
            typeof rec.primary_media_view_url === 'string' ? rec.primary_media_view_url : undefined,
        };
      })
      .filter(Boolean) as CatalogSummaryItem[];
  }
  const rec = asRecord(value);
  if (Array.isArray(rec.items)) return itemsFromCatalogField(rec.items);
  if (typeof rec.summary === 'string' && rec.summary.trim()) {
    return rec.summary
      .split(/[;|]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((name) => ({ name: name.replace(/\s*\([^)]*\).*$/, '').trim() }))
      .filter((item) => item.name);
  }
  return [];
}

export function catalogOfferingsFromProfileSections(
  sections: Record<string, unknown>,
): CatalogOffering[] {
  const catalog = asRecord(sections.catalog);
  const products = itemsFromCatalogField(catalog.products).map((item) => ({
    ...item,
    kind: 'product' as const,
    slug: slugForCatalogName(item.name),
    product_id: item.product_id,
    primary_media_view_url: item.primary_media_view_url,
  }));
  const services = itemsFromCatalogField(catalog.services).map((item) => ({
    ...item,
    kind: 'service' as const,
    slug: slugForCatalogName(item.name),
    product_id: item.product_id,
    primary_media_view_url: item.primary_media_view_url,
  }));
  return [...products, ...services];
}

export type CatalogOfferingsSource = 'profile_sections' | 'discovery_fallback' | 'none';

export function buildCatalogSectionsFromDiscovery(
  rows: Array<{
    id?: string;
    kind: 'PRODUCT' | 'SERVICE' | string;
    name: string;
    description?: string | null;
    category?: string | null;
    priceAmount?: string | null;
    priceCurrency?: string | null;
    primary_media_view_url?: string | null;
  }>,
): Record<string, unknown> {
  const productRows = rows.filter((r) => r.kind === 'PRODUCT');
  const serviceRows = rows.filter((r) => r.kind === 'SERVICE');
  return {
    products: discoveryRowsToCatalogItems(productRows),
    services: discoveryRowsToCatalogItems(serviceRows),
  };
}

export function catalogOfferingsFromDiscoveryRows(
  rows: Array<{
    id?: string;
    kind: 'PRODUCT' | 'SERVICE' | string;
    name: string;
    description?: string | null;
    category?: string | null;
    priceAmount?: string | null;
    priceCurrency?: string | null;
  }>,
): CatalogOffering[] {
  return rows
    .map((row) => {
      const name = row.name.trim();
      if (!name) return null;
      const kind: CatalogOfferingKind = row.kind === 'SERVICE' ? 'service' : 'product';
      const price =
        row.priceAmount && row.priceCurrency
          ? `${row.priceAmount} ${row.priceCurrency}`
          : (row.priceAmount ?? undefined);
      return {
        kind,
        slug: slugForCatalogName(name),
        name,
        product_id: row.id,
        description: row.description ?? undefined,
        category: row.category ?? undefined,
        price,
      };
    })
    .filter(Boolean) as CatalogOffering[];
}

export function estimateCatalogContentRequests(
  offerings: CatalogOffering[],
  options?: { organicEnabled?: boolean; paidEnabled?: boolean },
): number {
  const products = offerings.filter((o) => o.kind === 'product');
  const services = offerings.filter((o) => o.kind === 'service');
  let count = 0;
  // Estimates what a default commit creates (pre-selected items only).
  if (options?.organicEnabled !== false) {
    count += Math.min(products.length, DEFAULT_SELECTED_CATALOG_PRODUCTS);
    count += Math.min(services.length, DEFAULT_SELECTED_CATALOG_SERVICES);
  }
  if (options?.paidEnabled) {
    count += Math.min(products.length, DEFAULT_SELECTED_CATALOG_PAID_PRODUCTS);
  }
  return count;
}
