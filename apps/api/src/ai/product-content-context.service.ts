import { getPrisma, tenantWhere } from '@oma/db';
import {
  discountPercent,
  normalizeProductContentContext,
  PRODUCT_GROUNDING_REF,
  type BrandContext,
  type ContentType,
  type ProductContentContext,
} from '@oma/domain';

export type ContentProductLink = {
  contentType: ContentType | null;
  brandProductId: string | null;
  discoveredProductId: string | null;
  postMediaCount: number;
};

function parseAttributes(raw: string | null | undefined): Array<{ label: string; value: string }> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((a) => {
        const r = (a ?? {}) as Record<string, unknown>;
        return { label: String(r.label ?? '').trim(), value: String(r.value ?? '').trim() };
      })
      .filter((a) => a.label && a.value);
  } catch {
    return [];
  }
}

/** The post's format and product link (null fields when the post is not product content). */
export async function loadContentProductLink(
  tenantId: string,
  brandId: string,
  contentId: string | undefined,
): Promise<ContentProductLink | null> {
  if (!contentId) return null;
  const row = await getPrisma().contentItem.findFirst({
    where: tenantWhere(tenantId, { id: contentId, brandId }),
    select: {
      contentType: true,
      brandProductId: true,
      discoveredProductId: true,
      mediaAssetIds: true,
    },
  });
  if (!row) return null;
  return {
    contentType: row.contentType,
    brandProductId: row.brandProductId,
    discoveredProductId: row.discoveredProductId,
    postMediaCount: row.mediaAssetIds.length,
  };
}

/**
 * Content loop phase 1: real product facts for content AI. Resolution order: the post's stable
 * product (latest snapshot), then its scan snapshot, then an explicit product_id (stable id or
 * snapshot id). Always tenant + brand scoped; null when nothing matches.
 */
export async function loadProductContentContext(
  tenantId: string,
  brandId: string,
  input: { link?: ContentProductLink | null; productId?: string | null },
): Promise<ProductContentContext | null> {
  const prisma = getPrisma();
  const brandProductIds = [input.link?.brandProductId, input.productId].filter((x): x is string =>
    Boolean(x),
  );
  let brandProductId: string | null = null;
  let snapshotId: string | null = null;
  for (const id of brandProductIds) {
    const bp = await prisma.brandProduct.findFirst({
      where: { id, tenantId, brandId },
      select: { id: true, currentSnapshotId: true },
    });
    if (bp?.currentSnapshotId) {
      brandProductId = bp.id;
      snapshotId = bp.currentSnapshotId;
      break;
    }
  }
  if (!snapshotId) {
    snapshotId = input.link?.discoveredProductId ?? input.productId ?? null;
  }
  if (!snapshotId) return null;
  const snap = await prisma.discoveredProductService.findFirst({
    where: tenantWhere(tenantId, { id: snapshotId, brandId }),
    select: {
      id: true,
      name: true,
      description: true,
      category: true,
      priceAmount: true,
      priceCurrency: true,
      compareAtPrice: true,
      availability: true,
      attributesJson: true,
      sourceUrl: true,
    },
  });
  if (!snap) return null;
  const mediaCount = await prisma.catalogProductMedia.count({
    where: { tenantId, brandId, discoveredProductId: snap.id, reviewStatus: { not: 'REJECTED' } },
  });
  return normalizeProductContentContext({
    brand_product_id: brandProductId ?? input.link?.brandProductId ?? null,
    discovered_product_id: snap.id,
    name: snap.name,
    description: snap.description,
    category: snap.category,
    price: snap.priceAmount,
    compare_at_price: snap.compareAtPrice,
    currency: snap.priceCurrency,
    discount_pct: discountPercent(snap.priceAmount, snap.compareAtPrice),
    availability: snap.availability,
    attributes: parseAttributes(snap.attributesJson),
    media_count: mediaCount,
    post_media_count: input.link?.postMediaCount ?? 0,
    source_url: snap.sourceUrl,
  });
}

/**
 * With an approved profile, product facts become a citable ref so factual variants about the
 * product pass grounding. Without one the brand context is unchanged (generic copy rules).
 */
export function withProductGroundingRef(
  brand: BrandContext,
  product: ProductContentContext | null,
): BrandContext {
  if (!product || !brand.usedApprovedProfile) return brand;
  if (brand.groundingRefs.some((r) => r.ref === PRODUCT_GROUNDING_REF)) return brand;
  return {
    ...brand,
    groundingRefs: [
      ...brand.groundingRefs,
      {
        ref: PRODUCT_GROUNDING_REF,
        kind: 'profile',
        sourceId: `product:${product.discovered_product_id ?? product.brand_product_id ?? ''}`,
        label:
          `product: ${product.name}${product.price ? ` — ${product.price}${product.currency ? ' ' + product.currency : ''}` : ''}`.slice(
            0,
            120,
          ),
      },
    ],
  };
}
