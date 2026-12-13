/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma/AI rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const led = vi.hoisted(() => ({
  reserve: [] as any[],
  settled: [] as any[],
  failed: [] as any[],
  reserveOk: true,
}));

vi.mock('@oma/db', () => ({
  reserveAiRun: async (input: any) => {
    led.reserve.push(input);
    return led.reserveOk ? { ok: true } : { ok: false };
  },
  settleAiRun: async (id: string, data: any) => {
    led.settled.push({ id, data });
  },
  failAiRun: async (id: string, data: any) => {
    led.failed.push({ id, data });
  },
  tenantAllowsAiAssist: async () => true,
  checkBrandAiBudget: async () => ({ decision: { ok: true }, state: null }),
}));

const { runListeningAi, listeningAiAvailable } =
  await import('../../apps/worker/src/listening/ai-structured');

const prompt: any = {
  promptId: 'listening.test',
  promptVersion: '1',
  useCase: 'classification',
  system: 'sys',
  user: 'usr',
  estimatedTokens: 100,
};
const parse = (raw: unknown) =>
  (raw as any)?.ok === true
    ? { ok: true as const, value: 'fine' }
    : { ok: false as const, issues: ['bad'] };
const input = {
  tenantId: 't1',
  brandId: 'b1',
  sourceEntityType: 'listening_sentiment' as const,
  sourceEntityId: 'b1',
  prompt,
  schema: {},
  parse,
};
const deps = (over: Record<string, unknown> = {}): any => ({
  available: () => true,
  allowsAiAssist: async () => true,
  complete: async () => ({
    ok: true,
    output: { ok: true },
    model: 'm',
    inputTokens: 10,
    outputTokens: 5,
    attempts: 1,
  }),
  ...over,
});

beforeEach(() => {
  led.reserve = [];
  led.settled = [];
  led.failed = [];
  led.reserveOk = true;
});

describe('runListeningAi', () => {
  it('is only available with live AI (no test adapter)', () => {
    expect(listeningAiAvailable({} as never)).toBe(false);
  });

  it('skips without touching the ledger when AI is not configured or the plan lacks AI assist', async () => {
    expect(await runListeningAi(input, deps({ available: () => false }))).toEqual({
      ok: false,
      reason: 'NOT_CONFIGURED',
    });
    expect(await runListeningAi(input, deps({ allowsAiAssist: async () => false }))).toEqual({
      ok: false,
      reason: 'PLAN_FEATURE_REQUIRED',
    });
    expect(led.reserve).toHaveLength(0);
  });

  it('reserves, calls the model and settles the run', async () => {
    const res = await runListeningAi(input, deps());
    expect(res).toMatchObject({ ok: true, value: 'fine' });
    expect(led.reserve[0].data).toMatchObject({
      actorUserId: 'system:listening',
      sourceEntityType: 'listening_sentiment',
    });
    expect(led.settled).toHaveLength(1);
    expect(led.failed).toHaveLength(0);
  });

  it('stops background AI when the brand weekly budget leaves no room (ledger untouched)', async () => {
    const complete = vi.fn();
    expect(
      await runListeningAi(input, deps({ complete, brandBudgetAllows: async () => false })),
    ).toEqual({
      ok: false,
      reason: 'BRAND_BUDGET_EXCEEDED',
    });
    expect(led.reserve).toHaveLength(0);
    expect(complete).not.toHaveBeenCalled();
  });

  it('stamps the run with its brand so the weekly meter can count it', async () => {
    await runListeningAi(input, deps({ brandBudgetAllows: async () => true }));
    expect(led.reserve[0].data).toMatchObject({ brandId: 'b1' });
  });

  it('reports a budget refusal without calling the model', async () => {
    led.reserveOk = false;
    const complete = vi.fn();
    expect(await runListeningAi(input, deps({ complete }))).toEqual({
      ok: false,
      reason: 'BUDGET_EXCEEDED',
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('fails the run on provider errors and invalid output', async () => {
    expect(
      await runListeningAi(
        input,
        deps({
          complete: async () => {
            throw new Error('x');
          },
        }),
      ),
    ).toEqual({
      ok: false,
      reason: 'PROVIDER_ERROR',
    });
    const bad = deps({
      complete: async () => ({
        ok: true,
        output: { ok: false },
        model: 'm',
        inputTokens: 1,
        outputTokens: 1,
        attempts: 1,
      }),
    });
    expect(await runListeningAi(input, bad)).toEqual({ ok: false, reason: 'SCHEMA_INVALID' });
    expect(led.failed).toHaveLength(2);
    expect(led.settled).toHaveLength(0);
  });
});
