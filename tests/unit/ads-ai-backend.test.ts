/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory Prisma fakes */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../packages/db/src/prisma.service', () => ({
  getPrisma: () => {
    throw new Error('tests inject prisma');
  },
}));

vi.mock('@oma/db', async () => {
  const adsAi = await vi.importActual<any>('../../packages/db/src/ads-ai');
  return { ...adsAi };
});

import { recomputeAdsIntelligence, runAdsAiTick } from '../../packages/db/src/ads-ai';
import { AdsAiService } from '../../apps/api/src/ads/ads-ai.service';
import { DomainError, SYSTEM_PROFILES, hasCapability } from '@oma/domain';

const NOW = new Date('2026-12-20T12:00:00.000Z');
type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('in' in value) return (value.in as unknown[]).includes(row[key]);
      if ('not' in value) return row[key] !== value.not;
      if ('gte' in value) return new Date(row[key]).getTime() >= new Date(value.gte).getTime();
      if ('lte' in value) return new Date(row[key]).getTime() <= new Date(value.lte).getTime();
      return true;
    }
    if (value instanceof Date) {
      return row[key] instanceof Date && row[key].getTime() === value.getTime();
    }
    return row[key] === value;
  });
}

const TABLES = [
  'brandWorkspace',
  'profileVersion',
  'contentItem',
  'postMetricSnapshot',
  'adCampaign',
  'adMetricDaily',
  'adAiSuggestion',
  'adAiWarning',
  'adAiInsight',
  'adCopyVariant',
  'listeningRule',
  'listeningHit',
  'listeningTrend',
  'listeningTopicCluster',
  'capabilityGrant',
  'membership',
  'notification',
] as const;

