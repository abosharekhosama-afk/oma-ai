/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  scored: [] as Array<Record<string, any>>,
  items: [] as Array<Record<string, any>>,
  pick: null as null | Record<string, any>,
  hits: [] as Array<Record<string, any>>,
  itemWhere: null as null | Record<string, any>,
  breakItems: false,
  clusters: null as null | Record<string, any>,
  breakClusters: false,
  ab: [] as Array<Record<string, any>>,
}));

vi.mock('@oma/db', () => ({
  tenantWhere: (tenantId: string, where: Record<string, any>) => ({ tenantId, ...where }),
  loadD7ScoredPosts: async () => db.scored,
  loadAbResultsForStats: async () => db.ab,
  loadBrandListeningClusters: async () => {
    if (db.breakClusters) throw new Error('clusters down');
    return db.clusters;
  },
  getPrisma: () => ({
    contentItem: {
      findMany: async ({ where }: { where: Record<string, any> }) => {
        db.itemWhere = where;
        if (db.breakItems) throw new Error('db down');
        // mimic the filters the service relies on
        return db.items.filter(
          (i) =>
            where.id.in.includes(i.id) &&
            (where.archivedAt === null ? i.archivedAt == null : true) &&
            (where.clientVisible === true ? i.clientVisible !== false : true),
        );
      },
    },
    weeklyProductPick: { findFirst: async () => db.pick },
    listeningHit: { findMany: async () => db.hits },
  }),
}));
vi.mock('../../apps/api/src/strategy/strategy-evidence-pack.service', () => ({
  loadStrategyEvidencePack: async () => null,
}));
vi.mock('../../apps/api/src/ai/product-content-context.service', () => ({
  loadContentProductLink: async () => null,
  loadProductContentContext: async () => null,
}));

const { loadGenerationContext, generationContextView, clearGenerationContextCache } =
  await import('../../apps/api/src/ai/generation-context.service');

const now = new Date('2026-12-13T10:00:00Z');
const product: any = {
  brand_product_id: 'bp1',
  name: 'Aloe Face Cream',
  category: 'Skincare',
};

function scored(id: string, score: number, over: Record<string, any> = {}) {
  return {
    contentItemId: id,
    channel: 'instagram',
    contentType: 'REEL',
    score,
    publishedAt: new Date('2026-12-01T10:00:00Z'),
    reach: 1000,
    ...over,
  };
}
function item(id: string, over: Record<string, any> = {}) {
  return {
    id,
    captionEn: 'English caption for ' + id + ' with plenty of text',
    captionAr: null,
    archivedAt: null,
    clientVisible: true,
    ...over,
  };
}

const base = {
  tenantId: 't1',
  brandId: 'b1',
  channel: 'instagram',
  contentType: 'REEL',
  language: 'en' as const,
  now,
};

