import { decideDueVariantGroups, getPrisma } from '@oma/db';

/**
 * Marks the winner of A/B caption tests once both posts' D7 windows are in (or timed out).
 * Idempotent: decided groups are never touched again. Runs every few hours.
 */
export type AbWinnerTickResult = { brands: number; checked: number; decided: number };

export async function runAbWinnerTick(now: Date = new Date()): Promise<AbWinnerTickResult> {
  const groups = await getPrisma().contentVariantGroup.findMany({
    where: { status: 'RUNNING', createdAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
    distinct: ['tenantId', 'brandId'],
    select: { tenantId: true, brandId: true },
    take: 500,
  });
  const out: AbWinnerTickResult = { brands: groups.length, checked: 0, decided: 0 };
  for (const g of groups) {
    try {
      const r = await decideDueVariantGroups({ tenantId: g.tenantId, brandId: g.brandId, now });
      out.checked += r.checked;
      out.decided += r.decided;
    } catch (err) {
      console.warn('[ab] winner tick failed for a brand', String(err));
    }
  }
  return out;
}
