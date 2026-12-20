/**
 * Ads & Promotion provider sync (docs/ADS_PROMOTION_PLAN.md).
 *
 * Import: provider campaigns upsert by (tenant, brand, platform,
 * externalCampaignId) with origin=platform for new rows — re-sync never
 * duplicates. Metrics: daily insights upsert into AdMetricDaily
 * source='platform' (restated days overwrite; demo rows never mix).
 * Reconciliation: provider status wins for external campaigns.
 * Alerts: spend-cap reached / campaign ended notifications (stable
 * dedupe keys, so each alert fires once per recipient).
 *
 * Meta keeps MetaAdsLink as token source of truth; AdAccountLink is the
 * generic mirror (assets + sync state). Other platforms read AdAccountLink.
 * The existing PaidSpendEntry sync (meta-ads-sync.ts) is untouched.
 */
import {
  AdsProviderError,
  adsProviderAdapterFor,
  decryptToken,
  isAdObjective,
  isAdPlatform,
  localStatusForProviderStatus,
  metaAdsModeFromEnv,
  newId,
  tokenKeyFromEnv,
  type AdPlatform,
  type AdsConnectionContext,
  type AdsProviderAdapter,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  upsert(args: Row): Promise<Row>;
  createMany(args: Row): Promise<{ count: number }>;
  aggregate?(args: Row): Promise<Row>;
};

export type AdsSyncPrisma = {
  adCampaign: Delegate;
  adMetricDaily: Delegate;
  adAccountLink: Delegate;
  metaAdsLink: Delegate;
  notification: Delegate;
  membership: Delegate;
};

export function adsPrisma(): AdsSyncPrisma {
  return getPrisma() as unknown as AdsSyncPrisma;
}

export type AdsConnection =
  | {
      ok: true;
      ctx: AdsConnectionContext;
      link: Row | null;
      metaLink: Row | null;
      currency: string | null;
    }
  | {
      ok: false;
      reason: 'disabled' | 'not_connected' | 'needs_reconnect' | 'provider_not_configured';
      message: string;
    };

/** Mirror a MetaAdsLink row into the generic AdAccountLink (assets + state). */
export async function mirrorMetaAdsLink(prisma: AdsSyncPrisma, metaLink: Row): Promise<Row> {
  const data = {
    status: String(metaLink.status ?? 'NOT_CONNECTED'),
    externalAccountId: (metaLink.adAccountId as string | null) ?? null,
    externalAccountName: (metaLink.adAccountName as string | null) ?? null,
    currency: (metaLink.currency as string | null) ?? null,
    pageId: (metaLink.pageId as string | null) ?? null,
    igAccountId: (metaLink.igAccountId as string | null) ?? null,
    whatsappNumber: (metaLink.whatsappNumber as string | null) ?? null,
    tokenExpiresAt: (metaLink.tokenExpiresAt as Date | null) ?? null,
    lastSyncAt: (metaLink.lastSyncAt as Date | null) ?? null,
    lastError: (metaLink.lastError as string | null) ?? null,
    connectedBy: (metaLink.connectedBy as string | null) ?? null,
  };
  return prisma.adAccountLink.upsert({
    where: {
      tenantId_brandId_platform: {
        tenantId: metaLink.tenantId,
        brandId: metaLink.brandId,
        platform: 'meta',
      },
    },
    create: {
      id: newId(),
      tenantId: metaLink.tenantId,
      brandId: metaLink.brandId,
      platform: 'meta',
      ...data,
    },
    update: data,
  });
}

/**
 * Resolve a decrypted provider connection for brand+platform.
 * Read operations (import/metrics) do not require the write gate.
 */
