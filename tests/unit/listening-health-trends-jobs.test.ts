/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({
  health: [] as any[],
  liveRules: [] as any[],
  liveAccounts: [] as any[],
  managers: [] as any[],
  grants: [] as any[],
  users: [] as any[],
  notifications: [] as any[],
  healthUpdates: [] as any[],
  products: [] as any[],
  topics: [] as any[],
  workspaces: [] as any[],
  trendRows: [] as any[],
  successes: [] as any[],
  failures: [] as any[],
}));

vi.mock('@oma/db', () => ({
  rowToSourceState: (r: any) => ({
    firstAttemptAt: r.firstAttemptAt,
    lastAttemptAt: r.lastAttemptAt,
    lastSuccessAt: r.lastSuccessAt,
    lastErrorAt: r.lastErrorAt,
    lastError: r.lastError,
    consecutiveErrors: r.consecutiveErrors,
    errorStreakSince: r.errorStreakSince,
    daily: JSON.parse(r.dailyJson || '{}'),
  }),
  saveTrendSuccess: async (i: any) => {
    st.successes.push(i);
  },
  saveTrendFailure: async (i: any) => {
    st.failures.push(i);
  },
  trendTermsForBrand: async () => ({ geo: 'SA', terms: [] }),
  getPrisma: () => ({
    listeningSourceHealth: {
      findMany: async () => st.health,
      update: async (a: any) => {
        st.healthUpdates.push(a);
        const row = st.health.find((h) => h.id === a.where.id);
        if (row) Object.assign(row, a.data);
      },
    },
    listeningRule: {
      findMany: async (a: any) => (a?.where?.kind === 'TOPIC' ? st.topics : st.liveRules),
    },
    competitorAccount: { findMany: async () => st.liveAccounts },
    brandMember: { findMany: async () => st.managers },
    capabilityGrant: { findMany: async () => st.grants },
    user: { findMany: async () => st.users },
    notification: {
      createMany: async (a: any) => {
        let n = 0;
        for (const d of a.data) {
          if (st.notifications.some((x) => x.dedupeKey === d.dedupeKey)) continue;
          st.notifications.push(d);
          n += 1;
        }
        return { count: n };
      },
    },
    brandProduct: { findMany: async () => st.products },
    brandWorkspace: { findMany: async () => st.workspaces },
    listeningTrend: { findMany: async () => st.trendRows },
  }),
}));

const { runListeningSourceHealthTick, SOURCE_HEALTH_NOTIFICATION_TYPE } =
  await import('../../apps/worker/src/listening/source-health-job');
const { runListeningTrendsTick, trendsDue, trendsJobEnabled, clearTrendsCache } =
  await import('../../apps/worker/src/listening/trends-job');
const { TrendsRateLimitedError } = await import('../../apps/worker/src/listening/google-trends');

const DAY = 86_400_000;
const NOW = new Date('2026-12-13T10:00:00Z');

function healthRow(over: Record<string, unknown> = {}) {
  const daily: Record<string, unknown> = {};
  for (let d = 0; d < 9; d++) {
    daily[new Date(NOW.getTime() - d * DAY).toISOString().slice(0, 10)] = { a: 4, f: 0, e: 0 };
  }
  return {
    id: 'h1',
    tenantId: 't1',
    brandId: 'b1',
    kind: 'RULE',
    refId: 'rule1',
    source: 'reddit',
    label: 'Acme',
    status: 'OK',
    firstAttemptAt: new Date(NOW.getTime() - 9 * DAY),
    lastAttemptAt: new Date(NOW.getTime() - 3_600_000),
    lastSuccessAt: new Date(NOW.getTime() - 3_600_000),
    lastErrorAt: null,
    lastError: null,
    consecutiveErrors: 0,
    errorStreakSince: null,
    lastNotifiedAt: null,
    dailyJson: JSON.stringify(daily),
    ...over,
  };
}

beforeEach(() => {
  for (const k of Object.keys(st) as Array<keyof typeof st>) (st[k] as any[]).length = 0;
  st.liveRules.push({ id: 'rule1' });
  st.managers.push({ userId: 'u-manager' });
  st.grants.push({ membership: { userId: 'u-admin' } });
  st.users.push(
    { id: 'u-manager', preferencesJson: null },
    { id: 'u-admin', preferencesJson: null },
  );
  clearTrendsCache();
});

