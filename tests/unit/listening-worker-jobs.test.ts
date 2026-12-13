/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma/AI rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({
  rules: [] as any[],
  brands: [] as any[],
  runs: [] as any[],
  hits: [] as any[],
  clusters: [] as any[],
  computeCalls: [] as any[],
  computeThrows: new Set<string>(),
  updates: [] as any[],
  clusterUpdates: [] as any[],
  cache: new Map<string, { label: string; score: number }>(),
  cached: [] as any[],
  allowance: 100,
  reserved: [] as any[],
}));

vi.mock('@oma/db', () => ({
  listeningTextHash: (t: string) => 'h:' + t.trim().toLowerCase(),
  getCachedListeningSentiments: async (_t: string, hashes: string[]) =>
    new Map(hashes.filter((h) => st.cache.has(h)).map((h) => [h, st.cache.get(h)!])),
  putCachedListeningSentiments: async (_t: string, rows: any[]) => {
    st.cached.push(...rows);
  },
  reserveListeningAiAllowance: async (input: any) => {
    st.reserved.push(input);
    const g = Math.min(input.want, st.allowance);
    st.allowance -= g;
    return g;
  },
  computeListeningTopicsForBrand: async (input: any) => {
    if (st.computeThrows.has(input.brandId)) throw new Error('boom');
    st.computeCalls.push(input);
    return { runId: 'run-' + input.brandId, clusters: 2, mentions: 10 };
  },
  getPrisma: () => ({
    listeningRule: { findMany: async () => st.rules },
    brandWorkspace: { findMany: async () => st.brands },
    listeningTopicRun: { findMany: async () => st.runs },
    listeningHit: {
      findMany: async () => st.hits,
      updateMany: async (a: any) => {
        st.updates.push(a);
        return { count: 1 };
      },
    },
    listeningTopicCluster: {
      findMany: async () => st.clusters,
      update: async (a: any) => {
        st.clusterUpdates.push(a);
      },
    },
  }),
}));

const { topicsDue, runListeningTopicsTick, listeningTopicsJobEnabled } =
  await import('../../apps/worker/src/listening/topics-job');
const { runListeningSentimentAiTick } =
  await import('../../apps/worker/src/listening/sentiment-ai');

const unwrap = (r: any) => {
  if (!r.ok) throw new Error('parse failed: ' + r.issues.join(','));
  return r.value;
};

const NOW = new Date('2026-12-13T10:00:00Z'); // Sunday; week starts Mon 2026-12-07
const CURRENT = new Date('2026-12-07T00:00:00Z');
const LAST = new Date('2026-11-30T00:00:00Z');

beforeEach(() => {
  Object.assign(st, {
    rules: [],
    brands: [],
    runs: [],
    hits: [],
    clusters: [],
    computeCalls: [],
    updates: [],
    clusterUpdates: [],
    cached: [],
    allowance: 100,
    reserved: [],
  });
  st.computeThrows.clear();
  st.cache.clear();
});

describe('topicsDue (catch-up rules)', () => {
  const brands = [{ tenantId: 't1', brandId: 'b1' }];
  const refreshMs = 24 * 3_600_000;

  it('computes both weeks for a brand that never ran, oldest first', () => {
    const due = topicsDue({ brands, runs: [], now: NOW, refreshMs });
    expect(due.map((d) => [d.weekStart.toISOString().slice(0, 10), d.reason])).toEqual([
      ['2026-11-30', 'missing'],
      ['2026-12-07', 'missing'],
    ]);
  });

  it('finalises last week when it was computed before the week ended', () => {
    const due = topicsDue({
      brands,
      runs: [
        { ...brands[0]!, weekStart: LAST, computedAt: new Date('2026-12-03T00:00:00Z') },
        { ...brands[0]!, weekStart: CURRENT, computedAt: new Date('2026-12-13T08:00:00Z') },
      ],
      now: NOW,
      refreshMs,
    });
    expect(due.map((d) => d.reason)).toEqual(['finalize']);
  });

  it('refreshes the current week only after the refresh interval', () => {
    const runs = (computedAt: string) => [
      { ...brands[0]!, weekStart: LAST, computedAt: new Date('2026-12-08T00:00:00Z') },
      { ...brands[0]!, weekStart: CURRENT, computedAt: new Date(computedAt) },
    ];
    expect(topicsDue({ brands, runs: runs('2026-12-13T02:00:00Z'), now: NOW, refreshMs })).toEqual(
      [],
    );
    const stale = topicsDue({ brands, runs: runs('2026-12-12T02:00:00Z'), now: NOW, refreshMs });
    expect(stale.map((d) => d.reason)).toEqual(['refresh']);
  });
});

