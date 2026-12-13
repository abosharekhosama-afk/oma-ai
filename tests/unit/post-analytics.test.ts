/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  items: [] as Array<Record<string, any>>,
  history: [] as Array<Record<string, any>>,
  snapshots: [] as Array<Record<string, any>>,
  baseline: [] as Array<Record<string, any>>,
  baselineWhere: [] as Array<Record<string, any>>,
  itemWhere: [] as Array<Record<string, any>>,
  updateMany: [] as Array<Record<string, any>>,
  updateManyCount: 1,
}));

vi.mock('@oma/db', () => ({
  tenantWhere: (tenantId: string, where: Record<string, unknown> = {}) => ({ ...where, tenantId }),
  getPrisma: () => ({
    contentItem: {
      findFirst: async ({ where }: { where: Record<string, any> }) => {
        db.itemWhere.push(where);
        return db.items.find((i) => i.id === where.id && i.tenantId === where.tenantId) ?? null;
      },
    },
    postMetricHistory: { findMany: async () => db.history },
    postMetricSnapshot: {
      findMany: async ({ where }: { where: Record<string, any> }) => {
        if (where.publishTargetId?.in && !where.brandId) return db.snapshots;
        db.baselineWhere.push(where);
        return db.baseline;
      },
    },
    contentPublishTarget: {
      updateMany: async (args: Record<string, any>) => {
        db.updateMany.push(args);
        return { count: db.updateManyCount };
      },
    },
  }),
}));

const pa = await import('../../apps/api/src/content/post-analytics');

const NOW = new Date('2026-12-14T12:00:00Z');
const H = 3_600_000;
const D = 24 * H;

function target(over: Record<string, any> = {}) {
  return {
    id: 'tg1',
    tenantId: 't1',
    contentItemId: 'c1',
    socialPageId: 'pg1',
    publishState: 'PUBLISHED',
    externalPostId: 'ext1',
    externalPostUrl: 'https://example.test/p/1',
    publishedAt: new Date(NOW.getTime() - 2 * D),
    insightsJson: JSON.stringify({
      impressions: 1000,
      reach: 800,
      views: 1000,
      likes: 60,
      comments: 10,
      shares: 20,
      saves: 10,
      clicks: 5,
      fetchedAt: NOW.toISOString(),
    }),
    lastInsightsAt: new Date(NOW.getTime() - 3 * H),
    nextInsightsAt: new Date(NOW.getTime() + 21 * H),
    insightsStatus: 'ok',
    lastInsightsError: null,
    insightsFailureCount: 0,
    createdAt: new Date(NOW.getTime() - 2 * D),
    socialPage: { id: 'pg1', network: 'INSTAGRAM', name: 'Brand IG', status: 'CONNECTED' },
    ...over,
  };
}

function item(over: Record<string, any> = {}) {
  return {
    id: 'c1',
    tenantId: 't1',
    brandId: 'b1',
    contentType: 'REEL',
    clientVisible: true,
    publishedAt: new Date(NOW.getTime() - 2 * D),
    publishTargets: [target()],
    ...over,
  };
}

beforeEach(() => {
  db.items = [item()];
  db.history = [];
  db.snapshots = [];
  db.baseline = [];
  db.baselineWhere = [];
  db.itemWhere = [];
  db.updateMany = [];
  db.updateManyCount = 1;
  pa.resetRefreshUserLimit();
});