describe('runListeningSourceHealthTick', () => {
  it('flags a source with no results for 7 days and notifies brand admins', async () => {
    st.health.push(healthRow());
    const r = await runListeningSourceHealthTick(NOW);
    expect(r).toMatchObject({ checked: 1, flagged: 1, notifiedSources: 1, notifications: 2 });
    expect(st.notifications.map((n) => n.recipientUserId).sort()).toEqual(['u-admin', 'u-manager']);
    expect(st.notifications[0]).toMatchObject({
      type: SOURCE_HEALTH_NOTIFICATION_TYPE,
      deepLinkPath: '/app/listening',
    });
    expect(st.health[0].status).toBe('NO_RESULTS');
    expect(st.health[0].lastNotifiedAt).toEqual(NOW);
  });
  it('notifies at most once per week per source', async () => {
    st.health.push(healthRow());
    await runListeningSourceHealthTick(NOW);
    const again = await runListeningSourceHealthTick(new Date(NOW.getTime() + 3_600_000));
    expect(again.notifications).toBe(0);
    expect(st.notifications).toHaveLength(2);
    const week = new Date(NOW.getTime() + 8 * DAY);
    const daily: Record<string, unknown> = {};
    for (let d = 0; d < 9; d++) {
      daily[new Date(week.getTime() - d * DAY).toISOString().slice(0, 10)] = { a: 4, f: 0, e: 0 };
    }
    st.health[0].dailyJson = JSON.stringify(daily);
    st.health[0].lastAttemptAt = week;
    const later = await runListeningSourceHealthTick(week);
    expect(later.notifications).toBe(2);
    expect(st.notifications).toHaveLength(4);
  });
  it('never notifies for a missing credential', async () => {
    st.health.push(healthRow({ lastError: 'youtube_key_missing', source: 'youtube' }));
    const r = await runListeningSourceHealthTick(NOW);
    expect(r.flagged).toBe(0);
    expect(st.notifications).toHaveLength(0);
  });
  it('skips rules that are no longer live', async () => {
    st.liveRules.length = 0;
    st.health.push(healthRow());
    const r = await runListeningSourceHealthTick(NOW);
    expect(r.checked).toBe(0);
    expect(st.notifications).toHaveLength(0);
  });
  it('respects notification preferences', async () => {
    st.users[0].preferencesJson = JSON.stringify({
      notifications: { [SOURCE_HEALTH_NOTIFICATION_TYPE]: false },
    });
    st.health.push(healthRow());
    const r = await runListeningSourceHealthTick(NOW);
    expect(r.notifiedSources).toBe(1);
    expect(st.notifications.map((n) => n.recipientUserId)).toEqual(['u-admin']);
  });
  it('competitor sources deep-link to the competitors page', async () => {
    st.liveAccounts.push({ id: 'acc1' });
    st.health.push(
      healthRow({ kind: 'COMPETITOR_ACCOUNT', refId: 'acc1', source: 'competitor_x' }),
    );
    await runListeningSourceHealthTick(NOW);
    expect(st.notifications[0].deepLinkPath).toBe('/app/listening/competitors');
  });
});

describe('trendsDue', () => {
  const terms = [
    { term: 'shoes', kind: 'CATEGORY' as const },
    { term: 'padel', kind: 'KEYWORD' as const },
  ];
  it('fetches never-fetched terms and stale ones, not fresh ones', () => {
    const rows = [
      {
        term: 'shoes',
        status: 'OK',
        fetchedAt: new Date(NOW.getTime() - 8 * DAY),
        attemptedAt: new Date(NOW.getTime() - 8 * DAY),
        nextRetryAt: null,
      },
    ];
    expect(trendsDue({ terms, rows, now: NOW, refreshDays: 7 }).map((t) => t.term)).toEqual([
      'padel',
      'shoes',
    ]);
    const fresh = [
      {
        ...rows[0]!,
        fetchedAt: new Date(NOW.getTime() - 2 * DAY),
        attemptedAt: new Date(NOW.getTime() - 2 * DAY),
      },
    ];
    expect(trendsDue({ terms, rows: fresh, now: NOW, refreshDays: 7 }).map((t) => t.term)).toEqual([
      'padel',
    ]);
  });
  it('failed terms wait for their backoff and never retry within 12h', () => {
    const failed = (nextRetryAt: Date, attemptedAt: Date) => [
      { term: 'shoes', status: 'FAILED', fetchedAt: null, attemptedAt, nextRetryAt },
    ];
    const t = [terms[0]!];
    expect(
      trendsDue({
        terms: t,
        rows: failed(new Date(NOW.getTime() + DAY), new Date(NOW.getTime() - DAY)),
        now: NOW,
        refreshDays: 7,
      }),
    ).toHaveLength(0);
    expect(
      trendsDue({
        terms: t,
        rows: failed(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() - 3_600_000)),
        now: NOW,
        refreshDays: 7,
      }),
    ).toHaveLength(0);
    expect(
      trendsDue({
        terms: t,
        rows: failed(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() - DAY)),
        now: NOW,
        refreshDays: 7,
      }),
    ).toHaveLength(1);
  });
});

