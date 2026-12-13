import {
  brandAiBudgetState,
  canRunBrandAi,
  clampBrandWeeklyAiCalls,
  weekStartUtc,
  type BrandAiBudgetState,
  type BrandAiDecision,
  type BrandAiKind,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

/**
 * Runs that cost a provider call count toward the weekly brand budget: succeeded, failed after
 * the call, schema-invalid, refused, and in-flight ones. DISABLED / cancelled runs never reached
 * a provider. A cache hit or an idempotent replay writes no run, so it is never counted twice.
 * The listening background jobs write their runs to the same ledger, so there is one meter.
 */
const COUNTED_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'SCHEMA_INVALID', 'REFUSED'] as const;

export async function brandAiUsage(tenantId: string, brandId: string, now: Date = new Date()) {
  const prisma = getPrisma();
  const weekStart = weekStartUtc(now);
  const where = {
    tenantId,
    brandId,
    createdAt: { gte: weekStart },
    status: { in: [...COUNTED_STATUSES] },
  };
  const [used, backgroundUsed, tokens] = await Promise.all([
    prisma.aiRun.count({ where }),
    prisma.aiRun.count({ where: { ...where, actorUserId: { startsWith: 'system:' } } }),
    prisma.aiRun.aggregate({ where, _sum: { inputTokens: true, outputTokens: true } }),
  ]);
  return {
    weekStart,
    used,
    backgroundUsed,
    tokens: (tokens._sum.inputTokens ?? 0) + (tokens._sum.outputTokens ?? 0),
  };
}

/** Budget state of one brand for the current week. */
export async function loadBrandAiBudget(
  tenantId: string,
  brandId: string,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<BrandAiBudgetState> {
  const prisma = getPrisma();
  const [brand, usage] = await Promise.all([
    prisma.brandWorkspace.findFirst({
      where: { id: brandId, tenantId },
      select: { aiWeeklyCallLimit: true },
    }),
    brandAiUsage(tenantId, brandId, now),
  ]);
  return brandAiBudgetState({
    stored: brand?.aiWeeklyCallLimit ?? null,
    used: usage.used,
    backgroundUsed: usage.backgroundUsed,
    tokens: usage.tokens,
    weekStart: usage.weekStart,
    env,
  });
}

/**
 * Budget check before a provider call. Fail-open: a failure to read the meter never blocks AI
 * (the tenant USD budget in the ledger still applies).
 */
export async function checkBrandAiBudget(
  tenantId: string,
  brandId: string | null | undefined,
  kind: BrandAiKind,
  now: Date = new Date(),
): Promise<{ decision: BrandAiDecision; state: BrandAiBudgetState | null }> {
  if (!brandId) return { decision: { ok: true }, state: null };
  try {
    const state = await loadBrandAiBudget(tenantId, brandId, now);
    return { decision: canRunBrandAi(state, kind), state };
  } catch (err) {
    console.warn('[ai] brand budget unavailable', String(err));
    return { decision: { ok: true }, state: null };
  }
}

/** Meters for every active brand of a tenant (settings page). */
export async function listBrandAiBudgets(tenantId: string, now: Date = new Date()) {
  const brands = await getPrisma().brandWorkspace.findMany({
    where: { tenantId, archivedAt: null, deletedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
    take: 200,
  });
  return Promise.all(
    brands.map(async (b) => ({
      brand_id: b.id,
      brand_name: b.name,
      budget: await loadBrandAiBudget(tenantId, b.id, now),
    })),
  );
}

/** Sets (or, with null, resets to the default) the weekly call limit of a brand. */
export async function setBrandAiWeeklyLimit(
  tenantId: string,
  brandId: string,
  limit: unknown,
): Promise<{ ok: true; limit: number | null } | { ok: false }> {
  const value = clampBrandWeeklyAiCalls(limit);
  const res = await getPrisma().brandWorkspace.updateMany({
    where: { id: brandId, tenantId, deletedAt: null },
    data: { aiWeeklyCallLimit: value },
  });
  return res.count ? { ok: true, limit: value } : { ok: false };
}
