import {
  newId,
  parsePostInsights,
  postMetricWindowFor,
  snapshotMetricsFromInsights,
  type PerformanceMetricRow,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

/** Denormalized attribution copied from ContentItem (content loop phase 3). */
export type PostMetricAttribution = {
  brandProductId?: string | null;
  discoveredProductId?: string | null;
  contentType?: string | null;
  channel?: string | null;
  pillarKey?: string | null;
};

const ATTRIBUTION_SELECT = {
  brandProductId: true,
  discoveredProductId: true,
  contentType: true,
  channel: true,
  pillarKey: true,
} as const;

function cleanAttribution(a: PostMetricAttribution | null | undefined) {
  return {
    brandProductId: a?.brandProductId || null,
    discoveredProductId: a?.discoveredProductId || null,
    contentType: a?.contentType ? String(a.contentType) : null,
    channel: a?.channel ? String(a.channel).toLowerCase() : null,
    pillarKey: a?.pillarKey || null,
  };
}

async function attributionFor(
  tenantId: string,
  contentItemId: string | null | undefined,
  given: PostMetricAttribution | null | undefined,
) {
  if (given) return cleanAttribution(given);
  if (!contentItemId) return cleanAttribution(null);
  try {
    const item = await getPrisma().contentItem.findFirst({
      where: { id: contentItemId, tenantId },
      select: ATTRIBUTION_SELECT,
    });
    return cleanAttribution(item);
  } catch {
    return cleanAttribution(null);
  }
}

export async function upsertPostMetricSnapshot(input: {
  tenantId: string;
  brandId: string;
  socialPageId: string;
  publishTargetId?: string | null;
  contentItemId?: string | null;
  externalPostId?: string | null;
  publishedAt: Date | null | undefined;
  insightsJson: string | null | undefined;
  source?: string;
  capturedAt?: Date;
  /** Attribution from the ContentItem; looked up by contentItemId when omitted. */
  attribution?: PostMetricAttribution | null;
}): Promise<boolean> {
  if (!input.publishedAt || Number.isNaN(input.publishedAt.getTime())) return false;
  const parsed = parsePostInsights(input.insightsJson);
  if (!parsed) return false;
  const metrics = snapshotMetricsFromInsights(parsed);
  const capturedAt = input.capturedAt ?? new Date();
  const prisma = getPrisma();
  const attribution = await attributionFor(input.tenantId, input.contentItemId, input.attribution);
  const data = {
    tenantId: input.tenantId,
    brandId: input.brandId,
    socialPageId: input.socialPageId,
    publishTargetId: input.publishTargetId || null,
    contentItemId: input.contentItemId || null,
    externalPostId: input.externalPostId || null,
    publishedAt: input.publishedAt,
    impressions: metrics.impressions,
    reach: metrics.reach,
    likes: metrics.likes,
    comments: metrics.comments,
    shares: metrics.shares,
    views: metrics.views,
    engagementRate: metrics.engagementRate,
    source: input.source ?? 'insights_json',
    capturedAt,
    ...attribution,
  };
  if (input.publishTargetId) {
    if (input.externalPostId) {
      // The historical importer may already hold this post keyed by (page, externalPostId)
      // without a target. Drop that duplicate so the post is counted once, under its target.
      await prisma.postMetricSnapshot
        .deleteMany({
          where: {
            socialPageId: input.socialPageId,
            externalPostId: input.externalPostId,
            publishTargetId: null,
          },
        })
        .catch(() => undefined);
    }
    await prisma.postMetricSnapshot.upsert({
      where: { publishTargetId: input.publishTargetId },
      create: { id: newId(), ...data, publishTargetId: input.publishTargetId },
      update: data,
    });
    await recordPostMetricHistory({
      ...data,
      publishTargetId: input.publishTargetId,
    }).catch(() => undefined);
    return true;
  }
  if (input.externalPostId) {
    await prisma.postMetricSnapshot.upsert({
      where: {
        socialPageId_externalPostId: {
          socialPageId: input.socialPageId,
          externalPostId: input.externalPostId,
        },
      },
      create: { id: newId(), ...data, externalPostId: input.externalPostId },
      update: data,
    });
    return true;
  }
  return false;
}

/**
 * Upserts the post-age window (H24 / D7 / D30) matching publishedAt → capturedAt. One row per
 * target per window: later ticks inside the same window overwrite it with fresher numbers.
 * Returns the window written, or null when the post is past the last window.
 */
export async function recordPostMetricHistory(input: {
  tenantId: string;
  brandId: string;
  socialPageId: string;
  publishTargetId: string;
  contentItemId?: string | null;
  publishedAt: Date;
  capturedAt: Date;
  brandProductId?: string | null;
  contentType?: string | null;
  channel?: string | null;
  pillarKey?: string | null;
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  engagementRate: number | null;
}): Promise<'H24' | 'D7' | 'D30' | null> {
  const window = postMetricWindowFor(input.publishedAt, input.capturedAt);
  if (!window) return null;
  const data = {
    tenantId: input.tenantId,
    brandId: input.brandId,
    socialPageId: input.socialPageId,
    contentItemId: input.contentItemId || null,
    brandProductId: input.brandProductId || null,
    contentType: input.contentType || null,
    channel: input.channel || null,
    pillarKey: input.pillarKey || null,
    capturedAt: input.capturedAt,
    impressions: input.impressions,
    reach: input.reach,
    likes: input.likes,
    comments: input.comments,
    shares: input.shares,
    views: input.views,
    engagementRate: input.engagementRate,
  };
  await getPrisma().postMetricHistory.upsert({
    where: { publishTargetId_window: { publishTargetId: input.publishTargetId, window } },
    create: { id: newId(), publishTargetId: input.publishTargetId, window, ...data },
    update: data,
  });
  return window;
}

export type BrandPerformanceRow = PerformanceMetricRow & {
  contentItemId: string | null;
  publishedAt: Date;
  /** Snapshot id (phase 1: stable post key for scoring). */
  snapshotId?: string;
  publishTargetId?: string | null;
  socialPageId?: string;
};

/**
 * Published post metrics for a brand in [from, to] with attribution. Rows captured before
 * attribution existed are filled from their ContentItem (no write-back, read-only).
 */
export async function loadBrandPerformanceRows(input: {
  tenantId: string;
  brandId: string;
  from: Date;
  to?: Date;
  limit?: number;
}): Promise<BrandPerformanceRow[]> {
  const prisma = getPrisma();
  const rows = await prisma.postMetricSnapshot.findMany({
    where: {
      tenantId: input.tenantId,
      brandId: input.brandId,
      excluded: false,
      publishedAt: { gte: input.from, ...(input.to ? { lte: input.to } : {}) },
    },
    orderBy: { publishedAt: 'desc' },
    take: Math.min(5000, Math.max(1, input.limit ?? 2000)),
    select: {
      id: true,
      publishTargetId: true,
      socialPageId: true,
      contentItemId: true,
      publishedAt: true,
      impressions: true,
      reach: true,
      likes: true,
      comments: true,
      shares: true,
      views: true,
      engagementRate: true,
      socialPage: { select: { network: true } },
      ...ATTRIBUTION_SELECT,
    },
  });
  const missing = [
    ...new Set(
      rows
        .filter((r) => r.contentItemId && (!r.contentType || !r.channel))
        .map((r) => r.contentItemId!),
    ),
  ];
  const items = missing.length
    ? await prisma.contentItem.findMany({
        where: { tenantId: input.tenantId, id: { in: missing } },
        select: { id: true, ...ATTRIBUTION_SELECT },
      })
    : [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  return rows.map((r) => {
    const item = r.contentItemId ? itemById.get(r.contentItemId) : undefined;
    const network = r.socialPage?.network ? String(r.socialPage.network).toLowerCase() : null;
    return {
      snapshotId: r.id,
      publishTargetId: r.publishTargetId,
      socialPageId: r.socialPageId,
      contentItemId: r.contentItemId,
      publishedAt: r.publishedAt,
      impressions: r.impressions,
      reach: r.reach,
      likes: r.likes,
      comments: r.comments,
      shares: r.shares,
      views: r.views,
      engagementRate: r.engagementRate,
      brandProductId: r.brandProductId ?? item?.brandProductId ?? null,
      contentType: r.contentType ?? (item?.contentType ? String(item.contentType) : null),
      channel: r.channel ?? (item?.channel ? item.channel.toLowerCase() : null) ?? network,
      pillarKey: r.pillarKey ?? item?.pillarKey ?? null,
    };
  });
}
