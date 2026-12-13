import { getPrisma, rowToSourceState } from '@oma/db';
import {
  evaluateSourceHealth,
  newId,
  notificationAllowed,
  shouldNotifySourceHealth,
  weekStartUtc,
} from '@oma/domain';

/**
 * Re-evaluates source health (a source that stopped being polled still turns stale) and sends an
 * in-app notification to brand admins (brand managers + workspace admins) for flagged sources,
 * at most once per source per week. Missing credentials ("not configured") never notify.
 * Runs hourly, 5 minutes after boot.
 */
export const SOURCE_HEALTH_NOTIFICATION_TYPE = 'listening.source_unhealthy';

export type SourceHealthTickResult = {
  checked: number;
  flagged: number;
  notifiedSources: number;
  notifications: number;
};

async function brandAdmins(tenantId: string, brandId: string | null): Promise<string[]> {
  const prisma = getPrisma();
  const [managers, admins] = await Promise.all([
    brandId
      ? prisma.brandMember.findMany({
          where: { tenantId, brandId, role: 'MANAGER' },
          select: { userId: true },
        })
      : Promise.resolve([] as Array<{ userId: string }>),
    prisma.capabilityGrant.findMany({
      where: {
        tenantId,
        capabilityCode: 'tenant.manage',
        revokedAt: null,
        membership: { status: 'ACTIVE' },
      },
      select: { membership: { select: { userId: true } } },
    }),
  ]);
  const ids = new Set<string>([
    ...managers.map((m) => m.userId),
    ...admins.map((a) => a.membership.userId).filter((u): u is string => Boolean(u)),
  ]);
  if (!ids.size) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, preferencesJson: true },
  });
  return users
    .filter((u) => notificationAllowed(u.preferencesJson, SOURCE_HEALTH_NOTIFICATION_TYPE))
    .map((u) => u.id);
}

export async function runListeningSourceHealthTick(
  now: Date = new Date(),
): Promise<SourceHealthTickResult> {
  const prisma = getPrisma();
  const result: SourceHealthTickResult = {
    checked: 0,
    flagged: 0,
    notifiedSources: 0,
    notifications: 0,
  };
  const rows = await prisma.listeningSourceHealth.findMany({
    where: {
      OR: [
        { status: { in: ['NO_RESULTS', 'ERRORING'] } },
        { lastAttemptAt: { gte: new Date(now.getTime() - 9 * 86_400_000) } },
      ],
    },
    take: 3000,
  });
  // Only sources that are still being tracked: live rules and active competitor accounts.
  const ruleIds = rows.filter((r) => r.kind === 'RULE').map((r) => r.refId);
  const accountIds = rows.filter((r) => r.kind === 'COMPETITOR_ACCOUNT').map((r) => r.refId);
  const [liveRules, liveAccounts] = await Promise.all([
    ruleIds.length
      ? prisma.listeningRule.findMany({
          where: { id: { in: ruleIds }, isLive: true },
          select: { id: true },
        })
      : [],
    accountIds.length
      ? prisma.competitorAccount.findMany({
          where: { id: { in: accountIds }, isActive: true },
          select: { id: true },
        })
      : [],
  ]);
  const live = new Set([...liveRules.map((r) => r.id), ...liveAccounts.map((a) => a.id)]);
  const recipientCache = new Map<string, string[]>();
  const weekKey = weekStartUtc(now).toISOString().slice(0, 10);

  for (const row of rows) {
    if (!live.has(row.refId)) continue;
    result.checked += 1;
    const ev = evaluateSourceHealth(rowToSourceState(row), now);
    if (ev.status !== row.status) {
      await prisma.listeningSourceHealth.update({
        where: { id: row.id },
        data: { status: ev.status, statusSince: now },
      });
    }
    if (ev.status === 'NO_RESULTS' || ev.status === 'ERRORING') result.flagged += 1;
    if (!shouldNotifySourceHealth(ev.status, row.lastNotifiedAt, now)) continue;

    const cacheKey = row.tenantId + ':' + (row.brandId ?? '');
    let recipients = recipientCache.get(cacheKey);
    if (!recipients) {
      recipients = await brandAdmins(row.tenantId, row.brandId);
      recipientCache.set(cacheKey, recipients);
    }
    const deepLinkPath =
      row.kind === 'COMPETITOR_ACCOUNT' ? '/app/listening/competitors' : '/app/listening';
    if (recipients.length) {
      const created = await prisma.notification.createMany({
        data: recipients.map((userId) => ({
          id: newId(),
          tenantId: row.tenantId,
          recipientUserId: userId,
          type: SOURCE_HEALTH_NOTIFICATION_TYPE,
          objectType: 'ListeningSourceHealth',
          objectId: row.id,
          deepLinkPath,
          dedupeKey: 'listening.source_health:' + row.id + ':' + userId + ':' + weekKey,
        })),
        skipDuplicates: true,
      });
      result.notifications += created.count;
    }
    // Mark as handled even with no recipients so we do not retry every hour.
    await prisma.listeningSourceHealth.update({
      where: { id: row.id },
      data: { lastNotifiedAt: now },
    });
    result.notifiedSources += 1;
  }
  return result;
}
