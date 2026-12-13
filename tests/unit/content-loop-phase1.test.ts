import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_GROUNDING_REF, type BrandContext } from '@oma/domain';

const db = {
  contentItem: { findFirst: vi.fn() },
  brandProduct: { findFirst: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  discoveredProductService: { findFirst: vi.fn(), findMany: vi.fn() },
  catalogProductMedia: { count: vi.fn(), findMany: vi.fn() },
  weeklyProductPick: { updateMany: vi.fn(), findMany: vi.fn() },
};

// The weekly-picks media lookup now lives in @oma/db (weekly-picks-engine); use the real
// implementation against the mocked prisma client.
vi.mock('../../packages/db/src/prisma.service', () => ({ getPrisma: () => db }));
vi.mock('@oma/db', async () => {
  const engine = await vi.importActual<typeof import('../../packages/db/src/weekly-picks-engine')>(
    '../../packages/db/src/weekly-picks-engine',
  );
  return {
    productMediaAssetIds: engine.productMediaAssetIds,
    remotePreviewUrl: engine.remotePreviewUrl,
    getPrisma: () => db,
    tenantWhere: (tenantId: string, where: Record<string, unknown>) => ({ tenantId, ...where }),
    syncBrandProductsFromScan: vi.fn(),
    USABLE_PRODUCT_MEDIA: { reviewStatus: { not: 'REJECTED' } },
    WEEKLY_PICK_SNAPSHOT_SELECT: {},
    ensureBrandProductsForLatestScan: vi.fn(),
    generateWeeklyPicksForBrand: vi.fn(),
    loadWeeklyPerformanceSignals: vi.fn(),
    loadWeeklyPickCandidates: vi.fn(),
    recentMarketTrendTopics: vi.fn(),
    recentSearchQueries: vi.fn(),
    weeklyPickReasonsJson: (r: unknown) => r,
    Prisma: {},
  };
});
vi.mock('../../apps/api/src/billing/billing.service', () => ({
  billingService: { assertWriteAccess: vi.fn() },
}));
vi.mock('../../apps/api/src/media/media.service', () => ({
  mediaViewUrl: (id: string) => '/api/v1/media/' + id + '/view',
}));
vi.mock('../../apps/api/src/brand/brand.service', () => ({ brandTimezone: vi.fn() }));
vi.mock('../../apps/api/src/content/content-lock', () => ({ loadApprovalConfig: vi.fn() }));

const { loadContentProductLink, loadProductContentContext, withProductGroundingRef } =
  await import('../../apps/api/src/ai/product-content-context.service');
const { planProductContentFields } =
  await import('../../apps/api/src/content/plan-content-handoff.service');
const { markProductsFeatured, productMediaAssetIds } =
  await import('../../apps/api/src/catalog/weekly-picks.service');

const snapshot = {
  id: 'dp-new',
  name: 'Aloe Cream',
  description: 'Soothing cream',
  category: 'Skincare',
  priceAmount: '75',
  priceCurrency: 'SAR',
  compareAtPrice: '100',
  availability: 'InStock',
  attributesJson: JSON.stringify([
    { label: 'size', value: '50ml' },
    { label: '', value: 'x' },
  ]),
  sourceUrl: 'https://shop.example/aloe',
};

beforeEach(() => {
  for (const model of Object.values(db)) {
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
});

describe('product context for content AI', () => {
  it('resolves the stable product to its latest snapshot (tenant + brand scoped)', async () => {
    db.contentItem.findFirst.mockResolvedValue({
      contentType: 'CAROUSEL',
      brandProductId: 'bp1',
      discoveredProductId: 'dp-old',
      mediaAssetIds: ['m1', 'm2'],
    });
    db.brandProduct.findFirst.mockResolvedValue({ id: 'bp1', currentSnapshotId: 'dp-new' });
    db.discoveredProductService.findFirst.mockResolvedValue(snapshot);
    db.catalogProductMedia.count.mockResolvedValue(3);

    const link = await loadContentProductLink('t1', 'b1', 'c1');
    expect(link).toEqual({
      contentType: 'CAROUSEL',
      brandProductId: 'bp1',
      discoveredProductId: 'dp-old',
      postMediaCount: 2,
    });
    expect(db.contentItem.findFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: 't1',
      id: 'c1',
      brandId: 'b1',
    });
    const ctx = await loadProductContentContext('t1', 'b1', { link });
    expect(db.brandProduct.findFirst.mock.calls[0]![0].where).toMatchObject({
      id: 'bp1',
      tenantId: 't1',
      brandId: 'b1',
    });
    expect(db.discoveredProductService.findFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: 't1',
      id: 'dp-new',
      brandId: 'b1',
    });
    expect(ctx).toMatchObject({
      brand_product_id: 'bp1',
      discovered_product_id: 'dp-new',
      name: 'Aloe Cream',
      price: '75',
      currency: 'SAR',
      discount_pct: 25,
      attributes: [{ label: 'size', value: '50ml' }],
      media_count: 3,
      post_media_count: 2,
    });
  });

  it('falls back to an explicit product_id snapshot and returns null for foreign ids', async () => {
    db.brandProduct.findFirst.mockResolvedValue(null);
    db.discoveredProductService.findFirst.mockResolvedValueOnce(snapshot);
    db.catalogProductMedia.count.mockResolvedValue(0);
    const ctx = await loadProductContentContext('t1', 'b1', { productId: 'dp-new' });
    expect(ctx?.name).toBe('Aloe Cream');

    db.discoveredProductService.findFirst.mockResolvedValueOnce(null);
    expect(await loadProductContentContext('t1', 'b1', { productId: 'other-tenant' })).toBeNull();
    expect(await loadProductContentContext('t1', 'b1', {})).toBeNull();
  });

  it('adds a product grounding ref only when the brand profile is approved', () => {
    const product = {
      brand_product_id: 'bp1',
      discovered_product_id: 'dp1',
      name: 'Aloe',
      description: null,
      category: null,
      price: '75',
      compare_at_price: null,
      currency: 'SAR',
      discount_pct: null,
      availability: null,
      attributes: [],
      media_count: 0,
      post_media_count: 0,
      source_url: null,
    };
    const brand = { usedApprovedProfile: false, groundingRefs: [] } as unknown as BrandContext;
    expect(withProductGroundingRef(brand, product)).toBe(brand);
    const approved = { usedApprovedProfile: true, groundingRefs: [] } as unknown as BrandContext;
    const next = withProductGroundingRef(approved, product);
    expect(next.groundingRefs[0]).toMatchObject({
      ref: PRODUCT_GROUNDING_REF,
      sourceId: 'product:dp1',
      label: 'product: Aloe — 75 SAR',
    });
  });
});

