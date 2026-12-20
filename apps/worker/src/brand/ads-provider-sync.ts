import { adsPrisma, getPrisma, syncAdAccount } from '@oma/db';
import { isAdPlatform, metaAdsModeFromEnv, type AdPlatform } from '@oma/domain';

/**
 * Ads & Promotion periodic sync: for every connected ad-account link due for
 * refresh, import provider campaigns (dedupe upsert) and ingest daily
 * metrics into AdMetricDaily source='platform', with spend-cap/ended alerts.
 * Meta links come from MetaAdsLink (token source of truth, live mode only);
 * other platforms from AdAccountLink. The existing PaidSpendEntry sync
 * (meta-ads-daily-sync) runs separately and is untouched.
 */
export async function runAdsProviderSync(now: Date = new Date(), limit = 100) {
  const dueBefore = new Date(now.getTime() - 20 * 3_600_000);
  const targets = new Map<string, { tenantId: string; brandId: string; platform: AdPlatform }>();

  if (metaAdsModeFromEnv() === 'live') {
    const metaLinks = await getPrisma().metaAdsLink.findMany({
      where: {
        status: 'CONNECTED',
        adAccountId: { not: null },
        OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: dueBefore } }],
      },
      orderBy: { lastSyncAt: { sort: 'asc', nulls: 'first' } },
      take: limit,
      select: { tenantId: true, brandId: true },
    });
    for (const link of metaLinks) {
      targets.set(`${link.tenantId}:${link.brandId}:meta`, { ...link, platform: 'meta' });
    }
  }

  const links = await adsPrisma()
    .adAccountLink.findMany({
      where: {
        status: 'CONNECTED',
        externalAccountId: { not: null },
        OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: dueBefore } }],
      },
      orderBy: { lastSyncAt: 'asc' },
      take: limit,
    })
    .catch(() => []);
  for (const link of links) {
    const platform = String(link.platform);
    if (!isAdPlatform(platform) || platform === 'meta') continue;
    const tenantId = String(link.tenantId);
    const brandId = String(link.brandId);
    targets.set(`${tenantId}:${brandId}:${platform}`, { tenantId, brandId, platform });
  }

  let synced = 0;
  let failed = 0;
  for (const target of [...targets.values()].slice(0, limit)) {
    const res = await syncAdAccount(target.tenantId, target.brandId, target.platform, {
      now,
      days: 7,
    }).catch(() => null);
    if (res?.ok) synced += 1;
    else failed += 1;
  }
  return { targets: targets.size, synced, failed };
}
