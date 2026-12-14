import type { OptimalTimeRow } from '@oma/domain';
import { getPrisma } from './prisma.service';

/**
 * Phase 4: the brand's computed best-time slots across its connected accounts, with the
 * account network. Fail-soft: [] when nothing is computed or the query fails.
 */
export async function loadBrandOptimalTimeRows(
  tenantId: string,
  brandId: string,
): Promise<OptimalTimeRow[]> {
  try {
    const prisma = getPrisma();
    const pages = await prisma.socialPage.findMany({
      where: { tenantId, brandId, status: { not: 'DISCONNECTED' } },
      select: { id: true, network: true },
    });
    if (!pages.length) return [];
    const networkOf = new Map(pages.map((p) => [p.id, String(p.network).toLowerCase()]));
    const slots = await prisma.optimalTimeSlot.findMany({
      where: { tenantId, socialPageId: { in: pages.map((p) => p.id) } },
      orderBy: [{ rank: 'asc' }, { score: 'desc' }],
      take: 500,
      select: {
        socialPageId: true,
        dayOfWeek: true,
        minuteOfDay: true,
        rank: true,
        score: true,
        confidence: true,
        source: true,
      },
    });
    return slots.map((s) => ({
      network: networkOf.get(s.socialPageId) ?? 'unknown',
      dayOfWeek: s.dayOfWeek,
      minuteOfDay: s.minuteOfDay,
      rank: s.rank,
      score: s.score,
      confidence: s.confidence,
      source: s.source,
    }));
  } catch {
    return [];
  }
}