export async function resolveAdsConnection(
  prisma: AdsSyncPrisma,
  tenantId: string,
  brandId: string,
  platform: AdPlatform,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
  opts: { requireAccount?: boolean } = {},
): Promise<AdsConnection> {
  const requireAccount = opts.requireAccount ?? true;
  const key = tokenKeyFromEnv(env);
  if (platform === 'meta') {
    if (metaAdsModeFromEnv(env) !== 'live') {
      return {
        ok: false,
        reason: 'disabled',
        message: 'Meta Ads is not in live mode (META_ADS_MODE=live + app credentials).',
      };
    }
    const metaLink = await prisma.metaAdsLink.findFirst({ where: { tenantId, brandId } });
    if (
      !metaLink ||
      (requireAccount
        ? metaLink.status !== 'CONNECTED' || !metaLink.adAccountId
        : !['CONNECTED', 'PENDING_ACCOUNT'].includes(String(metaLink.status)))
    ) {
      return {
        ok: false,
        reason: 'not_connected',
        message: 'Connect a Meta ad account for this brand first.',
      };
    }
    if (!key || !metaLink.accessTokenEnc) {
      return { ok: false, reason: 'needs_reconnect', message: 'Reconnect Meta Ads.' };
    }
    if (metaLink.tokenExpiresAt && (metaLink.tokenExpiresAt as Date) <= now) {
      await prisma.metaAdsLink.update({
        where: { id: metaLink.id },
        data: { status: 'NEEDS_RECONNECT', lastError: 'token_expired' },
      });
      return { ok: false, reason: 'needs_reconnect', message: 'Meta Ads token expired.' };
    }
    let accessToken: string;
    try {
      accessToken = decryptToken(String(metaLink.accessTokenEnc), key);
    } catch {
      return { ok: false, reason: 'needs_reconnect', message: 'Reconnect Meta Ads.' };
    }
    const link = await mirrorMetaAdsLink(prisma, metaLink).catch(() => null);
    return {
      ok: true,
      metaLink,
      link,
      currency: (metaLink.currency as string | null) ?? null,
      ctx: {
        accessToken,
        externalAccountId: String(metaLink.adAccountId ?? ''),
        pageId: (metaLink.pageId as string | null) ?? null,
        igAccountId: (metaLink.igAccountId as string | null) ?? null,
        whatsappNumber: (metaLink.whatsappNumber as string | null) ?? null,
      },
    };
  }

  const link = await prisma.adAccountLink.findFirst({
    where: { tenantId, brandId, platform },
  });
  if (
    !link ||
    (requireAccount
      ? link.status !== 'CONNECTED' || !link.externalAccountId
      : !['CONNECTED', 'PENDING_ACCOUNT'].includes(String(link.status)))
  ) {
    return {
      ok: false,
      reason: 'not_connected',
      message: `Connect a ${platform} ad account for this brand first.`,
    };
  }
  if (!key || !link.tokenEnc) {
    return { ok: false, reason: 'needs_reconnect', message: `Reconnect ${platform} Ads.` };
  }
  let accessToken: string;
  try {
    accessToken = decryptToken(String(link.tokenEnc), key);
  } catch {
    return { ok: false, reason: 'needs_reconnect', message: `Reconnect ${platform} Ads.` };
  }
  return {
    ok: true,
    metaLink: null,
    link,
    currency: (link.currency as string | null) ?? null,
    ctx: {
      accessToken,
      externalAccountId: String(link.externalAccountId ?? ''),
      pageId: (link.pageId as string | null) ?? null,
      igAccountId: (link.igAccountId as string | null) ?? null,
      whatsappNumber: (link.whatsappNumber as string | null) ?? null,
    },
  };
}

export type AdsSyncResult =
  | {
      ok: true;
      platform: AdPlatform;
      imported: number;
      updated: number;
      metricRows: number;
      alerts: number;
      days: number;
    }
  | { ok: false; reason: string; code?: string; message: string };

function dateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function recordSyncState(
  prisma: AdsSyncPrisma,
  tenantId: string,
  brandId: string,
  platform: AdPlatform,
  patch: { lastSyncAt?: Date; lastError?: string | null; status?: string },
): Promise<void> {
  await prisma.adAccountLink
    .upsert({
      where: { tenantId_brandId_platform: { tenantId, brandId, platform } },
      create: {
        id: newId(),
        tenantId,
        brandId,
        platform,
        status: patch.status ?? 'CONNECTED',
        lastSyncAt: patch.lastSyncAt ?? null,
        lastError: patch.lastError ?? null,
      },
      update: patch,
    })
    .catch(() => undefined);
  if (platform === 'meta') {
    const metaLink = await prisma.metaAdsLink
      .findFirst({ where: { tenantId, brandId } })
      .catch(() => null);
    if (metaLink) {
      await prisma.metaAdsLink
        .update({
          where: { id: metaLink.id },
          data: {
            ...(patch.lastSyncAt ? { lastSyncAt: patch.lastSyncAt } : {}),
            ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
            ...(patch.status === 'NEEDS_RECONNECT' ? { status: 'NEEDS_RECONNECT' } : {}),
          },
        })
        .catch(() => undefined);
    }
  }
}

