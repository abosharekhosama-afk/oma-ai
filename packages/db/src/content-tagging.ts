import {
  computeHookStats,
  evidenceHooks,
  isCtaType,
  isHookType,
  tagPostText,
  type AbResultInput,
  type CtaType,
  type HookStats,
  type HookType,
  type PostTags,
} from '@oma/domain';
import { loadD7ScoredPosts } from './account-snapshots';
import { getPrisma } from './prisma.service';

const DAY_MS = 86_400_000;

/**
 * Tags one post from its captions (deterministic rules). Never throws and never overrides a
 * MANUAL tag. Called on save / publish; an AI tag is replaced when the caption changed.
 */
export async function tagContentItem(
  tenantId: string,
  contentId: string,
  opts: { captionChanged?: boolean } = {},
): Promise<PostTags | null> {
  try {
    const prisma = getPrisma();
    const row = await prisma.contentItem.findFirst({
      where: { id: contentId, tenantId },
      select: { captionEn: true, captionAr: true, hookSource: true, hookType: true },
    });
    if (!row) return null;
    if (row.hookSource === 'MANUAL') return null;
    if (row.hookSource === 'AI' && !opts.captionChanged) return null;
    const tags = tagPostText({ captionEn: row.captionEn, captionAr: row.captionAr });
    // No caption yet: leave the post untagged instead of writing OTHER / NONE.
    if (tags.language === null) return tags;
    await prisma.contentItem.update({
      where: { id: contentId },
      data: {
        hookType: tags.hookType,
        ctaType: tags.ctaType,
        hookSource: 'RULE',
        taggedAt: new Date(),
      },
    });
    return tags;
  } catch (err) {
    console.warn('[content] hook tagging failed', String(err));
    return null;
  }
}

/** Stores an AI answer for an unclear hook (only while it is still an untouched rule tag). */
export async function applyAiHookTag(
  tenantId: string,
  contentId: string,
  tag: { hookType: HookType; ctaType?: CtaType },
): Promise<boolean> {
  if (!isHookType(tag.hookType)) return false;
  const res = await getPrisma().contentItem.updateMany({
    where: { id: contentId, tenantId, hookSource: { in: ['RULE'] }, hookType: 'OTHER' },
    data: {
      hookType: tag.hookType,
      ...(tag.ctaType && isCtaType(tag.ctaType) ? { ctaType: tag.ctaType } : {}),
      hookSource: 'AI',
      taggedAt: new Date(),
    },
  });
  return res.count > 0;
}

export type TagBackfillStats = { scanned: number; tagged: number; unclear: number };

/**
 * Opt-in backfill (never runs by itself; see scripts/backfill-content-hooks.ts): tags published
 * and scheduled posts that have no tag yet, deterministic rules only, no AI. Dry-run by default.
 */
export async function backfillContentTags(opts: {
  tenantId?: string;
  limit?: number;
  apply?: boolean;
}): Promise<TagBackfillStats> {
  const prisma = getPrisma();
  const rows = await prisma.contentItem.findMany({
    where: {
      hookType: null,
      archivedAt: null,
      ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
      OR: [{ captionEn: { not: null } }, { captionAr: { not: null } }],
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(5000, Math.max(1, opts.limit ?? 500)),
    select: { id: true, captionEn: true, captionAr: true },
  });
  const stats: TagBackfillStats = { scanned: rows.length, tagged: 0, unclear: 0 };
  for (const r of rows) {
    const tags = tagPostText({ captionEn: r.captionEn, captionAr: r.captionAr });
    if (tags.language === null) continue;
    if (tags.unclear) stats.unclear += 1;
    stats.tagged += 1;
    if (opts.apply) {
      await prisma.contentItem.updateMany({
        where: { id: r.id, hookType: null },
        data: {
          hookType: tags.hookType,
          ctaType: tags.ctaType,
          hookSource: 'RULE',
          taggedAt: new Date(),
        },
      });
    }
  }
  return stats;
}

/** Decided A/B groups of a brand as hook-stat input. */
export async function loadAbResultsForStats(
  tenantId: string,
  brandId: string,
  since: Date,
): Promise<AbResultInput[]> {
  const groups = await getPrisma()
    .contentVariantGroup.findMany({
      where: { tenantId, brandId, status: 'DECIDED', decidedAt: { gte: since } },
      select: { hookA: true, hookB: true, winnerLabel: true, winnerContentId: true },
    })
    .catch(() => []);
  const ids = groups.map((g) => g.winnerContentId).filter((x): x is string => Boolean(x));
  const items = ids.length
    ? await getPrisma()
        .contentItem.findMany({
          where: { tenantId, id: { in: ids } },
          select: { id: true, channel: true },
        })
        .catch(() => [])
    : [];
  const channelOf = new Map(items.map((i) => [i.id, i.channel.toLowerCase()]));
  return groups.map((g) => {
    const winnerHook = g.winnerLabel === 'A' ? g.hookA : g.hookB;
    const loserHook = g.winnerLabel === 'A' ? g.hookB : g.hookA;
    return {
      winnerHook,
      loserHook,
      platform: g.winnerContentId ? (channelOf.get(g.winnerContentId) ?? null) : null,
    };
  });
}

/** Hook / CTA performance of a brand: D7 scores grouped by tag, per platform, plus A/B wins. */
export async function loadBrandHookStats(input: {
  tenantId: string;
  brandId: string;
  now?: Date;
  windowDays?: number;
}): Promise<HookStats> {
  const now = input.now ?? new Date();
  const from = new Date(now.getTime() - (input.windowDays ?? 90) * DAY_MS);
  const [scored, ab] = await Promise.all([
    loadD7ScoredPosts({
      tenantId: input.tenantId,
      brandId: input.brandId,
      from,
      to: now,
      now,
    }).catch(() => []),
    loadAbResultsForStats(input.tenantId, input.brandId, from),
  ]);
  return computeHookStats(scored, ab);
}

/** Compact winners for the evidence pack (null when there is no winner). */
export async function loadHookEvidence(input: {
  tenantId: string;
  brandId: string;
  now?: Date;
  windowDays?: number;
}) {
  return evidenceHooks(await loadBrandHookStats(input));
}