describe('runListeningTrendsTick', () => {
  const point = (v: number, i: number) => ({ t: i, value: v });
  const ok = (provider: 'google_explore' | 'serpapi' = 'google_explore') => ({
    provider,
    points: [10, 10, 10, 10, 20, 20, 20, 20].map(point),
    rising: [{ query: 'q', value: 200, breakout: false }],
  });
  function setup(brands = ['b1']) {
    st.products.push(...brands.map((b) => ({ tenantId: 't1', brandId: b })));
    st.workspaces.push(...brands.map((b) => ({ id: b })));
  }
  const termsFor = async () => ({
    geo: 'SA',
    terms: [
      { term: 'shoes', kind: 'CATEGORY' as const },
      { term: 'padel', kind: 'KEYWORD' as const },
    ],
  });

  it('is skipped when disabled', async () => {
    expect(trendsJobEnabled({ GOOGLE_TRENDS_JOB: 'false' } as any)).toBe(false);
    expect(trendsJobEnabled({} as any)).toBe(true);
    const r = await runListeningTrendsTick(NOW, { GOOGLE_TRENDS_JOB: 'false' } as any, {});
    expect(r).toMatchObject({ skipped: true, reason: 'disabled' });
  });
  it('fetches due terms and stores interest + rising queries', async () => {
    setup();
    const fetchTerm = vi.fn(async () => ok());
    const r = await runListeningTrendsTick(NOW, {} as any, {
      client: { fetchTerm } as any,
      termsFor,
    });
    expect(r).toMatchObject({ brands: 1, due: 2, fetched: 2, failed: 0 });
    expect(st.successes).toHaveLength(2);
    expect(st.successes[0]).toMatchObject({ geo: 'SA', provider: 'google_explore' });
    expect(st.successes[0].interest.changePct).toBe(100);
    expect(st.successes[0].rising[0].query).toBe('q');
  });
  it('shares the cache between brands with the same term and country', async () => {
    setup(['b1', 'b2']);
    const fetchTerm = vi.fn(async () => ok());
    const r = await runListeningTrendsTick(NOW, {} as any, {
      client: { fetchTerm } as any,
      termsFor,
    });
    expect(fetchTerm).toHaveBeenCalledTimes(2);
    expect(r.cached).toBe(2);
    expect(r.fetched).toBe(4);
  });
  it('stops the tick on a rate limit and records the failure', async () => {
    setup(['b1', 'b2']);
    const fetchTerm = vi.fn(async () => {
      throw new TrendsRateLimitedError();
    });
    const r = await runListeningTrendsTick(NOW, {} as any, {
      client: { fetchTerm } as any,
      termsFor,
    });
    expect(r.rateLimited).toBe(true);
    expect(fetchTerm).toHaveBeenCalledTimes(1);
    expect(st.failures).toHaveLength(1);
    expect(st.failures[0].error).toBe('google_trends_rate_limited');
  });
  it('a failing term does not stop the others and never throws', async () => {
    setup();
    let n = 0;
    const fetchTerm = vi.fn(async () => {
      if (n++ === 0) throw new Error('google_trends_http_404');
      return ok();
    });
    const r = await runListeningTrendsTick(NOW, {} as any, {
      client: { fetchTerm } as any,
      termsFor,
    });
    expect(r).toMatchObject({ fetched: 1, failed: 1, rateLimited: false });
  });
  it('respects the per-tick term budget', async () => {
    setup(['b1', 'b2', 'b3']);
    const fetchTerm = vi.fn(async () => ok());
    const r = await runListeningTrendsTick(NOW, { TRENDS_MAX_TERMS_PER_TICK: '1' } as any, {
      client: { fetchTerm } as any,
      termsFor: async (_t: string, b: string) => ({
        geo: 'SA',
        terms: [{ term: 'x' + b, kind: 'CATEGORY' as const }],
      }),
    });
    expect(fetchTerm).toHaveBeenCalledTimes(1);
    expect(r.fetched).toBe(1);
  });
  it('does nothing for brands without terms', async () => {
    setup();
    const fetchTerm = vi.fn();
    const r = await runListeningTrendsTick(NOW, {} as any, {
      client: { fetchTerm } as any,
      termsFor: async () => ({ geo: '', terms: [] }),
    });
    expect(fetchTerm).not.toHaveBeenCalled();
    expect(r.fetched).toBe(0);
  });
});