/**
 * Sync one brand+platform connection: import campaigns (dedupe upsert) and
 * ingest daily metrics. Used by the API sync endpoints and the worker job.
 */
export async function syncAdAccount(
  tenantId: string,
  brandId: string,
  platform: AdPlatform,
  opts: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    now?: Date;
    days?: number;
    prisma?: AdsSyncPrisma;
    adapter?: AdsProviderAdapter;
    /** Pre-resolved connection (tests / callers that already decrypted). */
    connection?: AdsConnection;
  } = {},
): Promise<AdsSyncResult> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const days = Math.min(90, Math.max(1, opts.days ?? 28));
  const prisma = opts.prisma ?? adsPrisma();
  const connection =
    opts.connection ?? (await resolveAdsConnection(prisma, tenantId, brandId, platform, env, now));
  if (!connection.ok) {
    return { ok: false, reason: connection.reason, message: connection.message };
  }
  const adapter = opts.adapter ?? adsProviderAdapterFor(platform, env, opts.fetchImpl ?? fetch);
  const until = dateOnly(now);
  const since = dateOnly(new Date(now.getTime() - (days - 1) * 86_400_000));

  try {
    const [providerCampaigns, insightRows] = await Promise.all([
      adapter.listCampaigns(connection.ctx),
      adapter.insights(connection.ctx, since, until),
    ]);

    let imported = 0;
    let updated = 0;
    const localByExternal = new Map<string, Row>();
    for (const pc of providerCampaigns) {
      const existing = await prisma.adCampaign.findFirst({
        where: { tenantId, brandId, platform, externalCampaignId: pc.externalCampaignId },
      });
      const status = localStatusForProviderStatus(pc.externalStatus);
      const common: Row = {
        name: pc.name.slice(0, 160),
        externalStatus: pc.externalStatus,
        status,
        mode: 'live',
        lastSyncedAt: now,
        blockedReason: null,
        archivedAt: status === 'archived' ? now : null,
      };
      if (isAdObjective(pc.objective)) common.objective = pc.objective;
      if (pc.budgetTotal != null) common.budgetTotal = pc.budgetTotal;
      if (pc.budgetDaily != null) common.budgetDaily = pc.budgetDaily;
      if (pc.endDate) common.endDate = new Date(`${pc.endDate}T00:00:00.000Z`);
      if (existing) {
        const row = await prisma.adCampaign.update({ where: { id: existing.id }, data: common });
        localByExternal.set(pc.externalCampaignId, row);
        updated += 1;
      } else {
        const row = await prisma.adCampaign.create({
          data: {
            id: newId(),
            tenantId,
            brandId,
            contentItemId: null,
            platform,
            objective: isAdObjective(pc.objective) ? pc.objective : 'traffic',
            origin: 'platform',
            externalCampaignId: pc.externalCampaignId,
            destinationType: 'url',
            budgetTotal: pc.budgetTotal ?? pc.budgetDaily ?? 0,
            budgetDaily: pc.budgetDaily,
            currency: pc.currency ?? connection.currency ?? 'USD',
            startDate: new Date(`${pc.startDate ?? until}T00:00:00.000Z`),
            endDate: new Date(
              `${pc.endDate ?? dateOnly(new Date(now.getTime() + 30 * 86_400_000))}T00:00:00.000Z`,
            ),
            audienceJson: '{}',
            creativeJson: '{}',
            createdBy:
              (connection.link?.connectedBy as string | null) ??
              (connection.metaLink?.connectedBy as string | null) ??
              'system',
            ...common,
          },
        });
        localByExternal.set(pc.externalCampaignId, row);
        imported += 1;
      }
    }

    let metricRows = 0;
    for (const row of insightRows) {
      const local = localByExternal.get(row.externalCampaignId);
      if (!local) continue;
      const data = {
        impressions: row.impressions,
        reach: row.reach,
        clicks: row.clicks,
        spend: row.spend,
        conversions: row.conversions,
        revenue: row.revenue,
      };
      await prisma.adMetricDaily.upsert({
        where: {
          adCampaignId_date_source: {
            adCampaignId: local.id,
            date: new Date(`${row.date}T00:00:00.000Z`),
            source: 'platform',
          },
        },
        create: {
          id: newId(),
          tenantId,
          adCampaignId: local.id,
          date: new Date(`${row.date}T00:00:00.000Z`),
          source: 'platform',
          ...data,
        },
        update: data,
      });
      metricRows += 1;
    }

    const alerts = await checkAdCampaignAlerts(
      prisma,
      tenantId,
      [...localByExternal.values()],
      now,
    );
    await recordSyncState(prisma, tenantId, brandId, platform, {
      lastSyncAt: now,
      lastError: null,
    });
    return { ok: true, platform, imported, updated, metricRows, alerts, days };
  } catch (err) {
    const code = err instanceof AdsProviderError ? err.code : 'PROVIDER_ERROR';
    const message = String((err as Error)?.message ?? err).slice(0, 300);
    await recordSyncState(prisma, tenantId, brandId, platform, {
      lastError: message,
      ...(code === 'PROVIDER_AUTH_FAILED' ? { status: 'NEEDS_RECONNECT' } : {}),
    });
    return {
      ok: false,
      reason: code === 'PROVIDER_NOT_CONFIGURED' ? 'provider_not_configured' : 'provider_error',
      code,
      message,
    };
  }
}