describe('loadGenerationContext', () => {
  beforeEach(() => {
    clearGenerationContextCache();
    db.scored = [];
    db.items = [];
    db.pick = null;
    db.hits = [];
    db.breakItems = false;
    db.clusters = null;
    db.breakClusters = false;
    db.ab = [];
  });

  it('returns nothing (prompt unchanged) when there is no data', async () => {
    const ctx = await loadGenerationContext({ ...base, product });
    expect(ctx.examples).toEqual([]);
    expect(ctx.examplesText).toBeNull();
    expect(ctx.angleText).toBeNull();
  });

  it('uses top posts, excluding archived and client-hidden ones and the slot itself', async () => {
    db.scored = [
      scored('good', 220),
      scored('hidden', 400),
      scored('archived', 390),
      scored('self', 380),
      scored('weak', 90),
    ];
    db.items = [
      item('good'),
      item('hidden', { clientVisible: false }),
      item('archived', { archivedAt: new Date() }),
      item('self'),
      item('weak'),
    ];
    const ctx = await loadGenerationContext({ ...base, product, contentId: 'self' });
    expect(ctx.examples.map((e) => e.contentItemId)).toEqual(['good']);
    expect(ctx.examplesText).toContain('Example 1');
    expect(db.itemWhere).toMatchObject({ archivedAt: null, clientVisible: true });
  });

  it('adds the weekly pick reason, recommended format and a matching audience question', async () => {
    db.pick = {
      weekStart: new Date('2026-12-13T00:00:00Z'),
      recommendedFormat: 'REEL',
      reasonJson: [
        {
          code: 'store_trending',
          weight: 8,
          label: { en: 'Trending in store', ar: 'رائج في المتجر' },
        },
        { code: 'has_media', weight: 2, label: { en: 'Has media', ar: 'يوجد وسائط' } },
      ],
    };
    db.hits = [
      { content: 'Random chatter', likeCount: 9 },
      { content: 'Does the aloe face cream suit oily skin?', likeCount: 2 },
    ];
    const ctx = await loadGenerationContext({ ...base, product });
    expect(ctx.angle?.pick?.reasons.map((r) => r.code)).toEqual(['store_trending']);
    expect(ctx.angle?.pick?.recommendedFormat).toBe('REEL');
    expect(ctx.angleText).toContain('Trending in store');
    expect(ctx.angleText).toContain('oily skin?');
    const view = generationContextView(ctx, 'ar');
    expect(view.summary.map((s) => s.kind)).toEqual(['reason', 'format', 'question']);
    expect(view.summary[0]!.text).toBe('رائج في المتجر');
  });

  const weeklyClusters = (clusters: Array<Record<string, any>>) => ({
    weekStart: '2026-12-07',
    currentWeek: true,
    mentions: 30,
    prevMentions: 20,
    computedAt: now,
    clusters: clusters.map((c) => ({
      labelSource: 'RULE',
      prevMentions: 0,
      trendPct: null,
      sentiment: { positive: 0, neutral: 0, negative: 0 },
      examples: [],
      ...c,
    })),
  });

  it('prefers the weekly cluster (best audience question, with trend) over raw mentions', async () => {
    db.hits = [{ content: 'Does the aloe face cream suit oily skin?', likeCount: 2 }];
    db.clusters = weeklyClusters([
      {
        key: 'TOPIC:aloe',
        kind: 'TOPIC',
        label: 'aloe cream',
        terms: ['aloe', 'cream'],
        mentions: 9,
        trend: 'flat',
      },
      {
        key: 'QUESTION:oily',
        kind: 'QUESTION',
        label: 'Is the aloe face cream good for dry skin?',
        terms: ['aloe', 'cream', 'dry'],
        mentions: 5,
        trend: 'up',
        trendPct: 66,
      },
    ]);
    const ctx = await loadGenerationContext({ ...base, product });
    expect(ctx.angle?.listening).toMatchObject({
      kind: 'question',
      source: 'cluster',
      trend: 'up',
    });
    expect(ctx.angleText).toContain('dry skin');
    expect(ctx.angleText).toContain('rising this week');
    expect(ctx.angleText).not.toContain('oily skin');
    const view = generationContextView(ctx, 'en');
    expect(view.summary.some((s) => s.kind === 'question')).toBe(true);
  });

  it('falls back to raw mentions when clusters are missing or fail to load', async () => {
    db.hits = [{ content: 'Does the aloe face cream suit oily skin?', likeCount: 2 }];
    db.clusters = null;
    expect((await loadGenerationContext({ ...base, product })).angleText).toContain('oily skin?');
    clearGenerationContextCache();
    db.breakClusters = true;
    expect((await loadGenerationContext({ ...base, product })).angleText).toContain('oily skin?');
  });

  it('skips the angle when the slot has no product', async () => {
    db.pick = { weekStart: now, recommendedFormat: 'REEL', reasonJson: '[]' };
    const ctx = await loadGenerationContext({ ...base, product: null });
    expect(ctx.angle).toBeNull();
  });

  it('adds the measured winning hook for the channel as prompt guidance', async () => {
    db.scored = [
      ...[1, 2, 3].map((i) => scored('q' + i, 130, { hookType: 'QUESTION', ctaType: 'DM' })),
      ...[1, 2, 3].map((i) => scored('s' + i, 80, { hookType: 'STATISTIC', ctaType: 'NONE' })),
    ];
    const ctx = await loadGenerationContext({ ...base, product: null });
    expect(ctx.hookGuidance).toContain('question hook');
    expect(ctx.hookGuidance).toContain('instagram');
    expect(generationContextView(ctx, 'en').hook_guidance).toBe(ctx.hookGuidance);
  });

  it('has no hook guidance until a hook wins (prompt unchanged)', async () => {
    db.scored = [scored('a', 130, { hookType: 'QUESTION' })];
    expect((await loadGenerationContext({ ...base, product: null })).hookGuidance).toBeNull();
  });

  it('fails soft when the database throws', async () => {
    db.scored = [scored('good', 220)];
    db.breakItems = true;
    const ctx = await loadGenerationContext({ ...base, product });
    expect(ctx.examples).toEqual([]);
  });
});
