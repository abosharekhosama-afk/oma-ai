import {
  computeNormalizedScores,
  followersAt,
  selectD7Rows,
  tagPostText,
  isCtaType,
  isHookType,
  type AccountInsights,
  type PerformanceMetricRow,
  type ScoredPost,
} from '@oma/domain';
import { randomUUID } from 'node:crypto';
import { getPrisma } from './prisma.service';
import { loadBrandPerformanceRows } from './post-metric-snapshot';

const DAY_MS = 86_400_000;
/** Postgres bind-parameter safety: chunk IN lists. */
const IN_CHUNK = 1000;

export function utcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const int = (v: number | undefined) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : null;

/**
 * Phase 1: one row per account per UTC day. Re-running on the same day overwrites with fresher
 * numbers but never erases a value the new read lacks.
 */
export async function upsertAccountDailySnapshot(input: {
  tenantId: string;
  brandId: string;
  socialPageId: string;
  network: string;
  insights: AccountInsights;
  capturedAt: Date;
}): Promise<string> {
  const day = utcDayKey(input.capturedAt);
  const values = {
    followers: int(input.insights.followers),
    profileViews: int(input.insights.profileViews),
    reach: int(input.insights.reach),
    impressions: int(input.insights.impressions),
    karma: int(input.insights.karma),
  };
  const update: Record<string, number | Date> = { capturedAt: input.capturedAt };
  for (const [k, v] of Object.entries(values)) if (v != null) update[k] = v;
  await getPrisma().socialAccountDailySnapshot.upsert({
    where: { socialPageId_day: { socialPageId: input.socialPageId, day } },
    create: {
      id: randomUUID(),
      tenantId: input.tenantId,
      brandId: input.brandId,
      socialPageId: input.socialPageId,
      network: input.network.toUpperCase() as never,
      day,
      ...values,
      capturedAt: input.capturedAt,
    },
    update,
  });
  return day;
}

export type AccountSnapshotRow = {
  socialPageId: string;
  network: string;
  day: string;
  followers: number | null;
  profileViews: number | null;
  reach: number | null;
  impressions: number | null;
  karma: number | null;
};

/** Daily account snapshots for a tenant (optionally one brand) in [fromDay, toDay]. */
export async function loadAccountSnapshots(input: {
  tenantId: string;
  brandId?: string | null;
  socialPageIds?: string[];
  from: Date;
  to: Date;
}): Promise<AccountSnapshotRow[]> {
  const rows = await getPrisma().socialAccountDailySnapshot.findMany({
    where: {
      tenantId: input.tenantId,
      ...(input.brandId ? { brandId: input.brandId } : {}),
      ...(input.socialPageIds
        ? { socialPageId: { in: input.socialPageIds.slice(0, IN_CHUNK) } }
        : {}),
      day: { gte: utcDayKey(input.from), lte: utcDayKey(input.to) },
    },
    orderBy: { day: 'asc' },
    take: 20_000,
    select: {
      socialPageId: true,
      network: true,
      day: true,
      followers: true,
      profileViews: true,
      reach: true,
      impressions: true,
      karma: true,
    },
  });
  return rows.map((r) => ({ ...r, network: String(r.network).toLowerCase() }));
}

/**
 * Phase 1: published posts of a brand in [from, to], each scored from its D7 window and
 * normalized by followers at publish time and the platform/format median.
 */