/**
 * Spend-cap / ended alerts for the given campaigns. Stable dedupe keys make
 * each alert fire once per recipient. Returns notifications created.
 */
export async function checkAdCampaignAlerts(
  prisma: AdsSyncPrisma,
  tenantId: string,
  campaigns: Row[],
  now: Date = new Date(),
): Promise<number> {
  if (!campaigns.length) return 0;
  const managers = await prisma.membership
    .findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        grants: { some: { revokedAt: null, capabilityCode: { in: ['ads.manage', 'tenant.manage'] } } },
      },
      select: { userId: true },
    })
    .catch(() => [] as Row[]);
  const managerIds = managers.map((m) => m.userId as string).filter(Boolean);

  let created = 0;
  for (const campaign of campaigns) {
    const types: string[] = [];
    const budgetTotal = Number(campaign.budgetTotal ?? 0);
    if (budgetTotal > 0 && prisma.adMetricDaily.aggregate) {
      const agg = await prisma.adMetricDaily
        .aggregate({
          where: { adCampaignId: campaign.id, source: 'platform' },
          _sum: { spend: true },
        })
        .catch(() => null);
      const spend = Number((agg?._sum as Row | undefined)?.spend ?? 0);
      if (spend >= budgetTotal) types.push('ads.spend_cap_reached');
    }
    const endDate = campaign.endDate as Date | undefined;
    if (
      endDate &&
      dateOnly(new Date(endDate)) < dateOnly(now) &&
      campaign.status !== 'completed' &&
      campaign.status !== 'archived'
    ) {
      types.push('ads.campaign_ended');
      await prisma.adCampaign
        .update({ where: { id: campaign.id }, data: { status: 'completed' } })
        .catch(() => undefined);
    }
    if (!types.length) continue;
    const recipients = [
      ...new Set(
        [campaign.createdBy as string, ...managerIds].filter((id) => id && id !== 'system'),
      ),
    ];
    if (!recipients.length) continue;
    for (const type of types) {
      const res = await prisma.notification
        .createMany({
          data: recipients.map((userId) => ({
            id: newId(),
            tenantId,
            recipientUserId: userId,
            type,
            objectType: 'AdCampaign',
            objectId: campaign.id,
            deepLinkPath: `/app/ads?campaign=${encodeURIComponent(String(campaign.id))}`,
            dedupeKey: `${type}:${campaign.id}:${userId}`,
          })),
          skipDuplicates: true,
        })
        .catch(() => ({ count: 0 }));
      created += res.count;
    }
  }
  return created;
}

export function isAdsPlatform(value: unknown): value is AdPlatform {
  return isAdPlatform(value);
}