describe('post analytics: pure helpers', () => {
  it('reads saves/clicks from the stored insights and computes the engagement rate', () => {
    const r = pa.metricsFromInsightsJson(
      JSON.stringify({
        impressions: 1000,
        reach: 800,
        likes: 60,
        comments: 10,
        shares: 20,
        saves: 10,
        clicks: 5,
      }),
    )!;
    expect(r.metrics.saves).toBe(10);
    expect(r.metrics.clicks).toBe(5);
    // (60 + 10 + 20 + 10) / max(800, 1000)
    expect(r.metrics.engagement_rate).toBeCloseTo(0.1, 5);
    expect(pa.metricsFromInsightsJson(null)).toBeNull();
    expect(pa.metricsFromInsightsJson('{"fetchedAt":"x"}')).toBeNull();
    expect(pa.metricsFromInsightsJson('not json')).toBeNull();
  });

  it('engagement rate is null without reach/impressions (e.g. LinkedIn member posts)', () => {
    const r = pa.metricsFromInsightsJson(JSON.stringify({ likes: 4, comments: 1 }))!;
    expect(r.metrics.engagement_rate).toBeNull();
  });

  it('builds the series oldest-first and drops a latest point that duplicates a window', () => {
    const base = {
      reach: null,
      likes: null,
      comments: null,
      shares: null,
      views: null,
      engagementRate: null,
    };
    const h24 = {
      window: 'H24' as const,
      capturedAt: new Date(NOW.getTime() - 40 * H),
      impressions: 10,
      ...base,
    };
    const d7 = {
      window: 'D7' as const,
      capturedAt: new Date(NOW.getTime() - 10 * H),
      impressions: 30,
      ...base,
    };
    const latest = {
      at: NOW,
      metrics: { ...pa.metricsFromInsightsJson('{"impressions":50}')!.metrics },
    };
    const s = pa.buildSeries([d7, h24], latest);
    expect(s.map((p) => p.label)).toEqual(['H24', 'D7', 'latest']);
    expect(s.map((p) => p.metrics.impressions)).toEqual([10, 30, 50]);
    const dup = pa.buildSeries([{ ...d7, capturedAt: NOW }], latest);
    expect(dup.map((p) => p.label)).toEqual(['D7']);
  });

  it('compares with the same platform + format average and gives a verdict per metric', () => {
    const rows = [100, 100, 100, 100].map((impressions) => ({
      impressions,
      reach: 80,
      likes: 10,
      comments: 2,
      shares: 1,
      views: 100,
      engagementRate: 0.05,
      contentType: 'REEL',
    }));
    const own = pa.metricsFromInsightsJson(
      JSON.stringify({ impressions: 200, reach: 80, likes: 5, comments: 2, shares: 1, views: 105 }),
    )!.metrics;
    const c = pa.buildComparison(own, 'reel', rows);
    expect(c.scope).toBe('platform_format');
    expect(c.sample_size).toBe(4);
    expect(c.metrics.impressions).toMatchObject({ verdict: 'above', delta_pct: 100, average: 100 });
    expect(c.metrics.likes).toMatchObject({ verdict: 'below', delta_pct: -50 });
    expect(c.metrics.views?.verdict).toBe('on_par');
  });

  it('falls back to the platform average when the format has too few posts, and refuses tiny samples', () => {
    const rows = [
      {
        impressions: 100,
        reach: 1,
        likes: 1,
        comments: 1,
        shares: 1,
        views: 1,
        engagementRate: 0.1,
        contentType: 'IMAGE',
      },
      {
        impressions: 100,
        reach: 1,
        likes: 1,
        comments: 1,
        shares: 1,
        views: 1,
        engagementRate: 0.1,
        contentType: 'IMAGE',
      },
      {
        impressions: 100,
        reach: 1,
        likes: 1,
        comments: 1,
        shares: 1,
        views: 1,
        engagementRate: 0.1,
        contentType: 'REEL',
      },
    ];
    const own = pa.metricsFromInsightsJson('{"impressions":300}')!.metrics;
    const c = pa.buildComparison(own, 'REEL', rows);
    expect(c.scope).toBe('platform');
    expect(c.metrics.impressions?.verdict).toBe('above');
    const few = pa.buildComparison(own, 'REEL', rows.slice(0, 2));
    expect(few.metrics.impressions?.verdict).toBe('insufficient');
    const none = pa.buildComparison(own, 'REEL', []);
    expect(none.scope).toBe('none');
    expect(none.metrics.impressions?.verdict).toBe('insufficient');
  });

  it('maps every empty state: unpublished, unsupported, no data yet, reconnect, failed, not connected', () => {
    const base = {
      publishState: 'PUBLISHED',
      publishedAt: NOW,
      externalPostId: 'x',
      insightsStatus: 'scheduled' as string | null,
      socialPage: { network: 'INSTAGRAM', status: 'CONNECTED' },
      hasMetrics: false,
    };
    expect(pa.targetAnalyticsStatus({ ...base, publishState: 'QUEUED' }, 'instagram')).toBe(
      'not_published',
    );
    expect(pa.targetAnalyticsStatus(base, 'whatsapp')).toBe('unsupported');
    expect(pa.targetAnalyticsStatus(base, 'instagram')).toBe('no_data_yet');
    expect(pa.targetAnalyticsStatus({ ...base, insightsStatus: 'reauth' }, 'instagram')).toBe(
      'needs_reconnect',
    );
    expect(pa.targetAnalyticsStatus({ ...base, insightsStatus: 'permission' }, 'instagram')).toBe(
      'needs_reconnect',
    );
    expect(pa.targetAnalyticsStatus({ ...base, insightsStatus: 'failed' }, 'instagram')).toBe(
      'fetch_failed',
    );
    expect(pa.targetAnalyticsStatus({ ...base, externalPostId: null }, 'instagram')).toBe(
      'no_external_id',
    );
    expect(
      pa.targetAnalyticsStatus(
        { ...base, socialPage: { network: 'INSTAGRAM', status: 'NEEDS_REAUTH' } },
        'instagram',
      ),
    ).toBe('not_connected');
    // stale numbers stay visible even when the account later needs a reconnect
    expect(
      pa.targetAnalyticsStatus(
        { ...base, hasMetrics: true, insightsStatus: 'reauth' },
        'instagram',
      ),
    ).toBe('ready');
  });

  it('refresh state: allowed, recently fetched, queued, rate limited, reconnect, not trackable', () => {
    const t = (over: Record<string, any> = {}) => ({
      publishState: 'PUBLISHED',
      externalPostId: 'x',
      insightsStatus: 'ok' as string | null,
      lastInsightsAt: new Date(NOW.getTime() - 10 * 60_000),
      nextInsightsAt: new Date(NOW.getTime() + H),
      socialPage: { network: 'INSTAGRAM', status: 'CONNECTED' },
      ...over,
    });
    expect(pa.refreshState(t(), NOW)).toEqual({ allowed: true, reason: null, retry_at: null });
    const recent = pa.refreshState(t({ lastInsightsAt: new Date(NOW.getTime() - 60_000) }), NOW);
    expect(recent).toMatchObject({ allowed: false, reason: 'recent' });
    expect(new Date(recent.retry_at!).getTime()).toBe(
      NOW.getTime() - 60_000 + pa.REFRESH_MIN_INTERVAL_MS,
    );
    expect(pa.refreshState(t({ insightsStatus: 'refresh_requested' }), NOW).reason).toBe('queued');
    expect(pa.refreshState(t({ insightsStatus: 'rate_limited' }), NOW).reason).toBe('rate_limited');
    expect(pa.refreshState(t({ insightsStatus: 'reauth' }), NOW).reason).toBe('needs_reconnect');
    expect(
      pa.refreshState(t({ socialPage: { network: 'INSTAGRAM', status: 'NEEDS_REAUTH' } }), NOW)
        .reason,
    ).toBe('needs_reconnect');
    expect(pa.refreshState(t({ publishState: 'QUEUED' }), NOW).reason).toBe('not_trackable');
    expect(
      pa.refreshState(t({ socialPage: { network: 'WHATSAPP', status: 'CONNECTED' } }), NOW).reason,
    ).toBe('not_trackable');
    expect(pa.refreshState(t({ externalPostId: null }), NOW).reason).toBe('not_trackable');
    // a finished (30 day) post can still be refreshed on demand
    expect(
      pa.refreshState(t({ insightsStatus: 'complete', nextInsightsAt: null }), NOW).allowed,
    ).toBe(true);
  });

  it('per-user limiter caps refresh requests per minute', () => {
    for (let i = 0; i < pa.REFRESH_USER_LIMIT.max; i++)
      expect(pa.checkRefreshUserLimit('u1', 1000)).toBe(true);
    expect(pa.checkRefreshUserLimit('u1', 1000)).toBe(false);
    expect(pa.checkRefreshUserLimit('u2', 1000)).toBe(true);
    expect(pa.checkRefreshUserLimit('u1', 1000 + pa.REFRESH_USER_LIMIT.windowMs + 1)).toBe(true);
  });
});