export async function loadD7ScoredPosts(input: {
  tenantId: string;
  brandId: string;
  from: Date;
  to?: Date;
  now?: Date;
}): Promise<ScoredPost[]> {
  const now = input.now ?? new Date();
  const rows = await loadBrandPerformanceRows({
    tenantId: input.tenantId,
    brandId: input.brandId,
    from: input.from,
    to: input.to ?? now,
    limit: 5000,
  });
  if (!rows.length) return [];
  const prisma = getPrisma();
  const targetIds = [
    ...new Set(rows.map((r) => r.publishTargetId).filter((x): x is string => Boolean(x))),
  ];
  const d7ByTarget = new Map<string, PerformanceMetricRow>();
  for (let i = 0; i < targetIds.length; i += IN_CHUNK) {
    const chunk = targetIds.slice(i, i + IN_CHUNK);
    const hist = await prisma.postMetricHistory.findMany({
      where: { tenantId: input.tenantId, window: 'D7', publishTargetId: { in: chunk } },
      select: {
        publishTargetId: true,
        impressions: true,
        reach: true,
        likes: true,
        comments: true,
        shares: true,
        views: true,
        engagementRate: true,
      },
    });
    for (const h of hist) d7ByTarget.set(h.publishTargetId, h);
  }
  const keyed = rows.map((r) => ({
    ...r,
    id: r.publishTargetId ?? r.snapshotId ?? r.contentItemId ?? '',
  }));
  const selected = selectD7Rows({ snapshots: keyed, d7ById: d7ByTarget, now });
  if (!selected.length) return [];
  const pageIds = [...new Set(selected.map((r) => r.socialPageId).filter((x): x is string => !!x))];
  const earliest = selected.reduce(
    (m, r) => (r.publishedAt < m ? r.publishedAt : m),
    selected[0]!.publishedAt,
  );
  const snaps = pageIds.length
    ? await loadAccountSnapshots({
        tenantId: input.tenantId,
        socialPageIds: pageIds,
        from: new Date(earliest.getTime() - 14 * DAY_MS),
        to: now,
      }).catch(() => [] as AccountSnapshotRow[])
    : [];
  const byPage = new Map<string, AccountSnapshotRow[]>();
  for (const s of snaps) byPage.set(s.socialPageId, [...(byPage.get(s.socialPageId) ?? []), s]);
  const tags = await loadContentTags(
    input.tenantId,
    selected.map((r) => r.contentItemId).filter((x): x is string => Boolean(x)),
  );
  return computeNormalizedScores(
    selected.map((r) => ({
      ...r,
      ...(r.contentItemId ? (tags.get(r.contentItemId) ?? {}) : {}),
      followers: r.socialPageId
        ? followersAt(byPage.get(r.socialPageId) ?? [], r.publishedAt)
        : null,
    })),
  );
}

type ContentTags = {
  hookType: string | null;
  ctaType: string | null;
  variantGroupId: string | null;
  variantLabel: string | null;
};

/**
 * Hook / CTA tags and A/B membership of the scored posts. Posts that were never tagged (published
 * before tagging existed) are classified on the fly from their caption - read-only, nothing is
 * written - so the stats work without running the backfill.
 */
async function loadContentTags(
  tenantId: string,
  contentIds: readonly string[],
): Promise<Map<string, ContentTags>> {
  const out = new Map<string, ContentTags>();
  const ids = [...new Set(contentIds)];
  const prisma = getPrisma();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const rows = await prisma.contentItem
      .findMany({
        where: { tenantId, id: { in: ids.slice(i, i + IN_CHUNK) } },
        select: {
          id: true,
          hookType: true,
          ctaType: true,
          captionEn: true,
          captionAr: true,
          variantGroupId: true,
          variantLabel: true,
        },
      })
      .catch(() => []);
    for (const r of rows) {
      let hookType = isHookType(r.hookType) ? r.hookType : null;
      let ctaType = isCtaType(r.ctaType) ? r.ctaType : null;
      if (!hookType && !ctaType && (r.captionEn || r.captionAr)) {
        const t = tagPostText({ captionEn: r.captionEn, captionAr: r.captionAr });
        hookType = t.hookType;
        ctaType = t.ctaType;
      }
      out.set(r.id, {
        hookType,
        ctaType,
        variantGroupId: r.variantGroupId,
        variantLabel: r.variantLabel,
      });
    }
  }
  return out;
}
