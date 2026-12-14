/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  review: null as null | Record<string, any>,
  items: [] as Array<Record<string, any>>,
  adjustments: [] as Array<Record<string, any>>,
  created: [] as Array<Record<string, any>>,
  kpis: [] as Array<Record<string, any>>,
  posts: [] as Array<Record<string, any>>,
  metrics: [] as Array<Record<string, any>>,
  clusters: null as null | Record<string, any>,
  optimal: [] as Array<Record<string, any>>,
  failCreate: false,
  audits: [] as Array<Record<string, any>>,
}));

function prisma(): any {
  const contentItem = {
    findMany: async ({ where }: any) => {
      if (where?.strategyVersionId?.in) return db.items.filter((i) => !i.archivedAt);
      return db.posts;
    },
    findFirst: async ({ where }: any) =>
      db.created.find((c) => c.labels?.includes(where.labels?.has)) ?? null,
    updateMany: async ({ where, data }: any) => {
      const row = db.items.find(
        (i) => i.id === where.id && i.status === 'DRAFT' && i.scheduleState === 'UNSCHEDULED',
      );
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    create: async ({ data }: any) => {
      db.created.push(data);
      return data;
    },
  };
  const strategyPlanAdjustment = {
    findFirst: async ({ where }: any) =>
      db.adjustments.find(
        (a) => a.reviewId === where.reviewId && a.weekStart === where.weekStart,
      ) ?? null,
    create: async ({ data }: any) => {
      if (db.failCreate) {
        db.adjustments.push({
          ...data,
          changesJson: JSON.stringify({
            week_start: data.weekStart,
            changes: [],
            skipped: [],
            applied_at: '2026-12-14T08:00:00.000Z',
          }),
        });
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      db.adjustments.push({ ...data });
      return data;
    },
    update: async ({ where, data }: any) => {
      Object.assign(
        db.adjustments.find((a) => a.id === where.id)!,
        data,
      );
    },
  };
  return {
    strategyMonthlyReview: { findFirst: async () => db.review },
    strategyVersion: {
      findMany: async () => [{ id: 'v1' }],
      findFirst: async () => ({ id: 'v1', status: 'APPROVED', approvedAt: null }),
    },
    strategyKpi: { findMany: async () => db.kpis, findFirst: async () => db.kpis[0] ?? null },
    postMetricSnapshot: { findMany: async () => db.metrics },
    brandWorkspace: { findFirst: async () => ({ id: 'b1' }) },
    socialPage: { findMany: async () => [{ network: 'INSTAGRAM' }] },
    contentItem,
    strategyPlanAdjustment,
    $transaction: async (fn: (tx: any) => Promise<unknown>) =>
      fn({ contentItem, strategyPlanAdjustment }),
  };
}

vi.mock('@oma/db', () => ({
  getPrisma: () => prisma(),
  tenantWhere: (tenantId: string, where: Record<string, any>) => ({ tenantId, ...where }),
  loadBrandOptimalTimeRows: async () => db.optimal,
  loadBrandListeningClusters: async () => db.clusters,
  loadBrandCategoryTrends: async () => [],
}));
vi.mock('../../apps/api/src/brand/brand.service', () => ({
  brandTimezone: async () => 'Asia/Jerusalem',
}));
vi.mock('../../apps/api/src/billing/billing.service', () => ({
  billingService: { assertWriteAccess: async () => undefined },
}));
vi.mock('../../apps/api/src/content/content-lock', () => ({
  loadApprovalConfig: async () => ({ requiredApprovers: 1 }),
}));
vi.mock('../../apps/api/src/strategy/strategy-plan.service', () => ({
  readStrategyPlan: async () => ({
    organic: {
      cadence: [{ channel: 'instagram', posts_per_week: 3, formats: ['reel', 'post'] }],
      pillars: [
        { key: 'edu', name_en: 'Education', name_ar: 'تعليم', share_target_pct: 60 },
        { key: 'promo', name_en: 'Promotions', name_ar: 'عروض', share_target_pct: 40 },
      ],
    },
  }),
}));

const audit = { write: async (row: any) => void db.audits.push(row) } as any;
const { StrategyReviewApplyService } =
  await import('../../apps/api/src/strategy/strategy-review-apply.service');
const { StrategyKpiScorecardService } =
  await import('../../apps/api/src/strategy/strategy-kpi-scorecard.service');
const { ContentGapsService } = await import('../../apps/api/src/strategy/content-gaps.service');

// Monday 2026-12-14 10:00 Asia/Jerusalem → next week starts Monday 2026-12-21.
const now = new Date('2026-12-14T08:00:00Z');
const draft = (id: string, over: Record<string, any> = {}) => ({
  id,
  channel: 'instagram',
  contentType: 'STATIC',
  pillarKey: 'promo',
  plannedAt: new Date('2026-12-21T15:00:00Z'),
  status: 'DRAFT',
  approvalState: 'NOT_REQUESTED',
  scheduleState: 'UNSCHEDULED',
  scheduledAt: null,
  publishedAt: null,
  archivedAt: null,
  labels: ['strategy-plan', 'pillar:promo'],
  ...over,
});

beforeEach(() => {
  db.review = {
    id: 'r1',
    month: '2026-11',
    sourceVersionId: 'v1',
    findingsJson: JSON.stringify({
      findings: [
        { code: 'PERFORMANCE_TOP_FORMAT', severity: 'info', subject: 'REEL', facts: {} },
        { code: 'PERFORMANCE_WEAK_FORMAT', severity: 'warn', subject: 'STATIC', facts: {} },
        { code: 'PILLAR_DRIFT', severity: 'info', subject: 'edu', facts: { drift_pct: -30 } },
        { code: 'CADENCE_SHORTFALL', severity: 'warn', subject: 'instagram', facts: {} },
        { code: 'KPI_BEHIND', severity: 'warn', subject: 'Reach', facts: {} },
      ],
    }),
  };
  db.items = [
    draft('a'),
    draft('b', { plannedAt: new Date('2026-12-23T15:00:00Z'), contentType: 'POST' }),
  ];
  db.adjustments = [];
  db.created = [];
  db.audits = [];
  db.failCreate = false;
  db.optimal = [
    {
      network: 'instagram',
      dayOfWeek: 2,
      minuteOfDay: 20 * 60,
      rank: 1,
      score: 1,
      confidence: 0.8,
      source: 'model',
    },
  ];
});

describe('apply monthly review to next week', () => {
  it('previews, applies once, and returns the stored result on a second click', async () => {
    const svc = new StrategyReviewApplyService(audit);
    const preview = await svc.preview('t1', 'b1', 's1', 'r1', now);
    expect(preview.data).toMatchObject({ week_start: '2026-12-21', applied: false });
    const kinds = preview.data.changes.map((c: any) => c.kind).sort();
    expect(kinds).toEqual(['add_slot', 'format_swap', 'pillar_shift']);
    expect(preview.data.skipped).toEqual([
      { kind: 'skipped', finding: 'KPI_BEHIND', subject: 'Reach', reason: 'not_plan_actionable' },
    ]);
    expect(db.items[0]!.contentType).toBe('STATIC'); // preview writes nothing

    const first = await svc.apply('t1', 'u1', 'b1', 's1', 'r1', { now });
    expect(first.data.applied).toBe(true);
    expect(first.data.already_applied).toBe(false);
    expect(db.items[0]!.contentType).toBe('REEL');
    expect(db.items[1]).toMatchObject({ pillarKey: 'edu' });
    expect(db.items[1]!.labels).toContain('pillar:edu');
    expect(db.created).toHaveLength(1);
    // Added slot lands on the brand's measured best time (Tuesday 20:00 local = 18:00Z).
    expect(db.created[0]!.plannedAt.toISOString()).toBe('2026-12-22T18:00:00.000Z');
    expect(db.created[0]!.labels).toContain('strategy-review:r1');
    expect(db.adjustments).toHaveLength(1);
    expect(db.audits.map((a) => a.action)).toEqual(['strategy.monthly_review.applied']);

    const second = await svc.apply('t1', 'u1', 'b1', 's1', 'r1', { now });
    expect(second.data.already_applied).toBe(true);
    expect(second.data.changes).toEqual(first.data.changes);
    expect(db.created).toHaveLength(1);
    expect(db.audits).toHaveLength(1);
    const after = await svc.preview('t1', 'b1', 's1', 'r1', now);
    expect(after.data.applied).toBe(true);
  });

  it('a concurrent click that loses the unique race returns the winner', async () => {
    db.failCreate = true;
    const res = await new StrategyReviewApplyService(audit).apply('t1', 'u1', 'b1', 's1', 'r1', {
      now,
    });
    expect(res.data.already_applied).toBe(true);
    expect(db.created).toHaveLength(0);
  });

  it('404s for an unknown review', async () => {
    db.review = null;
    await expect(
      new StrategyReviewApplyService(audit).preview('t1', 'b1', 's1', 'x', now),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('KPI scorecard dynamic targets', () => {
  it('replaces the typed target with the history baseline + uplift (AUTO)', async () => {
    db.kpis = [
      {
        id: 'k1',
        name: 'Posts',
        metric: 'posts_published',
        targetNumber: 50,
        period: 'WEEK',
        scope: 'BRAND',
        targetMode: 'AUTO',
        pillarKey: null,
        channel: null,
      },
    ];
    const at = (iso: string) => ({ id: iso, plannedAt: null, publishedAt: new Date(iso) });
    // 4, 2, 4 posts in the three previous weeks; 1 this week.
    db.posts = [
      ...['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((d) => at(d + 'T10:00:00Z')),
      ...['2026-11-25', '2026-11-26'].map((d) => at(d + 'T10:00:00Z')),
      ...['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'].map((d) => at(d + 'T10:00:00Z')),
      at('2026-12-12T10:00:00Z'),
    ];
    const svc = new StrategyKpiScorecardService(audit);
    const res = await svc.scorecard('t1', 'b1', 's1', 'v1', new Date('2026-12-14T08:00:00Z'));
    const row: any = res.data.kpis[0];
    expect(row).toMatchObject({
      target_source: 'dynamic',
      baseline: 4,
      target_number: 5,
      static_target: 50,
      actual: 1,
      status: 'behind',
    });
    db.kpis[0]!.targetMode = 'FIXED';
    const fixed: any = (
      await svc.scorecard('t1', 'b1', 's1', 'v1', new Date('2026-12-14T08:00:00Z'))
    ).data.kpis[0];
    expect(fixed).toMatchObject({ target_source: 'fixed', target_number: 50 });
  });

  it('new brand: falls back to a plan default from cadence', async () => {
    db.kpis = [
      {
        id: 'k1',
        name: 'Posts',
        metric: 'posts_published',
        targetNumber: null,
        period: 'MONTH',
        scope: 'BRAND',
        targetMode: 'AUTO',
        pillarKey: null,
        channel: null,
      },
    ];
    db.posts = [];
    const row: any = (
      await new StrategyKpiScorecardService(audit).scorecard('t1', 'b1', 's1', 'v1', now)
    ).data.kpis[0];
    expect(row).toMatchObject({ target_source: 'default', target_number: 13 });
  });

  it('validates the target mode', async () => {
    db.kpis = [{ id: 'k1', targetMode: 'AUTO' }];
    await expect(
      new StrategyKpiScorecardService(audit).setTargetMode('t1', 'u1', 'b1', 's1', 'v1', 'k1', {
        mode: 'NOPE',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('content gaps: make content for this', () => {
  it('creates one draft per gap at the best free time and reuses it on a second click', async () => {
    db.clusters = {
      clusters: [
        {
          key: 'q1',
          kind: 'QUESTION',
          label: 'delivery to riyadh',
          terms: ['delivery', 'riyadh'],
          mentions: 9,
          trend: 'up',
          trendPct: 50,
          examples: [],
        },
      ],
    };
    db.posts = [];
    const svc = new ContentGapsService(audit);
    const list = await svc.list('t1', 'b1');
    expect(list.data.gaps.map((g: any) => g.key)).toEqual(['cluster:q1']);
    const made = await svc.makeContent('t1', 'u1', 'b1', { key: 'cluster:q1' });
    expect(made.data.already_created).toBe(false);
    expect(db.created[0]).toMatchObject({
      status: 'DRAFT',
      contentType: 'CAROUSEL',
      channel: 'instagram',
      targetKeyword: 'delivery to riyadh',
    });
    expect(db.created[0]!.labels).toContain('content-gap:cluster:q1');
    // Tuesday 20:00 local (measured best time) = 18:00Z
    expect(made.data.planned_at).toBe('2026-12-15T18:00:00.000Z');
    const again = await svc.makeContent('t1', 'u1', 'b1', { key: 'cluster:q1' });
    expect(again.data).toMatchObject({ already_created: true, content_id: made.data.content_id });
    expect(db.created).toHaveLength(1);
    await expect(svc.makeContent('t1', 'u1', 'b1', { key: 'nope' })).rejects.toMatchObject({
      status: 404,
    });
  });
});
