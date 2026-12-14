/**
 * Content phase 3 — per-brand weekly AI budget (pure).
 *
 * Unit = AI calls recorded in the AI run ledger (one successful or billed run = one call; cache
 * replays and idempotent replays write no run, so they never count). Tokens are shown for
 * information. The week is Monday 00:00 UTC to the next Monday, like weekly picks.
 *
 * - 80%  → warning in settings and in API responses.
 * - 100% → background jobs (listening sentiment/labels, hook tagging) are blocked first; user
 *   initiated generation is blocked too, with a clear message, only at 100%.
 * - Background jobs may use at most half of the budget, so they can never starve users.
 */
export const DEFAULT_BRAND_WEEKLY_AI_CALLS = 250;
export const MIN_BRAND_WEEKLY_AI_CALLS = 10;
export const MAX_BRAND_WEEKLY_AI_CALLS = 10_000;
export const BRAND_AI_WARN_PCT = 80;
/** Share of the weekly budget background jobs may spend. */
export const BRAND_AI_BACKGROUND_SHARE = 0.5;

export type BrandAiBudgetStatus = 'ok' | 'warn' | 'exceeded';
export type BrandAiKind = 'user' | 'background';

export function clampBrandWeeklyAiCalls(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(MAX_BRAND_WEEKLY_AI_CALLS, Math.max(MIN_BRAND_WEEKLY_AI_CALLS, Math.round(n)));
}

/** Operator default (env AI_BRAND_WEEKLY_CALLS), else the built-in one. */
export function defaultBrandWeeklyAiCalls(env: NodeJS.ProcessEnv = process.env): number {
  return clampBrandWeeklyAiCalls(env.AI_BRAND_WEEKLY_CALLS) ?? DEFAULT_BRAND_WEEKLY_AI_CALLS;
}

/** AI_BRAND_WEEKLY_BUDGET=off switches enforcement (and the meter) off. */
export function brandAiBudgetEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.AI_BRAND_WEEKLY_BUDGET ?? 'on').trim().toLowerCase();
  return !(flag === 'off' || flag === 'false' || flag === '0');
}

export type BrandAiBudgetState = {
  enabled: boolean;
  limit: number;
  isDefault: boolean;
  used: number;
  backgroundUsed: number;
  tokens: number;
  remaining: number;
  pct: number;
  status: BrandAiBudgetStatus;
  warnAtPct: number;
  /** Background jobs stop here (share of the limit). */
  backgroundLimit: number;
  weekStart: string;
  resetsAt: string;
};

export function brandAiBudgetState(input: {
  stored: number | null | undefined;
  used: number;
  backgroundUsed?: number;
  tokens?: number;
  weekStart: Date;
  env?: NodeJS.ProcessEnv;
}): BrandAiBudgetState {
  const env = input.env ?? process.env;
  const stored = clampBrandWeeklyAiCalls(input.stored);
  const limit = stored ?? defaultBrandWeeklyAiCalls(env);
  const used = Math.max(0, Math.round(input.used));
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 100;
  const status: BrandAiBudgetStatus =
    used >= limit ? 'exceeded' : pct >= BRAND_AI_WARN_PCT ? 'warn' : 'ok';
  return {
    enabled: brandAiBudgetEnabled(env),
    limit,
    isDefault: stored === null,
    used,
    backgroundUsed: Math.max(0, Math.round(input.backgroundUsed ?? 0)),
    tokens: Math.max(0, Math.round(input.tokens ?? 0)),
    remaining: Math.max(0, limit - used),
    pct,
    status,
    warnAtPct: BRAND_AI_WARN_PCT,
    backgroundLimit: Math.floor(limit * BRAND_AI_BACKGROUND_SHARE),
    weekStart: input.weekStart.toISOString(),
    resetsAt: new Date(input.weekStart.getTime() + 7 * 86_400_000).toISOString(),
  };
}

export type BrandAiDecision =
  { ok: true } | { ok: false; reason: 'WEEKLY_BUDGET_EXCEEDED' | 'BACKGROUND_SHARE_EXCEEDED' };

/** May this kind of AI call run now? Disabled budgets always allow. */
export function canRunBrandAi(state: BrandAiBudgetState, kind: BrandAiKind): BrandAiDecision {
  if (!state.enabled) return { ok: true };
  if (state.used >= state.limit) return { ok: false, reason: 'WEEKLY_BUDGET_EXCEEDED' };
  if (kind === 'background' && state.backgroundUsed >= state.backgroundLimit) {
    return { ok: false, reason: 'BACKGROUND_SHARE_EXCEEDED' };
  }
  return { ok: true };
}

/** Runs whose actor is a system job are background (non-essential) work. */
export function isBackgroundActor(actorUserId: string | null | undefined): boolean {
  return String(actorUserId ?? '').startsWith('system:');
}