function makePrisma(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = Object.fromEntries(TABLES.map((t) => [t, seed[t] ?? []]));
  const delegate = (table: string) => ({
    findFirst: async ({ where = {} }: Row = {}) =>
      tables[table].find((r) => matches(r, where)) ?? null,
    findMany: async ({ where = {}, orderBy, take }: Row = {}) => {
      let rows = tables[table].filter((r) => matches(r, where));
      if (orderBy && typeof orderBy === 'object') {
        const [field, dir] = Object.entries(orderBy)[0] as [string, string];
        rows = [...rows].sort((a, b) => {
          const av = a[field] instanceof Date ? a[field].getTime() : a[field];
          const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
          return dir === 'desc' ? (bv > av ? 1 : -1) : av > bv ? 1 : -1;
        });
      }
      return take ? rows.slice(0, take) : rows;
    },
    create: async ({ data }: Row) => {
      const row = { createdAt: NOW, updatedAt: NOW, ...data };
      tables[table].push(row);
      return row;
    },
    update: async ({ where, data }: Row) => {
      const row = tables[table].find((r) => matches(r, where));
      if (!row) throw new Error(`not found in ${table}`);
      Object.assign(row, data, { updatedAt: NOW });
      return row;
    },
    upsert: async ({ where, create, update }: Row) => {
      const compound = Object.values(where)[0] as Row;
      const key =
        where && typeof compound === 'object' && compound !== null && !('id' in where)
          ? compound
          : where;
      const existing = tables[table].find((r) => matches(r, key));
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      tables[table].push(create);
      return create;
    },
    createMany: async ({ data, skipDuplicates }: Row) => {
      let count = 0;
      for (const row of data) {
        if (
          skipDuplicates &&
          tables[table].some((r) => r.tenantId === row.tenantId && r.dedupeKey === row.dedupeKey)
        ) {
          continue;
        }
        tables[table].push(row);
        count += 1;
      }
      return { count };
    },
    updateMany: async ({ where, data }: Row) => {
      let count = 0;
      for (const row of tables[table]) {
        if (matches(row, where)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    },
    count: async ({ where = {} }: Row = {}) =>
      tables[table].filter((r) => matches(r, where)).length,
  });
  const prisma: any = Object.fromEntries(TABLES.map((t) => [t, delegate(t)]));
  return { prisma, tables };
}

function seedWorld() {
  const metrics = Array.from({ length: 7 }, (_, i) => ({
    id: `m${i}`,
    tenantId: 't1',
    adCampaignId: 'c1',
    date: new Date(`2026-12-${14 + i}T00:00:00.000Z`),
    impressions: 10000,
    reach: 8000,
    clicks: 40,
    spend: 100,
    conversions: 0,
    revenue: 0,
    source: 'platform',
  }));
  return makePrisma({
    brandWorkspace: [
      {
        id: 'b1',
        tenantId: 't1',
        name: 'FitFood',
        deletedAt: null,
        currentApprovedProfileVersionId: null,
      },
      {
        id: 'b2',
        tenantId: 't2',
        name: 'Other',
        deletedAt: null,
        currentApprovedProfileVersionId: null,
      },
    ],
    contentItem: [
      {
        id: 'post1',
        tenantId: 't1',
        brandId: 'b1',
        titleEn: 'Fitness meal plan',
        titleAr: '',
        captionEn: 'Our fitness meal plan is here',
        captionAr: '',
        contentType: 'POST',
        channel: 'instagram',
        status: 'PUBLISHED_SAMPLE',
        approvalState: 'APPROVED',
        publishedAt: new Date('2026-12-18T10:00:00Z'),
        updatedAt: new Date('2026-12-18T10:00:00Z'),
        previewAssetUrl: 'https://x.test/p.png',
        previewAssetId: null,
        hookType: 'OFFER',
        ctaType: 'SHOP',
        labels: ['fitness'],
        archivedAt: null,
      },
      {
        id: 'post-other-tenant',
        tenantId: 't2',
        brandId: 'b2',
        titleEn: 'Secret',
        titleAr: '',
        captionEn: 'secret',
        captionAr: '',
        contentType: 'POST',
        channel: 'instagram',
        status: 'PUBLISHED_SAMPLE',
        approvalState: 'APPROVED',
        publishedAt: new Date('2026-12-18T10:00:00Z'),
        updatedAt: new Date('2026-12-18T10:00:00Z'),
        previewAssetUrl: null,
        previewAssetId: null,
        hookType: null,
        ctaType: null,
        labels: [],
        archivedAt: null,
      },
    ],
    postMetricSnapshot: [
      {
        id: 'snap1',
        tenantId: 't1',
        brandId: 'b1',
        contentItemId: 'post1',
        impressions: 10000,
        reach: 8000,
        likes: 300,
        comments: 60,
        shares: 40,
        views: 0,
        excluded: false,
      },
    ],
    adCampaign: [
      {
        id: 'c1',
        tenantId: 't1',
        brandId: 'b1',
        contentItemId: 'post1',
        name: 'Sales push',
        platform: 'meta',
        objective: 'sales',
        status: 'active',
        mode: 'live',
        budgetTotal: 700,
        budgetDaily: 100,
        currency: 'USD',
        startDate: new Date('2026-12-14T00:00:00.000Z'),
        endDate: new Date('2026-12-20T00:00:00.000Z'),
        audienceJson: JSON.stringify({
          locations: ['Dubai'],
          ageMin: 18,
          ageMax: 65,
          genders: ['all'],
          interests: ['fitness', 'food', 'travel', 'tech'],
          languages: [],
        }),
        creativeJson: JSON.stringify({ title: 'Sale', caption: 'Buy', imageUrl: null }),
        destinationUrl: 'https://x.test',
        destinationType: 'url',
        whatsappNumber: null,
        origin: 'oma',
        externalCampaignId: null,
        createdBy: 'u-mgr',
      },
    ],
    adMetricDaily: metrics,
    listeningTrend: [
      {
        id: 'tr1',
        tenantId: 't1',
        brandId: 'b1',
        term: 'fitness',
        kind: 'KEYWORD',
        changePct: 60,
        recent: 80,
        risingJson: '[]',
      },
    ],
    membership: [
      { id: 'mem-mgr', tenantId: 't1', userId: 'u-mgr', status: 'ACTIVE' },
      { id: 'mem-approver', tenantId: 't1', userId: 'u-approver', status: 'ACTIVE' },
    ],
    capabilityGrant: [
      {
        id: 'g1',
        tenantId: 't1',
        membershipId: 'mem-mgr',
        capabilityCode: 'ads.manage',
        revokedAt: null,
      },
      {
        id: 'g2',
        tenantId: 't1',
        membershipId: 'mem-approver',
        capabilityCode: 'content.approve',
        revokedAt: null,
      },
    ],
  });
}

function makeService(
  prisma: any,
  overrides: Partial<ConstructorParameters<typeof AdsAiService>[0]> = {},
) {
  return new AdsAiService({
    prisma,
    recompute: (tenantId, brandId) =>
      recomputeAdsIntelligence(tenantId, { brandId, now: NOW, prisma }),
    manageExternal: async () => {
      throw new Error('no external campaign in tests');
    },
    aiStatus: () => ({
      availability: 'NOT_CONFIGURED',
      reason: 'provider_key_missing',
      ai_provider: 'openai',
      mode: 'offline',
      missing_config: ['OPENAI_API_KEY'],
    }),
    now: () => NOW,
    ...overrides,
  });
}

describe('ads ai recompute', () => {
  it('creates suggestion, severe warning, insight; notifies only ads.manage holders, deduped', async () => {
    const { prisma, tables } = seedWorld();
    const first = await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    expect(first.suggestions).toBe(1);
    expect(first.severe_warnings).toBeGreaterThanOrEqual(1);
    expect(first.notifications).toBeGreaterThanOrEqual(1);

    const suggestion = tables.adAiSuggestion[0];
    expect(suggestion.contentItemId).toBe('post1');
    expect(suggestion.score).toBeGreaterThan(50);
    expect(JSON.parse(suggestion.reasonsJson).length).toBeGreaterThan(0);

    const warning = tables.adAiWarning.find((w) => w.code === 'underperformance');
    expect(warning?.severity).toBe('severe');
    expect(JSON.parse(warning!.actionsJson).map((a: Row) => a.action)).toContain('pause_campaign');

    const notified = tables.notification.map((n) => n.recipientUserId);
    expect(notified).toContain('u-mgr');
    expect(notified).not.toContain('u-approver');
    expect(tables.notification.every((n) => n.type === 'ads.ai_warning_severe')).toBe(true);

    const insight = JSON.parse(tables.adAiInsight[0].payloadJson);
    expect(insight.forecast.data_basis).toBeTruthy();
    expect(insight.narrative.ai_enriched).toBe(false);
    expect(insight.budget_allocation.allocations.length).toBeGreaterThan(0);
    expect(insight.listening.alerts.map((a: Row) => a.code)).toContain('trend_rising');

    // Second recompute: no duplicate rows, no duplicate notifications.
    const second = await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    expect(second.notifications).toBe(0);
    expect(tables.adAiSuggestion).toHaveLength(1);
    expect(tables.adAiInsight).toHaveLength(1);
  });

  it('tenant isolation: other tenant content/brand never leaks in', async () => {
    const { prisma, tables } = seedWorld();
    await recomputeAdsIntelligence('t1', { now: NOW, prisma });
    expect(tables.adAiSuggestion.every((s) => s.tenantId === 't1')).toBe(true);
    expect(tables.adAiSuggestion.some((s) => s.contentItemId === 'post-other-tenant')).toBe(false);

    const service = makeService(prisma);
    await expect(service.insights('t1', 'b2')).rejects.toMatchObject({ status: 404 });
    await expect(service.campaignAnalysis('t2', 'c1')).rejects.toMatchObject({ status: 404 });
    const suggestionId = tables.adAiSuggestion[0].id;
    await expect(service.dismissSuggestion('t2', 'u-x', suggestionId)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('suggestions are restricted to the selected brand; no brand = all brands', async () => {
    const { prisma, tables } = seedWorld();
    tables.brandWorkspace.push({
      id: 'b3',
      tenantId: 't1',
      name: 'Darna',
      deletedAt: null,
      currentApprovedProfileVersionId: null,
    });
    // Fresh insight so suggestions() does not trigger a recompute.
    tables.adAiInsight.push({ id: 'ins-b1', tenantId: 't1', brandId: 'b1', computedAt: NOW });
    const suggestionRow = (id: string, brandId: string, score: number) => ({
      id,
      tenantId: 't1',
      brandId,
      contentItemId: `post-${id}`,
      score,
      status: 'active',
      dataSource: 'organic',
      signalsJson: '{}',
      reasonsJson: JSON.stringify([{ code: 'no_organic_metrics_yet', params: {} }]),
      suggestedJson: '{}',
      computedAt: NOW,
      snoozedUntil: null,
      dismissedAt: null,
    });
    tables.adAiSuggestion.push(suggestionRow('s-b1', 'b1', 60), suggestionRow('s-b3', 'b3', 90));
    const service = makeService(prisma);
    const scoped = await service.suggestions('t1', { brandId: 'b1' });
    expect(scoped.data.map((row: Row) => row.id)).toEqual(['s-b1']);
    expect(scoped.data.every((row: Row) => row.brand_id === 'b1')).toBe(true);
    const all = await service.suggestions('t1', {});
    expect(all.data.map((row: Row) => row.id).sort()).toEqual(['s-b1', 's-b3']);
  });

  it('dismiss and snooze state survives recompute', async () => {
    const { prisma, tables } = seedWorld();
    const service = makeService(prisma);
    await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    const id = tables.adAiSuggestion[0].id;

    const snoozed = await service.snoozeSuggestion('t1', 'u-mgr', id, { days: 3 });
    expect(snoozed.data.status).toBe('snoozed');
    await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    expect(tables.adAiSuggestion[0].status).toBe('snoozed');
    expect((await service.suggestions('t1', { brandId: 'b1' })).data).toHaveLength(0);

    await service.dismissSuggestion('t1', 'u-mgr', id);
    await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    expect(tables.adAiSuggestion[0].status).toBe('dismissed');
    const withDismissed = await service.suggestions('t1', {
      brandId: 'b1',
      includeDismissed: true,
    });
    expect(withDismissed.data[0]?.status).toBe('dismissed');
  });

  it('worker tick respects disable flag and staleness', async () => {
    const { prisma } = seedWorld();
    expect(await runAdsAiTick({ now: NOW, prisma, env: { ADS_AI_JOB: 'false' } })).toMatchObject({
      skipped: true,
    });
    const tick = await runAdsAiTick({ now: NOW, prisma, env: {} });
    expect(tick.computed).toBe(1);
    const again = await runAdsAiTick({ now: NOW, prisma, env: {} });
    expect(again.computed).toBe(0); // insight still fresh
  });
});

describe('ads ai apply (approve-to-apply, never auto-spend)', () => {
  async function setup() {
    const world = seedWorld();
    await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma: world.prisma });
    const warning = world.tables.adAiWarning.find((w) => w.code === 'underperformance')!;
    return { ...world, warning, service: makeService(world.prisma) };
  }

  it('pause applies only on explicit human action and marks warning applied', async () => {
    const { tables, warning, service } = await setup();
    expect(tables.adCampaign[0].status).toBe('active'); // recompute changed nothing
    const res = await service.applyWarning('t1', 'u-mgr', warning.id, {
      action: 'pause_campaign',
    });
    expect(tables.adCampaign[0].status).toBe('paused');
    expect(res.data.status).toBe('applied');
    expect(res.result).toMatchObject({ kind: 'pause', status: 'paused' });
    await expect(
      service.applyWarning('t1', 'u-mgr', warning.id, { action: 'pause_campaign' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('reduce_daily_budget lowers daily, total unchanged', async () => {
    const { tables, warning, service } = await setup();
    const res = await service.applyWarning('t1', 'u-mgr', warning.id, {
      action: 'reduce_daily_budget',
    });
    expect(tables.adCampaign[0].budgetDaily).toBe(80);
    expect(tables.adCampaign[0].budgetTotal).toBe(700);
    expect(res.result.new_daily_budget).toBe(80);
  });

  it('audience draft is a paused draft capped at unspent remainder', async () => {
    const { tables, warning, service } = await setup();
    // Spend is 700 of 700 in the seed; top the budget up so a remainder exists.
    tables.adCampaign[0].budgetTotal = 1000;
    const res = await service.applyWarning('t1', 'u-mgr', warning.id, {
      action: 'narrow_audience_draft',
    });
    const draft = tables.adCampaign.find((c) => c.id === res.result.draft_campaign_id);
    expect(draft?.status).toBe('draft');
    expect(draft?.mode).toBeNull();
    expect(draft?.budgetTotal).toBe(300);
    expect(JSON.parse(draft!.audienceJson).interests).toHaveLength(3);
    expect(tables.adCampaign[0].status).toBe('active'); // live campaign untouched
  });

  it('resume / budget increase are refused before touching anything', async () => {
    const { tables, warning, service } = await setup();
    for (const action of ['resume', 'increase_budget', 'resume_campaign']) {
      await expect(
        service.applyWarning('t1', 'u-mgr', warning.id, { action }),
      ).rejects.toMatchObject({ status: 400, messageKey: 'errors.ads.ai_action_not_safe' });
    }
    expect(tables.adCampaign[0].status).toBe('active');
    expect(tables.adAiWarning.find((w) => w.id === warning.id)?.status).toBe('open');
  });

  it('acknowledge is idempotent', async () => {
    const { warning, service } = await setup();
    const first = await service.acknowledgeWarning('t1', 'u-mgr', warning.id);
    const second = await service.acknowledgeWarning('t1', 'u-mgr', warning.id);
    expect(first.data.status).toBe('acknowledged');
    expect(second.data.status).toBe('acknowledged');
  });
});

describe('ads ai variants + AI fallback honesty', () => {
  it('templates work with no AI provider; explicit ai=true reports NOT_CONFIGURED', async () => {
    const { prisma, tables } = seedWorld();
    const service = makeService(prisma);
    const res = await service.generateVariants('t1', 'u-mgr', 'c1', { count: 3, ai: true });
    expect(res.data).toHaveLength(3);
    expect(res.data.every((v: Row) => v.source === 'template')).toBe(true);
    expect(res.ai_enriched).toBe(false);
    expect(res.ai_error_code).toBe('NOT_CONFIGURED');
    expect(tables.adCopyVariant).toHaveLength(3);

    const listed = await service.listVariants('t1', 'c1');
    expect(listed.data).toHaveLength(3);
    expect(listed.winner.winner_id).toBeNull();
    expect(listed.winner.confidence).toBe('insufficient_data');
  });

  it('provider error falls back to templates with honest error code', async () => {
    const { prisma } = seedWorld();
    const service = makeService(prisma, {
      aiStatus: () => ({ availability: 'AVAILABLE', reason: 'live', mode: 'live' }),
      enrichVariants: async () => {
        throw new DomainError('AI_UNAVAILABLE', 'provider down', 503, 'errors.ai_unavailable', [
          { code: 'PROVIDER_ERROR' },
        ]);
      },
    });
    const res = await service.generateVariants('t1', 'u-mgr', 'c1', { count: 2 });
    expect(res.data).toHaveLength(2);
    expect(res.ai_enriched).toBe(false);
    expect(res.ai_error_code).toBe('PROVIDER_ERROR');
  });

  it('AI enrichment success is labelled source=ai', async () => {
    const { prisma } = seedWorld();
    const service = makeService(prisma, {
      aiStatus: () => ({ availability: 'AVAILABLE', reason: 'live', mode: 'live' }),
      enrichVariants: async (input) =>
        Array.from({ length: input.count }, () => ({
          angle: 'direct_benefit' as const,
          headline: 'AI headline',
          primary_text: 'AI copy',
          cta: 'Shop now',
          language: 'en' as const,
          source: 'ai' as const,
        })),
    });
    const res = await service.generateVariants('t1', 'u-mgr', 'c1', { count: 2 });
    expect(res.ai_enriched).toBe(true);
    expect(res.data.every((v: Row) => v.source === 'ai')).toBe(true);
  });

  it('insights enrichment failure keeps deterministic narrative + error code', async () => {
    const { prisma } = seedWorld();
    const service = makeService(prisma, {
      enrichNarrative: async () => {
        throw new DomainError('AI_UNAVAILABLE', 'down', 503, 'errors.ai_unavailable', [
          { code: 'PROVIDER_ERROR' },
        ]);
      },
    });
    const res = await service.recompute('t1', 'u-mgr', { brand_id: 'b1', ai_enrich: true });
    expect(res.ai_enriched).toBe(false);
    expect(res.ai_error_code).toBe('PROVIDER_ERROR');
    const insights = await service.insights('t1', 'b1');
    expect(insights.data.narrative.en).toContain('FitFood');
    expect(insights.data.narrative.ai_enriched).toBe(false);
    expect(insights.data.narrative.ai_error_code).toBe('PROVIDER_ERROR');
    expect(insights.data.ai.enriched).toBe(false);
  });

  it('campaign analysis includes benchmark, anomalies and listening context', async () => {
    const { prisma } = seedWorld();
    const service = makeService(prisma);
    await recomputeAdsIntelligence('t1', { brandId: 'b1', now: NOW, prisma });
    const res = await service.campaignAnalysis('t1', 'c1');
    expect(res.data.data_source).toBe('platform');
    expect(res.data.benchmark.basis).toBe('objective_reference');
    expect(res.data.warnings.length).toBeGreaterThan(0);
    expect(res.data.listening.negative_wave).toBe(false);
    const alerts = await service.listeningAlerts('t1', 'b1');
    expect(alerts.data.map((a: Row) => a.code)).toContain('trend_rising');
  });
});

describe('ads ai permission matrix', () => {
  it('every ads-ai controller endpoint requires ads.manage', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'apps/api/src/ads/ads-ai.controller.ts'),
      'utf8',
    );
    const decorators = src.match(/@RequireCapabilities\('([^']+)'\)/g) ?? [];
    expect(decorators.length).toBe(12);
    for (const d of decorators) expect(d).toBe("@RequireCapabilities('ads.manage')");
    const routes = src.match(/@(Get|Post)\('([^']+)'\)/g) ?? [];
    expect(routes.length).toBe(12);
  });

  it('approver/editor profiles are denied, owner/admin allowed', () => {
    for (const profile of ['APPROVER', 'WRITER', 'MEMBER', 'CLIENT', 'VIEWER']) {
      expect(hasCapability(SYSTEM_PROFILES[profile] ?? [], 'ads.manage'), profile).toBe(false);
    }
    for (const profile of ['PLATFORM_OWNER', 'COMPANY_OWNER', 'ADMIN']) {
      expect(hasCapability(SYSTEM_PROFILES[profile] ?? [], 'ads.manage'), profile).toBe(true);
    }
  });
});
