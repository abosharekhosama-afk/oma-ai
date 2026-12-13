/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  untagged: [] as any[],
  unclear: [] as any[],
  tagged: [] as any[],
  aiTagged: [] as any[],
  groups: [] as any[],
  decided: [] as any[],
}));

vi.mock('@oma/db', async (importActual) => {
  const actual = await importActual<typeof import('@oma/db')>();
  return {
    ...actual,
    getPrisma: () => ({
      contentItem: {
        findMany: async (args: any) => (args.where.hookType === null ? h.untagged : h.unclear),
      },
      contentVariantGroup: { findMany: async () => h.groups },
    }),
    tagContentItem: async (tenantId: string, id: string) => {
      h.tagged.push([tenantId, id]);
      return { hookType: 'QUESTION', ctaType: 'NONE', language: 'en' };
    },
    applyAiHookTag: async (tenantId: string, id: string, tags: any) => {
      h.aiTagged.push([tenantId, id, tags]);
      return true;
    },
    decideDueVariantGroups: async (input: any) => {
      h.decided.push(input);
      return { checked: 2, decided: 1 };
    },
  };
});

const { runHookTaggingTick, hookAiEnabled } =
  await import('../../apps/worker/src/content/hook-tagging-job');
const { runAbWinnerTick } = await import('../../apps/worker/src/content/ab-winner-job');

const now = new Date('2026-12-13T12:00:00Z');
const row = (id: string, brandId = 'b1', cap = 'Our new collection is here') => ({
  id,
  tenantId: 't1',
  brandId,
  captionEn: cap,
  captionAr: null,
});

beforeEach(() => {
  h.untagged = [];
  h.unclear = [];
  h.tagged = [];
  h.aiTagged = [];
  h.groups = [];
  h.decided = [];
});

describe('hook tagging tick', () => {
  it('tags untagged posts with the deterministic rules (no AI needed)', async () => {
    h.untagged = [row('c1'), row('c2')];
    const run = vi.fn();
    const res = await runHookTaggingTick(now, { CONTENT_HOOK_AI: 'false' } as any, { run });
    expect(res.ruleTagged).toBe(2);
    expect(h.tagged).toEqual([
      ['t1', 'c1'],
      ['t1', 'c2'],
    ]);
    expect(res.aiSkipped).toBe('disabled');
    expect(run).not.toHaveBeenCalled();
  });

  it('asks the AI once per brand for unclear hooks and applies only valid answers', async () => {
    h.unclear = [row('u1', 'b1'), row('u2', 'b1'), row('u3', 'b2')];
    const run = vi.fn(async (input: any) => ({
      ok: true as const,
      runId: 'r',
      value: [{ id: '1', hookType: 'QUESTION', ctaType: 'DM' }],
      brandId: input.brandId,
    }));
    const res = await runHookTaggingTick(now, {} as any, {
      available: () => true,
      run: run as any,
    });
    expect(run).toHaveBeenCalledTimes(2); // one call per brand, batched
    expect(run.mock.calls[0]![0]).toMatchObject({
      brandId: 'b1',
      sourceEntityType: 'content_hook',
    });
    expect(res.aiCandidates).toBe(3);
    expect(res.aiTagged).toBe(2);
    expect(h.aiTagged[0]).toEqual(['t1', 'u1', { hookType: 'QUESTION', ctaType: 'DM' }]);
  });

  it('is a background job: it stops quietly when the brand budget is used up', async () => {
    h.unclear = [row('u1')];
    const run = vi.fn(async () => ({ ok: false as const, reason: 'BRAND_BUDGET_EXCEEDED' }));
    const res = await runHookTaggingTick(now, {} as any, {
      available: () => true,
      run: run as any,
    });
    expect(res.aiSkipped).toBe('BRAND_BUDGET_EXCEEDED');
    expect(res.aiTagged).toBe(0);
    expect(h.aiTagged).toHaveLength(0);
  });

  it('skips AI when it is not configured', async () => {
    h.unclear = [row('u1')];
    const run = vi.fn();
    const res = await runHookTaggingTick(now, {} as any, { available: () => false, run });
    expect(res.aiSkipped).toBe('ai_not_configured');
    expect(run).not.toHaveBeenCalled();
    expect(hookAiEnabled({ CONTENT_HOOK_AI: 'off' } as any)).toBe(false);
    expect(hookAiEnabled({} as any)).toBe(true);
  });
});

describe('A/B winner tick', () => {
  it('decides running groups per brand', async () => {
    h.groups = [
      { tenantId: 't1', brandId: 'b1' },
      { tenantId: 't1', brandId: 'b2' },
    ];
    const res = await runAbWinnerTick(now);
    expect(res).toEqual({ brands: 2, checked: 4, decided: 2 });
    expect(h.decided.map((d) => d.brandId)).toEqual(['b1', 'b2']);
  });

  it('does nothing without running groups', async () => {
    expect(await runAbWinnerTick(now)).toEqual({ brands: 0, checked: 0, decided: 0 });
    expect(h.decided).toHaveLength(0);
  });
});
