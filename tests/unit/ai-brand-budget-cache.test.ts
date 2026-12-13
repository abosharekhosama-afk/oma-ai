/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory ledger rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  reserve: [] as any[],
  settled: [] as any[],
  consumed: [] as any[],
  cached: null as any,
  state: null as any,
  reserveOk: true,
}));

vi.mock('@oma/db', async (importActual) => {
  const actual = await importActual<typeof import('@oma/db')>();
  return {
    ...actual,
    getPrisma: () => ({
      aiRun: { findUnique: async () => null },
      contentItem: { findFirst: async () => null },
    }),
    reserveAiRun: async (input: any) => {
      h.reserve.push(input);
      return h.reserveOk ? { ok: true } : { ok: false, decision: { scope: 'tenant' } };
    },
    settleAiRun: async (id: string, data: any) => {
      h.settled.push({ id, data });
    },
    failAiRun: async () => undefined,
    findCachedAiRun: async () => h.cached,
    loadBrandAiBudget: async () => h.state,
    checkBrandAiBudget: async (_t: string, brandId: string | null, kind: string) => {
      if (!brandId || !h.state) return { decision: { ok: true }, state: null };
      const { canRunBrandAi } = await import('@oma/domain');
      return { decision: canRunBrandAi(h.state, kind as any), state: h.state };
    },
  };
});

vi.mock('../../apps/api/src/billing/billing.service', () => ({
  billingService: {
    assertFeature: async () => undefined,
    consumeUsage: async (...args: unknown[]) => {
      h.consumed.push(args);
    },
  },
}));

const { runStructuredGeneration } = await import('../../apps/api/src/ai/structured-run');
const { brandAiBudgetState } = await import('@oma/domain');

const weekStart = new Date('2026-12-07T00:00:00Z');
const budget = (used: number) => brandAiBudgetState({ stored: 100, used, weekStart, env: {} });

const call = (over: Record<string, unknown> = {}) =>
  runStructuredGeneration<{ ok: boolean }>({
    tenantId: 't1',
    actorUserId: 'u1',
    useCase: 'caption_generation',
    sourceEntityType: 'brand',
    sourceEntityId: 'b1',
    brandId: 'b1',
    prompt: {
      promptId: 'p',
      promptVersion: '1',
      system: 'sys',
      user: 'write a caption',
      estimatedTokens: 50,
    } as any,
    schema: {},
    parse: (raw: unknown) => ({ ok: true as const, value: raw as { ok: boolean } }),
    testValue: () => ({ ok: true }),
    serialize: (v) => v,
    ...over,
  } as any);

beforeEach(() => {
  h.reserve = [];
  h.settled = [];
  h.consumed = [];
  h.cached = null;
  h.state = null;
  h.reserveOk = true;
  process.env.AI_TEST_ADAPTER = '1';
  process.env.NODE_ENV = 'test';
  delete process.env.AI_LIVE_ENABLED;
});

describe('AI result cache', () => {
  it('stamps the run with its brand and a content-addressed cache key', async () => {
    const a = await call();
    expect(a).toMatchObject({ replayed: false });
    expect(h.reserve[0].data).toMatchObject({ brandId: 'b1' });
    const keyA = h.reserve[0].data.cacheKey as string;
    expect(keyA).toMatch(/^[a-f0-9]{64}$/);
    await call();
    expect(h.reserve[1].data.cacheKey).toBe(keyA);
    await call({
      prompt: { promptId: 'p', promptVersion: '1', system: 's', user: 'other', estimatedTokens: 5 },
    });
    expect(h.reserve[2].data.cacheKey).not.toBe(keyA);
    await call({ maxOutputTokens: 123 });
    expect(h.reserve[3].data.cacheKey).not.toBe(keyA);
  });

  it('a hit answers without a new run, a provider call or a credit', async () => {
    h.cached = {
      id: 'run_old',
      proposalJson: JSON.stringify({ ok: true }),
      model: 'test-adapter-v1',
      provider: 'test-adapter',
      inputTokens: 10,
      outputTokens: 5,
    };
    const res = await call();
    expect(res).toMatchObject({ cached: true, replayed: true, runId: 'run_old', costUsd: 0 });
    expect(h.reserve).toHaveLength(0);
    expect(h.settled).toHaveLength(0);
    expect(h.consumed).toHaveLength(0);
  });

  it('"fresh" (regenerate) skips the cache and bills one credit', async () => {
    h.cached = {
      id: 'run_old',
      proposalJson: JSON.stringify({ ok: false }),
      model: 'm',
      provider: 'p',
      inputTokens: 1,
      outputTokens: 1,
    };
    const res = await call({ fresh: true });
    expect(res.cached).toBeUndefined();
    expect(res.value).toEqual({ ok: true });
    expect(h.reserve).toHaveLength(1);
    expect(h.consumed).toHaveLength(1);
  });

  it('ignores an unreadable cached output and runs for real', async () => {
    h.cached = {
      id: 'run_old',
      proposalJson: '{not json',
      model: 'm',
      provider: 'p',
      inputTokens: 1,
      outputTokens: 1,
    };
    const res = await call();
    expect(res.replayed).toBe(false);
    expect(h.reserve).toHaveLength(1);
  });
});

describe('per-brand weekly AI budget', () => {
  it('warns at 80% but still runs, and reports the meter', async () => {
    h.state = budget(85);
    const res = await call();
    expect(res.brandBudget).toMatchObject({ used: 85, limit: 100, status: 'warn' });
    expect(h.reserve).toHaveLength(1);
  });

  it('blocks user generation only at 100%, with a clear manual-journey message', async () => {
    h.state = budget(100);
    await expect(call()).rejects.toMatchObject({
      code: 'BRAND_AI_BUDGET_EXCEEDED',
      status: 429,
      messageKey: 'errors.brand_ai_budget_exceeded',
    });
    await expect(call()).rejects.toThrow(/weekly AI budget \(100 of 100 calls\)/);
    expect(h.reserve).toHaveLength(0);
    expect(h.consumed).toHaveLength(0);
  });

  it('cache hits are still served at 100% (they cost nothing)', async () => {
    h.state = budget(100);
    h.cached = {
      id: 'run_old',
      proposalJson: JSON.stringify({ ok: true }),
      model: 'm',
      provider: 'p',
      inputTokens: 1,
      outputTokens: 1,
    };
    const res = await call();
    expect(res.cached).toBe(true);
  });

  it('does nothing without a brand (fail-open) and when the meter is off', async () => {
    h.state = budget(100);
    const res = await call({ brandId: null, sourceEntityType: 'strategy', sourceEntityId: 's1' });
    expect(res.replayed).toBe(false);
    expect(res.brandBudget).toBeNull();
    h.state = brandAiBudgetState({
      stored: 10,
      used: 500,
      weekStart,
      env: { AI_BRAND_WEEKLY_BUDGET: 'off' },
    });
    await expect(call()).resolves.toMatchObject({ replayed: false });
  });

  it('does not double count: a failed reservation records no run and no credit', async () => {
    h.reserveOk = false;
    await expect(call()).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
    expect(h.consumed).toHaveLength(0);
  });
});
