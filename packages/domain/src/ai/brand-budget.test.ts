import { describe, expect, it } from 'vitest';
import {
  BRAND_AI_WARN_PCT,
  DEFAULT_BRAND_WEEKLY_AI_CALLS,
  brandAiBudgetEnabled,
  brandAiBudgetState,
  canRunBrandAi,
  clampBrandWeeklyAiCalls,
  defaultBrandWeeklyAiCalls,
  isBackgroundActor,
} from './brand-budget';

const weekStart = new Date('2026-12-07T00:00:00Z');
const state = (used: number, extra: Partial<Parameters<typeof brandAiBudgetState>[0]> = {}) =>
  brandAiBudgetState({ stored: 100, used, weekStart, env: {}, ...extra });

describe('brand weekly AI budget', () => {
  it('clamps limits and treats empty as "use the default"', () => {
    expect(clampBrandWeeklyAiCalls(5)).toBe(10);
    expect(clampBrandWeeklyAiCalls(99999)).toBe(10000);
    expect(clampBrandWeeklyAiCalls('120')).toBe(120);
    expect(clampBrandWeeklyAiCalls(null)).toBeNull();
    expect(clampBrandWeeklyAiCalls('abc')).toBeNull();
  });

  it('default comes from env, else the built-in value', () => {
    expect(defaultBrandWeeklyAiCalls({})).toBe(DEFAULT_BRAND_WEEKLY_AI_CALLS);
    expect(defaultBrandWeeklyAiCalls({ AI_BRAND_WEEKLY_CALLS: '40' })).toBe(40);
    expect(brandAiBudgetState({ stored: null, used: 0, weekStart, env: {} }).isDefault).toBe(true);
  });

  it('is ok below 80%, warns from 80%, exceeded at 100%', () => {
    expect(state(79).status).toBe('ok');
    expect(state(BRAND_AI_WARN_PCT)).toMatchObject({ status: 'warn', pct: 80, remaining: 20 });
    expect(state(99).status).toBe('warn');
    expect(state(100)).toMatchObject({ status: 'exceeded', remaining: 0 });
  });

  it('reports the week window (Monday → next Monday, UTC)', () => {
    const s = state(1);
    expect(s.weekStart).toBe('2026-12-07T00:00:00.000Z');
    expect(s.resetsAt).toBe('2026-12-14T00:00:00.000Z');
  });

  it('blocks background work before user work', () => {
    const s = state(60, { backgroundUsed: 50 }); // background limit = 50% of 100
    expect(canRunBrandAi(s, 'background')).toEqual({
      ok: false,
      reason: 'BACKGROUND_SHARE_EXCEEDED',
    });
    expect(canRunBrandAi(s, 'user')).toEqual({ ok: true });
  });

  it('blocks everything at 100%, including user generation', () => {
    const s = state(100);
    expect(canRunBrandAi(s, 'user')).toEqual({ ok: false, reason: 'WEEKLY_BUDGET_EXCEEDED' });
    expect(canRunBrandAi(s, 'background')).toEqual({ ok: false, reason: 'WEEKLY_BUDGET_EXCEEDED' });
  });

  it('can be switched off', () => {
    expect(brandAiBudgetEnabled({ AI_BRAND_WEEKLY_BUDGET: 'off' })).toBe(false);
    const s = brandAiBudgetState({
      stored: 10,
      used: 500,
      weekStart,
      env: { AI_BRAND_WEEKLY_BUDGET: 'off' },
    });
    expect(canRunBrandAi(s, 'user')).toEqual({ ok: true });
  });

  it('system actors are background', () => {
    expect(isBackgroundActor('system:listening')).toBe(true);
    expect(isBackgroundActor('user_123')).toBe(false);
    expect(isBackgroundActor(null)).toBe(false);
  });
});