describe('plan → content product handoff', () => {
  it('writes product ids and media (preview = first asset)', () => {
    const fields = planProductContentFields({
      plan_source_key: 'organic:catalog:product:aloe',
      track: 'organic',
      title: { en: 'x', ar: 'x' },
      description: { en: '', ar: '' },
      channels: [],
      formats: [],
      brief: {
        objective: { en: '', ar: '' },
        audience: { en: '', ar: '' },
        keyMessage: { en: '', ar: '' },
      },
      product: {
        brand_product_id: 'bp1',
        discovered_product_id: 'dp1',
        media_asset_ids: ['m1', 'm2', 'm1'],
      },
    });
    expect(fields).toEqual({
      brandProductId: 'bp1',
      discoveredProductId: 'dp1',
      mediaAssetIds: ['m1', 'm2'],
      previewAssetId: 'm1',
      previewAssetUrl: '/api/v1/media/m1/view',
    });
  });

  it('leaves non-product drafts untouched', () => {
    const fields = planProductContentFields({
      plan_source_key: 'organic:pillar:edu',
      track: 'organic',
      title: { en: 'x', ar: 'x' },
      description: { en: '', ar: '' },
      channels: [],
      formats: [],
      brief: {
        objective: { en: '', ar: '' },
        audience: { en: '', ar: '' },
        keyMessage: { en: '', ar: '' },
      },
    });
    expect(fields).toMatchObject({ brandProductId: null, mediaAssetIds: [], previewAssetId: null });
  });

  it('orders product media thumbnail-first and de-duplicates', async () => {
    db.catalogProductMedia.findMany.mockResolvedValue([
      {
        discoveredProductId: 'dp1',
        mediaAssetId: 'v1',
        role: 'SCAN_VIDEO',
        mediaAsset: { mime: 'video/mp4', status: 'ACTIVE' },
      },
      {
        discoveredProductId: 'dp1',
        mediaAssetId: 'i2',
        role: 'SCAN_IMAGE',
        mediaAsset: { mime: 'image/jpeg', status: 'ACTIVE' },
      },
      {
        discoveredProductId: 'dp1',
        mediaAssetId: 't1',
        role: 'SCAN_THUMBNAIL',
        mediaAsset: { mime: 'image/jpeg', status: 'ACTIVE' },
      },
      {
        discoveredProductId: 'dp1',
        mediaAssetId: 't1',
        role: 'GENERATED_IMAGE',
        mediaAsset: { mime: 'image/jpeg', status: 'ACTIVE' },
      },
    ]);
    const media = await productMediaAssetIds('t1', ['dp1']);
    expect(media.get('dp1')!.map((m) => m.mediaAssetId)).toEqual(['t1', 'i2', 'v1']);
    expect(db.catalogProductMedia.findMany.mock.calls[0]![0].where).toMatchObject({
      tenantId: 't1',
      reviewStatus: { not: 'REJECTED' },
    });
  });

  it("marks committed products featured and this week's picks used", async () => {
    await markProductsFeatured('t1', 'b1', ['bp1', 'bp1', ''], new Date('2026-12-13T10:00:00Z'));
    expect(db.brandProduct.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 't1', brandId: 'b1', id: { in: ['bp1'] } },
      data: { lastFeaturedAt: new Date('2026-12-13T10:00:00Z') },
    });
    expect(db.weeklyProductPick.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { weekStart: new Date('2026-12-07T00:00:00Z'), status: 'ACTIVE' },
      data: { status: 'USED' },
    });
    db.brandProduct.updateMany.mockClear();
    await markProductsFeatured('t1', 'b1', []);
    expect(db.brandProduct.updateMany).not.toHaveBeenCalled();
  });
});