describe('runListeningTopicsTick', () => {
  it('can be disabled', async () => {
    expect(listeningTopicsJobEnabled({ LISTENING_TOPICS_JOB: 'false' } as never)).toBe(false);
    const r = await runListeningTopicsTick(NOW, { LISTENING_TOPICS_JOB: 'off' } as never);
    expect(r.skipped).toBe(true);
  });

  it('catches up live brands, survives a failing brand, and skips AI labels when AI is off', async () => {
    st.rules = [
      { tenantId: 't1', brandId: 'b1' },
      { tenantId: 't1', brandId: 'b2' },
      { tenantId: 't1', brandId: 'gone' },
    ];
    st.brands = [{ id: 'b1' }, { id: 'b2' }];
    st.computeThrows.add('b2');
    const r = await runListeningTopicsTick(NOW, {} as never, { aiAvailable: () => false });
    expect(r.due).toBe(4); // b1+b2, last+current week; the archived brand is ignored
    expect(r.computed).toBe(2);
    expect(r.failed).toBe(2);
    expect(r.labelled).toBe(0);
    expect(st.computeCalls.every((c) => c.brandId === 'b1')).toBe(true);
    expect(st.reserved).toHaveLength(0);
  });

  it('labels top rule-labelled clusters with AI, within the daily allowance', async () => {
    st.rules = [{ tenantId: 't1', brandId: 'b1' }];
    st.brands = [{ id: 'b1' }];
    st.runs = [
      {
        tenantId: 't1',
        brandId: 'b1',
        weekStart: LAST,
        computedAt: new Date('2026-12-08T00:00:00Z'),
      },
    ];
    st.clusters = [
      {
        id: 'c1',
        clusterKey: 'TOPIC:delivery',
        kind: 'TOPIC',
        termsJson: '["delivery"]',
        examplesJson: '[{"text":"late delivery"}]',
      },
      {
        id: 'c2',
        clusterKey: 'COMPLAINT:broken',
        kind: 'COMPLAINT',
        termsJson: '["broken"]',
        examplesJson: '[]',
      },
    ];
    const runAi = vi.fn(async (input: any) => ({
      ok: true as const,
      runId: 'r1',
      value: unwrap(
        input.parse({
          labels: [
            { key: 'TOPIC:delivery', label: 'Delivery speed' },
            { key: 'COMPLAINT:broken', label: 'Damaged on arrival' },
          ],
        }),
      ),
    }));
    const r = await runListeningTopicsTick(NOW, {} as never, {
      aiAvailable: () => true,
      runAi: runAi as never,
    });
    expect(r.computed).toBe(1);
    expect(r.labelled).toBe(2);
    expect(st.reserved[0]).toMatchObject({ kind: 'labels', dailyCap: 8 });
    expect(st.clusterUpdates.map((u) => u.data)).toEqual([
      { label: 'Delivery speed', labelSource: 'AI' },
      { label: 'Damaged on arrival', labelSource: 'AI' },
    ]);
  });

  it('keeps rule labels when the AI call fails', async () => {
    st.rules = [{ tenantId: 't1', brandId: 'b1' }];
    st.brands = [{ id: 'b1' }];
    st.runs = [
      {
        tenantId: 't1',
        brandId: 'b1',
        weekStart: LAST,
        computedAt: new Date('2026-12-08T00:00:00Z'),
      },
    ];
    st.clusters = [
      { id: 'c1', clusterKey: 'TOPIC:x', kind: 'TOPIC', termsJson: '[]', examplesJson: '[]' },
    ];
    const runAi = vi.fn(async () => ({ ok: false as const, reason: 'PROVIDER_ERROR' as const }));
    const r = await runListeningTopicsTick(NOW, {} as never, {
      aiAvailable: () => true,
      runAi: runAi as never,
    });
    expect(r.labelled).toBe(0);
    expect(st.clusterUpdates).toEqual([]);
  });
});

