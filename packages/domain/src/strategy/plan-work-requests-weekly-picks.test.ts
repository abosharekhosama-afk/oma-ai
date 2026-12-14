import { describe, expect, it } from 'vitest';
import {
  buildPlanWorkRequestDrafts,
  orderCatalogProductsByWeeklyPicks,
} from './plan-work-requests';
import { slugForCatalogName, type CatalogOffering } from '../brand/catalog-offerings';
import { planSlotAngle, planSlotContentText } from '../content/plan-content-handoff';

const offerings: CatalogOffering[] = Array.from({ length: 14 }).map((_, i) => ({
  kind: 'product' as const,
  slug: `product-${i}`,
  name: `Product ${i}`,
  product_id: `dp-${i}`,
  primary_media_view_url: i < 12 ? `/api/v1/media/m${i}/view` : undefined,
}));

const base = {
  strategyName: 'S',
  foundation: {},
  organicEnabled: true,
  paidEnabled: false,
  organic: { channels: ['Instagram'], formats: ['Post'] },
  paid: null,
  audiences: [],
  catalogOfferings: offerings,
};

describe('plan drafts with weekly picks (content loop phase 1)', () => {
  it('keeps legacy behavior without picks: first 10 selected, product refs from snapshots', () => {
    const drafts = buildPlanWorkRequestDrafts(base).filter((d) =>
      d.plan_source_key.includes(':catalog:'),
    );
    expect(drafts.filter((d) => d.default_selected).length).toBe(10);
    expect(drafts[0]!.product).toMatchObject({ discovered_product_id: 'dp-0', weekly_pick: false });
  });

  it('puts picks first and selects only picks, carrying stable ids and media', () => {
    const drafts = buildPlanWorkRequestDrafts({
      ...base,
      weeklyPicks: [
        {
          brand_product_id: 'bp-9',
          discovered_product_id: 'dp-9',
          name: 'Product 9',
          media_asset_ids: ['m9a', 'm9b'],
        },
        { brand_product_id: 'bp-3', discovered_product_id: 'dp-3', name: 'Product 3' },
        {
          brand_product_id: 'bp-new',
          discovered_product_id: 'dp-new',
          name: 'New Arrival',
          price: '10 SAR',
        },
      ],
    }).filter((d) => d.plan_source_key.includes(':catalog:'));
    expect(drafts.slice(0, 3).map((d) => d.product?.brand_product_id)).toEqual([
      'bp-9',
      'bp-3',
      'bp-new',
    ]);
    expect(drafts.filter((d) => d.default_selected).length).toBe(3);
    expect(drafts[0]!.product).toMatchObject({
      media_asset_ids: ['m9a', 'm9b'],
      weekly_pick: true,
    });
    expect(drafts[2]!.title.en).toContain('New Arrival');
    // Every catalog line still exists (picker shows the rest unselected).
    expect(drafts.length).toBe(15);
  });

  it('matches picks by name when snapshot ids changed between scans', () => {
    const lines = orderCatalogProductsByWeeklyPicks(offerings, [
      { brand_product_id: 'bp-5', discovered_product_id: 'dp-other-scan', name: 'Product 5' },
    ]);
    expect(lines[0]!.item.product_id).toBe('dp-5');
    expect(lines[0]!.pick?.brand_product_id).toBe('bp-5');
    expect(lines).toHaveLength(offerings.length);
  });

  it('gives Arabic product names unique plan keys (no more "item" collisions)', () => {
    const a = slugForCatalogName('كريم الوجه');
    const b = slugForCatalogName('سيروم فيتامين سي');
    expect(a).toMatch(/^item-/);
    expect(a).not.toBe(b);
    expect(slugForCatalogName('كريم الوجه')).toBe(a);
    const drafts = buildPlanWorkRequestDrafts({
      ...base,
      catalogOfferings: [
        { kind: 'product', slug: 'item', name: 'أ' },
        { kind: 'product', slug: 'item', name: 'ب' },
      ],
    }).filter((d) => d.plan_source_key.includes(':catalog:'));
    expect(new Set(drafts.map((d) => d.plan_source_key)).size).toBe(2);
  });
});

describe('plan slot angles', () => {
  it('differentiates extra slot posts and proposes a caption from the key message', () => {
    const draft = {
      title: { en: 'S — Education', ar: 'S — تعليم' },
      brief: {
        objective: { en: 'o', ar: 'o' },
        audience: { en: 'a', ar: 'a' },
        keyMessage: { en: 'Learn daily', ar: 'تعلّم يومياً' },
      },
    };
    const first = planSlotContentText(draft, 0);
    const second = planSlotContentText(draft, 1);
    expect(first.titleEn).not.toBe(second.titleEn);
    expect(first.captionEn).toContain('Learn daily');
    expect(first.captionAr).toContain('تعلّم يومياً');
    expect(first.titleAr).toContain('·');
    expect(planSlotAngle(0).key).not.toBe('spotlight');
    expect(planSlotAngle(5).key).toBe('spotlight');
  });
});