describe('loadPostAnalytics', () => {
  it('is tenant scoped: another tenant gets a 404', async () => {
    await expect(pa.loadPostAnalytics('other-tenant', 'c1', { now: NOW })).rejects.toMatchObject({
      status: 404,
    });
    expect(db.itemWhere.at(-1)).toMatchObject({ id: 'c1', tenantId: 'other-tenant' });
  });

  it('hides hide-from-clients posts from client audiences only', async () => {
    db.items = [item({ clientVisible: false })];
    await expect(
      pa.loadPostAnalytics('t1', 'c1', { now: NOW, isClientAudience: async () => true }),
    ).rejects.toMatchObject({ status: 404 });
    const ok = await pa.loadPostAnalytics('t1', 'c1', {
      now: NOW,
      isClientAudience: async () => false,
    });
    expect(ok.content_id).toBe('c1');
  });

  it('returns metrics, windows, series, tracking, refresh state and the brand comparison per target', async () => {
    db.history = [
      {
        publishTargetId: 'tg1',
        window: 'H24',
        capturedAt: new Date(NOW.getTime() - 40 * H),
        impressions: 400,
        reach: 300,
        likes: 20,
        comments: 2,
        shares: 1,
        views: 400,
        engagementRate: 0.07,
      },
    ];
    db.baseline = [500, 600, 700].map((impressions) => ({
      impressions,
      reach: 400,
      likes: 30,
      comments: 3,
      shares: 2,
      views: impressions,
      engagementRate: 0.08,
      contentType: 'REEL',
    }));
    const out = await pa.loadPostAnalytics('t1', 'c1', { now: NOW });
    expect(out.published).toBe(true);
    expect(out.targets).toHaveLength(1);
    const t = out.targets[0]!;
    expect(t.network).toBe('instagram');
    expect(t.status).toBe('ready');
    expect(t.metrics).toMatchObject({
      impressions: 1000,
      reach: 800,
      likes: 60,
      saves: 10,
      clicks: 5,
    });
    expect(t.windows.H24?.metrics.impressions).toBe(400);
    expect(t.windows.D7).toBeNull();
    expect(t.series.map((p) => p.label)).toEqual(['H24', 'latest']);
    expect(t.tracking).toMatchObject({
      insights_status: 'ok',
      complete: false,
      refresh_queued: false,
    });
    expect(t.tracking.last_fetched_at).toBe(new Date(NOW.getTime() - 3 * H).toISOString());
    expect(t.tracking.next_fetch_at).toBe(new Date(NOW.getTime() + 21 * H).toISOString());
    expect(t.refresh.allowed).toBe(true);
    expect(t.comparison.scope).toBe('platform_format');
    expect(t.comparison.metrics.impressions).toMatchObject({ verdict: 'above', average: 600 });
    // the baseline query is brand + network scoped, excludes this post's own rows, and non-excluded rows
    const q = db.baselineWhere.at(-1)!;
    expect(q).toMatchObject({
      tenantId: 't1',
      brandId: 'b1',
      excluded: false,
      socialPage: { network: 'INSTAGRAM' },
    });
    expect(q.NOT).toEqual({ publishTargetId: { in: ['tg1'] } });
    expect(out.totals?.impressions).toBe(1000);
  });

  it('empty states: unpublished post and post with no data yet', async () => {
    db.items = [
      item({
        publishTargets: [
          target({ publishState: 'QUEUED', insightsJson: null, lastInsightsAt: null }),
        ],
      }),
    ];
    let out = await pa.loadPostAnalytics('t1', 'c1', { now: NOW });
    expect(out.published).toBe(false);
    expect(out.targets[0]!.status).toBe('not_published');
    expect(out.totals).toBeNull();

    db.items = [
      item({
        publishTargets: [
          target({
            insightsJson: null,
            lastInsightsAt: null,
            insightsStatus: 'scheduled',
            nextInsightsAt: new Date(NOW.getTime() + H),
          }),
        ],
      }),
    ];
    out = await pa.loadPostAnalytics('t1', 'c1', { now: NOW });
    const t = out.targets[0]!;
    expect(t.status).toBe('no_data_yet');
    expect(t.metrics).toBeNull();
    expect(t.tracking.next_fetch_at).toBe(new Date(NOW.getTime() + H).toISOString());
    expect(t.comparison.metrics.impressions?.verdict).toBe('insufficient');

    db.items = [item({ publishTargets: [] })];
    out = await pa.loadPostAnalytics('t1', 'c1', { now: NOW });
    expect(out.has_targets).toBe(false);
  });

  it('unsupported platform and needs-reconnect are reported, with stale numbers kept', async () => {
    db.items = [
      item({
        publishTargets: [
          target({
            id: 'wa',
            socialPage: { id: 'pw', network: 'WHATSAPP', name: 'WA', status: 'CONNECTED' },
            insightsJson: null,
            insightsStatus: 'unsupported',
          }),
          target({
            id: 'ig',
            insightsStatus: 'reauth',
            socialPage: { id: 'pg1', network: 'INSTAGRAM', name: 'IG', status: 'NEEDS_REAUTH' },
          }),
        ],
      }),
    ];
    const out = await pa.loadPostAnalytics('t1', 'c1', { now: NOW });
    const wa = out.targets.find((x) => x.target_id === 'wa')!;
    const ig = out.targets.find((x) => x.target_id === 'ig')!;
    expect(wa.status).toBe('unsupported');
    expect(wa.refresh.reason).toBe('not_trackable');
    expect(ig.status).toBe('ready');
    expect(ig.tracking.insights_reconnect).toBe(true);
    expect(ig.refresh).toMatchObject({ allowed: false, reason: 'needs_reconnect' });
  });
});