describe('runListeningSentimentAiTick', () => {
  const hit = (id: string, content: string, brandId = 'b1') => ({
    id,
    tenantId: 't1',
    content,
    isHighPriority: false,
    rule: { brandId },
  });
  const okRun = (labels: Record<string, 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE'>) =>
    vi.fn(async (input: any) => ({
      ok: true as const,
      runId: 'r',
      value: unwrap(
        input.parse({
          results: Object.entries(labels).map(([id, label]) => ({ id, label, confidence: 0.9 })),
        }),
      ),
    }));

  it('does nothing when AI is not configured', async () => {
    st.hits = [hit('1', 'hmm')];
    const r = await runListeningSentimentAiTick(NOW, {} as never, { available: () => false });
    expect(r).toMatchObject({ skipped: true, reason: 'ai_not_configured' });
    expect(st.updates).toHaveLength(0);
  });

  it('does nothing when disabled or capped to zero', async () => {
    expect(
      (
        await runListeningSentimentAiTick(NOW, { LISTENING_AI_SENTIMENT: 'false' } as never, {
          available: () => true,
        })
      ).reason,
    ).toBe('disabled');
    expect(
      (
        await runListeningSentimentAiTick(NOW, { LISTENING_AI_SENTIMENT_DAILY_CAP: '0' } as never, {
          available: () => true,
        })
      ).reason,
    ).toBe('cap_zero');
  });

  it('labels unclear mentions in one batch, dedupes identical texts and caches the result', async () => {
    st.hits = [
      hit('1', 'interesting product'),
      hit('2', 'Interesting product'),
      hit('3', 'ما بعرف شو أقول'),
    ];
    const run = okRun({ '1': 'NEGATIVE', '2': 'POSITIVE' });
    const r = await runListeningSentimentAiTick(NOW, {} as never, {
      available: () => true,
      run: run as never,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.candidates).toBe(3);
    expect(r.sentToAi).toBe(2); // two distinct texts
    expect(r.relabelled).toBe(3); // 1 and 2 share the first answer, 3 gets its own
    const byId = Object.fromEntries(st.updates.map((u) => [u.where.id, u.data]));
    expect(byId['1']).toMatchObject({
      sentiment: 'NEGATIVE',
      sentimentSource: 'AI',
      isHighPriority: true,
    });
    expect(byId['2']).toMatchObject({ sentiment: 'NEGATIVE', sentimentSource: 'AI' });
    expect(byId['3']).toMatchObject({ sentiment: 'POSITIVE' });
    expect(st.cached.map((c) => c.label).sort()).toEqual(['NEGATIVE', 'POSITIVE']);
    // sentiment-locked rows are never touched
    expect(st.updates.every((u) => u.where.sentimentLocked === false)).toBe(true);
  });

  it('answers from the text-hash cache without calling the model', async () => {
    st.cache.set('h:interesting product', { label: 'NEGATIVE', score: -0.6 });
    st.hits = [hit('1', 'interesting product')];
    const run = okRun({});
    const r = await runListeningSentimentAiTick(NOW, {} as never, {
      available: () => true,
      run: run as never,
    });
    expect(run).not.toHaveBeenCalled();
    expect(r.fromCache).toBe(1);
    expect(st.updates[0]!.data).toMatchObject({ sentiment: 'NEGATIVE', sentimentSource: 'AI' });
    expect(st.reserved).toHaveLength(0);
  });

  it('honours the per-brand daily cap', async () => {
    st.hits = [hit('1', 'a one'), hit('2', 'b two'), hit('3', 'c three')];
    st.allowance = 2;
    const run = okRun({ '1': 'POSITIVE', '2': 'POSITIVE' });
    const r = await runListeningSentimentAiTick(
      NOW,
      { LISTENING_AI_SENTIMENT_DAILY_CAP: '2' } as never,
      {
        available: () => true,
        run: run as never,
      },
    );
    expect(r.capped).toBe(1);
    expect(r.sentToAi).toBe(2);
    expect(st.updates).toHaveLength(2);
  });

  it('splits into batches and stops for the brand on plan/budget failures', async () => {
    st.hits = Array.from({ length: 5 }, (_, i) => hit(String(i + 1), 'text number ' + i));
    const run = vi.fn(async () => ({ ok: false as const, reason: 'BUDGET_EXCEEDED' as const }));
    const r = await runListeningSentimentAiTick(
      NOW,
      { LISTENING_AI_SENTIMENT_BATCH: '2' } as never,
      {
        available: () => true,
        run: run as never,
      },
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.failedBatches).toBe(1);
    expect(st.updates).toHaveLength(0);
  });
});
