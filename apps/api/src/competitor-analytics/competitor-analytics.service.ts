import { getPrisma, tenantWhere } from '@oma/db';
import { DomainError, newId } from '@oma/domain';
import { Queue } from 'bullmq';

const PLATFORMS = new Set(['FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'X', 'LINKEDIN', 'TIKTOK']);
const STATUS = new Set(['IDLE', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED']);

type AccountInput = {
  id?: string;
  platform?: string;
  handle?: string | null;
  profileUrl?: string | null;
  platformAccountId?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  isActive?: boolean;
};

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  return v ? v.slice(0, max) : undefined;
}

function accountsOf(value: unknown): AccountInput[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is AccountInput => Boolean(x && typeof x === 'object'));
}

function platform(value: unknown): string {
  const p = String(value ?? '')
    .trim()
    .toUpperCase();
  if (!PLATFORMS.has(p))
    throw new DomainError(
      'VALIDATION_FAILED',
      `Unsupported platform: ${p}`,
      400,
      'errors.validation',
    );
  return p;
}

function parseDate(value: unknown, fallback: Date): Date {
  const d = typeof value === 'string' ? new Date(value) : fallback;
  return Number.isNaN(d.getTime()) ? fallback : d;
}

function iso(d: Date | null | undefined) {
  return d?.toISOString() ?? null;
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function serialiseAccount(a: any) {
  return {
    id: a.id,
    platform: a.platform,
    handle: a.handle,
    profileUrl: a.profileUrl,
    platformAccountId: a.platformAccountId,
    displayName: a.displayName,
    avatarUrl: a.avatarUrl,
    syncStatus: a.syncStatus,
    lastSyncAt: iso(a.lastSyncAt),
    lastSyncError: a.lastSyncError,
    isActive: a.isActive,
    createdAt: iso(a.createdAt),
  };
}

export class CompetitorAnalyticsService {
  private queue() {
    return new Queue('competitor-analytics', {
      connection: {
        url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
        maxRetriesPerRequest: null,
      },
      prefix: process.env.BULLMQ_PREFIX || 'oma',
    });
  }

  async list(tenantId: string, brandId?: string) {
    const rows = await getPrisma().competitor.findMany({
      where: tenantWhere(tenantId, brandId ? { brandId } : undefined),
      include: { accounts: { orderBy: { platform: 'asc' } } },
      orderBy: { updatedAt: 'desc' },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        brandId: row.brandId,
        name: row.name,
        description: row.description,
        tags: parseJson(row.tagsJson, []),
        listeningRuleId: row.listeningRuleId,
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
        accounts: row.accounts.map(serialiseAccount),
      })),
    };
  }

  async create(tenantId: string, body: Record<string, unknown>) {
    const name = text(body.name, 160);
    if (!name)
      throw new DomainError('VALIDATION_FAILED', 'name is required', 400, 'errors.validation');
    const inputAccounts = accountsOf(body.accounts);
    if (!inputAccounts.length)
      throw new DomainError(
        'VALIDATION_FAILED',
        'at least one account is required',
        400,
        'errors.validation',
      );
    const brandId = text(body.brandId, 100);
    if (!brandId)
      throw new DomainError('VALIDATION_FAILED', 'brandId is required', 400, 'errors.validation');
    const brand = await getPrisma().brandWorkspace.findFirst({
      where: { id: brandId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
    const id = newId();
    const row = await getPrisma().competitor.create({
      data: {
        id,
        tenantId,
        workspaceId: tenantId,
        brandId,
        name,
        description: text(body.description, 500) ?? null,
        tagsJson: JSON.stringify(
          Array.isArray(body.tags) ? body.tags.map(String).slice(0, 20) : [],
        ),
        listeningRuleId: text(body.listeningRuleId, 100) ?? null,
        accounts: {
          create: inputAccounts.map((a) => ({
            id: newId(),
            platform: platform(a.platform),
            handle: text(a.handle, 160) ?? null,
            profileUrl: text(a.profileUrl, 500) ?? null,
            platformAccountId: text(a.platformAccountId, 180) ?? null,
            displayName: text(a.displayName, 200) ?? null,
            avatarUrl: text(a.avatarUrl, 1000) ?? null,
            isActive: a.isActive !== false,
          })),
        },
      },
      include: { accounts: true },
    });
    return { data: { id: row.id, accounts: row.accounts.map(serialiseAccount) } };
  }

  async update(tenantId: string, id: string, body: Record<string, unknown>) {
    const existing = await getPrisma().competitor.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!existing)
      throw new DomainError('NOT_FOUND', 'Competitor not found', 404, 'errors.not_found');
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) data.name = text(body.name, 160) || existing.name;
    if (body.description !== undefined) data.description = text(body.description, 500) ?? null;
    if (body.tags !== undefined)
      data.tagsJson = JSON.stringify(
        Array.isArray(body.tags) ? body.tags.map(String).slice(0, 20) : [],
      );
    if (body.listeningRuleId !== undefined)
      data.listeningRuleId = text(body.listeningRuleId, 100) ?? null;
    const accountInputs = accountsOf(body.accounts);
    const row = await getPrisma().competitor.update({
      where: { id },
      data: {
        ...data,
        ...(accountInputs.length
          ? {
              accounts: {
                upsert: accountInputs.map((a) => ({
                  where: { id: a.id ?? '__new__' },
                  create: {
                    id: newId(),
                    platform: platform(a.platform),
                    handle: text(a.handle, 160) ?? null,
                    profileUrl: text(a.profileUrl, 500) ?? null,
                    platformAccountId: text(a.platformAccountId, 180) ?? null,
                    displayName: text(a.displayName, 200) ?? null,
                    avatarUrl: text(a.avatarUrl, 1000) ?? null,
                    isActive: a.isActive !== false,
                  },
                  update: {
                    ...(a.platform ? { platform: platform(a.platform) } : {}),
                    ...(a.handle !== undefined ? { handle: text(a.handle, 160) ?? null } : {}),
                    ...(a.profileUrl !== undefined
                      ? { profileUrl: text(a.profileUrl, 500) ?? null }
                      : {}),
                    ...(a.platformAccountId !== undefined
                      ? { platformAccountId: text(a.platformAccountId, 180) ?? null }
                      : {}),
                    ...(a.displayName !== undefined
                      ? { displayName: text(a.displayName, 200) ?? null }
                      : {}),
                    ...(a.avatarUrl !== undefined
                      ? { avatarUrl: text(a.avatarUrl, 1000) ?? null }
                      : {}),
                    ...(a.isActive !== undefined ? { isActive: a.isActive } : {}),
                  },
                })),
              },
            }
          : {}),
      },
      include: { accounts: true },
    });
    return { data: { id: row.id, accounts: row.accounts.map(serialiseAccount) } };
  }

  async remove(tenantId: string, id: string) {
    const found = await getPrisma().competitor.findFirst({
      where: tenantWhere(tenantId, { id }),
      select: { id: true },
    });
    if (!found) throw new DomainError('NOT_FOUND', 'Competitor not found', 404, 'errors.not_found');
    await getPrisma().competitor.delete({ where: { id } });
    return { data: { id, deleted: true } };
  }

  async sync(tenantId: string, body: Record<string, unknown>) {
    const competitorId = text(body.competitorId, 100);
    const brandId = text(body.brandId, 100);
    const accountId = text(body.accountId, 100);
    const accounts = await getPrisma().competitorAccount.findMany({
      where: {
        isActive: true,
        ...(accountId ? { id: accountId } : {}),
        ...(competitorId ? { competitorId } : {}),
        competitor: { tenantId, ...(brandId ? { brandId } : {}) },
      },
      select: { id: true },
    });
    if (!accounts.length)
      throw new DomainError('NOT_FOUND', 'No active competitor accounts', 404, 'errors.not_found');
    const queue = this.queue();
    try {
      let queued = 0;
      for (const account of accounts) {
        await getPrisma().competitorAccount.update({
          where: { id: account.id },
          data: { syncStatus: 'QUEUED', lastSyncError: null },
        });
        await queue.add(
          'competitor.account.sync',
          { tenantId, accountId: account.id },
          {
            jobId: `competitor-sync-${account.id}-${Date.now()}`,
            removeOnComplete: true,
            attempts: 2,
          },
        );
        queued += 1;
      }
      return { status: 'QUEUED', queued, accounts: accounts.length };
    } catch (error) {
      await getPrisma().competitorAccount.updateMany({
        where: { id: { in: accounts.map((a) => a.id) } },
        data: { syncStatus: 'FAILED', lastSyncError: 'queue_unavailable' },
      });
      throw new DomainError(
        'CONFLICT_STATE',
        error instanceof Error ? 'queue_unavailable' : 'queue_unavailable',
        503,
        'errors.conflict_state',
      );
    } finally {
      await queue.close().catch(() => undefined);
    }
  }

  async overview(
    tenantId: string,
    query: { from?: string; to?: string; platform?: string; brandId?: string },
  ) {
    const to = parseDate(query.to, new Date());
    const from = parseDate(query.from, new Date(to.getTime() - 30 * 86400000));
    const rows = await getPrisma().competitor.findMany({
      where: tenantWhere(tenantId, query.brandId ? { brandId: query.brandId } : undefined),
      include: {
        accounts: {
          where: {
            isActive: true,
            ...(query.platform ? { platform: query.platform.toUpperCase() } : {}),
          },
          include: {
            snapshots: {
              where: { capturedAt: { lte: to } },
              orderBy: { capturedAt: 'desc' },
              take: 100,
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });
    const brandPages = await getPrisma().socialPage.findMany({
      where: {
        tenantId,
        ...(query.brandId ? { brandId: query.brandId } : {}),
        status: 'CONNECTED',
        ...(query.platform ? { network: query.platform.toUpperCase() as never } : {}),
      },
      select: { id: true, name: true, network: true, brandId: true },
    });
    const brandPosts = await getPrisma().postMetricSnapshot.findMany({
      where: {
        tenantId,
        socialPage: {
          ...(query.brandId ? { brandId: query.brandId } : {}),
          ...(query.platform ? { network: query.platform.toUpperCase() as never } : {}),
        },
        capturedAt: { gte: from, lte: to },
        excluded: false,
      },
      select: {
        likes: true,
        comments: true,
        shares: true,
        views: true,
        reach: true,
        impressions: true,
      },
    });
    const brand = {
      name: 'Your connected accounts',
      accounts: brandPages.length,
      followersCount: null,
      followersGrowthPct: null,
      postsCount: brandPosts.length,
      likesCount: sum(brandPosts.map((p) => p.likes)),
      commentsCount: sum(brandPosts.map((p) => p.comments)),
      sharesCount: sum(brandPosts.map((p) => p.shares)),
      viewsCount: sum(brandPosts.map((p) => p.views)),
      reach: sum(brandPosts.map((p) => p.reach)),
      impressions: sum(brandPosts.map((p) => p.impressions)),
      engagementRate: engagementRate(brandPosts),
    };
    const competitors = rows.flatMap((c) =>
      c.accounts.map((a) => accountOverview(c.name, a, from)),
    );
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      brand,
      competitors,
      connectedAccounts: brandPages.map((p) => ({
        id: p.id,
        name: p.name,
        platform: p.network,
        brandId: p.brandId,
      })),
      generatedAt: new Date().toISOString(),
    };
  }

  async timeseries(
    tenantId: string,
    query: { from?: string; to?: string; platform?: string; metric?: string; brandId?: string },
  ) {
    const to = parseDate(query.to, new Date());
    const from = parseDate(query.from, new Date(to.getTime() - 30 * 86400000));
    const metric = query.metric || 'followersCount';
    const allowed = [
      'followersCount',
      'postsCount',
      'likesCount',
      'commentsCount',
      'sharesCount',
      'viewsCount',
      'engagementRate',
      'reach',
      'impressions',
    ];
    if (!allowed.includes(metric))
      throw new DomainError('VALIDATION_FAILED', 'Unsupported metric', 400, 'errors.validation');
    const accounts = await getPrisma().competitorAccount.findMany({
      where: {
        isActive: true,
        competitor: { tenantId, ...(query.brandId ? { brandId: query.brandId } : {}) },
        ...(query.platform ? { platform: query.platform.toUpperCase() } : {}),
      },
      include: {
        competitor: { select: { name: true } },
        snapshots: {
          where: { capturedAt: { gte: from, lte: to } },
          orderBy: { capturedAt: 'asc' },
        },
      },
    });
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      metric,
      series: accounts.map((a) => ({
        accountId: a.id,
        competitorName: a.competitor.name,
        platform: a.platform,
        points: a.snapshots.map((s: any) => ({
          capturedAt: s.capturedAt.toISOString(),
          value: s[metric] ?? null,
        })),
      })),
    };
  }
}

function sum(values: Array<number | null | undefined>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number');
  return present.length ? present.reduce((a, b) => a + b, 0) : null;
}

function engagementRate(
  rows: Array<{ likes: number | null; comments: number | null; shares: number | null }>,
) {
  const interactions = sum(rows.flatMap((r) => [r.likes, r.comments, r.shares]));
  return interactions === null || !rows.length ? null : interactions / rows.length;
}

function accountOverview(name: string, account: any, from: Date) {
  const current = account.snapshots[0] ?? null;
  const previous =
    account.snapshots.find((snapshot: { capturedAt: Date }) => snapshot.capturedAt < from) ?? null;
  const followerGrowth =
    current?.followersCount != null && previous?.followersCount
      ? ((current.followersCount - previous.followersCount) / previous.followersCount) * 100
      : null;
  return {
    competitorName: name,
    accountId: account.id,
    platform: account.platform,
    handle: account.handle,
    displayName: account.displayName,
    profileUrl: account.profileUrl,
    syncStatus: account.syncStatus,
    lastSyncAt: iso(account.lastSyncAt),
    lastSyncError: account.lastSyncError,
    followersCount: current?.followersCount ?? null,
    followersGrowthPct: followerGrowth,
    postsCount: current?.periodPostsCount ?? current?.postsCount ?? null,
    likesCount: current?.likesCount ?? null,
    commentsCount: current?.commentsCount ?? null,
    sharesCount: current?.sharesCount ?? null,
    viewsCount: current?.viewsCount ?? null,
    engagementRate: current?.engagementRate ?? null,
    reach: current?.reach ?? null,
    impressions: current?.impressions ?? null,
    capturedAt: iso(current?.capturedAt),
    periodFrom: from.toISOString(),
  };
}

export const competitorAnalyticsService = new CompetitorAnalyticsService();
