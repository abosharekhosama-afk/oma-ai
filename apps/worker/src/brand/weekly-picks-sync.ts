import { generateWeeklyPicksForBrand, getPrisma } from '@oma/db';
import { DEFAULT_WEEKLY_PICK_COUNT, weekStartUtc } from '@oma/domain';

const DAY_MS = 86_400_000;

/**
 * Content loop phase 3 — weekly feedback tick. Near the end of each week, pre-generates NEXT
 * week's "products of the week" for brands that have a scanned catalog and no picks yet, so the
 * new week's picks already reflect last month's post performance (high_performance /
 * low_performance_cooldown, recommended format). No AI calls, no media downloads; idempotent
 * (brands that already have picks for the target week are skipped, pinned/dismissed rows kept).
 *
 * Env:
 * - WEEKLY_PICKS_AUTO_SYNC=false disables it (default on).
 * - WEEKLY_PICKS_AUTO_SYNC_LEAD_DAYS (1–6, default 3): how many days before Monday it starts.
 * - WEEKLY_PICKS_AUTO_SYNC_LIMIT (1–200, default 25): brands per tick.
 */
export function weeklyPicksSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.WEEKLY_PICKS_AUTO_SYNC ?? 'true').trim().toLowerCase();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Next Monday 00:00 UTC when now is within leadDays of it, else null (nothing due yet). */
export function weeklyPicksTargetWeek(now: Date, leadDays: number): Date | null {
  const nextMonday = new Date(weekStartUtc(now).getTime() + 7 * DAY_MS);
  return nextMonday.getTime() - now.getTime() <= leadDays * DAY_MS ? nextMonday : null;
}

export async function runWeeklyPicksSync(
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ skipped: boolean; targetWeek: string | null; generated: number; failed: number }> {
  if (!weeklyPicksSyncEnabled(env)) {
    return { skipped: true, targetWeek: null, generated: 0, failed: 0 };
  }
  const leadDays = intEnv(env.WEEKLY_PICKS_AUTO_SYNC_LEAD_DAYS, 3, 1, 6);
  const limit = intEnv(env.WEEKLY_PICKS_AUTO_SYNC_LIMIT, 25, 1, 200);
  const target = weeklyPicksTargetWeek(now, leadDays);
  if (!target) return { skipped: true, targetWeek: null, generated: 0, failed: 0 };
  const prisma = getPrisma();
  const withProducts = await prisma.brandProduct.groupBy({
    by: ['tenantId', 'brandId'],
    where: { kind: 'PRODUCT', currentSnapshotId: { not: null } },
    _count: { _all: true },
  });
  if (!withProducts.length) {
    return {
      skipped: false,
      targetWeek: target.toISOString().slice(0, 10),
      generated: 0,
      failed: 0,
    };
  }
  const brandIds = withProducts.map((b) => b.brandId);
  const [alreadyPicked, liveBrands] = await Promise.all([
    prisma.weeklyProductPick.findMany({
      where: { brandId: { in: brandIds }, weekStart: target },
      distinct: ['brandId'],
      select: { brandId: true },
    }),
    prisma.brandWorkspace.findMany({
      where: { id: { in: brandIds }, archivedAt: null, deletedAt: null },
      select: { id: true },
    }),
  ]);
  const picked = new Set(alreadyPicked.map((r) => r.brandId));
  const live = new Set(liveBrands.map((b) => b.id));
  const due = withProducts
    .filter((b) => live.has(b.brandId) && !picked.has(b.brandId))
    .slice(0, limit);
  let generated = 0;
  let failed = 0;
  for (const brand of due) {
    try {
      const res = await generateWeeklyPicksForBrand({
        tenantId: brand.tenantId,
        brandId: brand.brandId,
        weekStart: target,
        count: DEFAULT_WEEKLY_PICK_COUNT,
        actorUserId: null,
        now,
      });
      if (res.status === 'generated') generated += 1;
    } catch {
      failed += 1;
    }
  }
  return { skipped: false, targetWeek: target.toISOString().slice(0, 10), generated, failed };
}