describe('queuePostInsightsRefresh', () => {
  it('queues an eligible target through the worker queue (status + nextInsightsAt = now)', async () => {
    const res = await pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW });
    expect(res.queued).toEqual(['tg1']);
    const call = db.updateMany[0]!;
    expect(call.where).toMatchObject({ id: 'tg1', tenantId: 't1' });
    expect(call.where.NOT).toEqual({ insightsStatus: 'refresh_requested' });
    expect(call.data).toEqual({ insightsStatus: 'refresh_requested', nextInsightsAt: NOW });
  });

  it('refuses a recently fetched target with 429 and does not write', async () => {
    db.items = [
      item({ publishTargets: [target({ lastInsightsAt: new Date(NOW.getTime() - 60_000) })] }),
    ];
    await expect(pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW })).rejects.toMatchObject(
      { status: 429 },
    );
    expect(db.updateMany).toHaveLength(0);
  });

  it('refuses reconnect-needed targets with 409', async () => {
    db.items = [item({ publishTargets: [target({ insightsStatus: 'reauth' })] })];
    await expect(pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW })).rejects.toMatchObject(
      { status: 409 },
    );
  });

  it('an already queued refresh is a no-op, not an error', async () => {
    db.items = [item({ publishTargets: [target({ insightsStatus: 'refresh_requested' })] })];
    const res = await pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW });
    expect(res.queued).toEqual([]);
    expect(res.skipped[0]).toMatchObject({ reason: 'queued' });
    expect(db.updateMany).toHaveLength(0);
  });

  it('a double click loses the compare-and-set and queues nothing twice', async () => {
    db.updateManyCount = 0;
    const res = await pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW });
    expect(res.queued).toEqual([]);
  });

  it('is tenant scoped and validates the target id', async () => {
    await expect(
      pa.queuePostInsightsRefresh('other', 'u1', 'c1', { now: NOW }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      pa.queuePostInsightsRefresh('t1', 'u1', 'c1', { now: NOW, targetId: 'nope' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('rate limits a user hammering refresh across posts', async () => {
    for (let i = 0; i < pa.REFRESH_USER_LIMIT.max; i++) {
      await pa.queuePostInsightsRefresh('t1', 'spam', 'c1', { now: NOW });
    }
    await expect(
      pa.queuePostInsightsRefresh('t1', 'spam', 'c1', { now: NOW }),
    ).rejects.toMatchObject({
      status: 429,
    });
  });
});
