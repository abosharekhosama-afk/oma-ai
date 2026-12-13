import {
  decideAbWinner,
  newId,
  tagPostText,
  type AbDecision,
  type AbLabel,
  type AbMode,
  type AbVariantResult,
  type ScoredPost,
} from '@oma/domain';
import { loadD7ScoredPosts } from './account-snapshots';
import { getPrisma } from './prisma.service';

const DAY_MS = 86_400_000;

export type VariantMemberRow = {
  contentId: string;
  label: AbLabel;
  title: string;
  channel: string;
  hookType: string | null;
  ctaType: string | null;
  status: string;
  scheduledAt: Date | null;
  plannedAt: Date | null;
  publishedAt: Date | null;
  score: number | null;
};

/** Creates the group row for two already-created posts and links them. */
export async function linkVariantGroup(input: {
  tenantId: string;
  brandId: string;
  mode: AbMode;
  createdBy: string;
  aiRunId?: string | null;
  a: { contentId: string; hookType: string | null };
  b: { contentId: string; hookType: string | null };
}): Promise<string> {
  const prisma = getPrisma();
  const id = newId();
  await prisma.$transaction([
    prisma.contentVariantGroup.create({
      data: {
        id,
        tenantId: input.tenantId,
        brandId: input.brandId,
        mode: input.mode,
        status: 'RUNNING',
        hookA: input.a.hookType,
        hookB: input.b.hookType,
        aiRunId: input.aiRunId ?? null,
        createdBy: input.createdBy,
      },
    }),
    prisma.contentItem.update({
      where: { id: input.a.contentId },
      data: { variantGroupId: id, variantLabel: 'A' },
    }),
    prisma.contentItem.update({
      where: { id: input.b.contentId },
      data: { variantGroupId: id, variantLabel: 'B' },
    }),
  ]);
  return id;
}

/** Members of a group with their D7 score (null until scored). */
export async function loadVariantMembers(
  tenantId: string,
  brandId: string,
  groupId: string,
  scored?: readonly ScoredPost[],
  now: Date = new Date(),
): Promise<VariantMemberRow[]> {
  const prisma = getPrisma();
  const items = await prisma.contentItem.findMany({
    where: { tenantId, variantGroupId: groupId },
    orderBy: { variantLabel: 'asc' },
    select: {
      id: true,
      titleEn: true,
      titleAr: true,
      channel: true,
      hookType: true,
      ctaType: true,
      captionEn: true,
      captionAr: true,
      status: true,
      variantLabel: true,
      scheduledAt: true,
      plannedAt: true,
      publishedAt: true,
    },
  });
  const pool =
    scored ??
    (await loadD7ScoredPosts({
      tenantId,
      brandId,
      from: new Date(now.getTime() - 120 * DAY_MS),
      to: now,
      now,
    }).catch(() => []));
  const scoreOf = new Map<string, number>();
  for (const p of pool) {
    if (p.contentItemId && p.score != null) scoreOf.set(p.contentItemId, p.score);
  }
  return items
    .filter((i) => i.variantLabel === 'A' || i.variantLabel === 'B')
    .map((i) => ({
      contentId: i.id,
      label: i.variantLabel as AbLabel,
      title: i.titleAr || i.titleEn,
      channel: i.channel,
      hookType:
        i.hookType ?? tagPostText({ captionEn: i.captionEn, captionAr: i.captionAr }).hookType,
      ctaType: i.ctaType,
      status: String(i.status),
      scheduledAt: i.scheduledAt,
      plannedAt: i.plannedAt,
      publishedAt: i.publishedAt,
      score: scoreOf.get(i.id) ?? null,
    }));
}

const toResult = (m: VariantMemberRow): AbVariantResult => ({
  contentId: m.contentId,
  label: m.label,
  hookType: m.hookType,
  channel: m.channel,
  publishedAt: m.publishedAt,
  score: m.score,
});

/**
 * Decides every RUNNING group of a brand whose results are in (or timed out). Idempotent: a
 * decided group is never touched again. Returns how many groups changed.
 */
export async function decideDueVariantGroups(input: {
  tenantId: string;
  brandId: string;
  now?: Date;
}): Promise<{ checked: number; decided: number }> {
  const now = input.now ?? new Date();
  const prisma = getPrisma();
  const groups = await prisma.contentVariantGroup.findMany({
    where: { tenantId: input.tenantId, brandId: input.brandId, status: 'RUNNING' },
    take: 200,
  });
  if (!groups.length) return { checked: 0, decided: 0 };
  const scored = await loadD7ScoredPosts({
    tenantId: input.tenantId,
    brandId: input.brandId,
    from: new Date(now.getTime() - 120 * DAY_MS),
    to: now,
    now,
  }).catch(() => []);
  let decided = 0;
  for (const g of groups) {
    const members = await loadVariantMembers(input.tenantId, input.brandId, g.id, scored, now);
    if (members.length < 2) continue;
    const decision: AbDecision = decideAbWinner(members.map(toResult), {
      now,
      createdAt: g.createdAt,
    });
    if (decision.status === 'RUNNING') continue;
    const a = members.find((m) => m.label === 'A');
    const b = members.find((m) => m.label === 'B');
    const win = members.find((m) => m.contentId === decision.winnerContentId);
    const res = await prisma.contentVariantGroup.updateMany({
      where: { id: g.id, status: 'RUNNING' },
      data: {
        status: decision.status,
        winnerContentId: decision.winnerContentId,
        winnerLabel: decision.winnerLabel,
        winnerHook: win?.hookType ?? null,
        scoreA: a?.score ?? null,
        scoreB: b?.score ?? null,
        margin: decision.margin,
        decidedAt: now,
      },
    });
    if (res.count) decided += 1;
  }
  return { checked: groups.length, decided };
}

export type VariantGroupView = {
  id: string;
  status: string;
  mode: string;
  createdAt: Date;
  decidedAt: Date | null;
  winnerContentId: string | null;
  winnerLabel: string | null;
  winnerHook: string | null;
  margin: number | null;
  members: VariantMemberRow[];
};

/** A/B tests of a brand (newest first) with their members' live scores. */
export async function listVariantGroups(input: {
  tenantId: string;
  brandId: string;
  limit?: number;
  now?: Date;
}): Promise<VariantGroupView[]> {
  const now = input.now ?? new Date();
  const groups = await getPrisma().contentVariantGroup.findMany({
    where: { tenantId: input.tenantId, brandId: input.brandId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(100, Math.max(1, input.limit ?? 30)),
  });
  if (!groups.length) return [];
  const scored = await loadD7ScoredPosts({
    tenantId: input.tenantId,
    brandId: input.brandId,
    from: new Date(now.getTime() - 180 * DAY_MS),
    to: now,
    now,
  }).catch(() => []);
  const out: VariantGroupView[] = [];
  for (const g of groups) {
    const members = await loadVariantMembers(input.tenantId, input.brandId, g.id, scored, now);
    out.push({
      id: g.id,
      status: g.status,
      mode: g.mode,
      createdAt: g.createdAt,
      decidedAt: g.decidedAt,
      winnerContentId: g.winnerContentId,
      winnerLabel: g.winnerLabel,
      winnerHook: g.winnerHook,
      margin: g.margin,
      members,
    });
  }
  return out;
}

/** The group of one post (for its analytics tab), or null. */
export async function loadVariantGroupForContent(
  tenantId: string,
  contentId: string,
  now: Date = new Date(),
): Promise<VariantGroupView | null> {
  const item = await getPrisma().contentItem.findFirst({
    where: { id: contentId, tenantId },
    select: { brandId: true, variantGroupId: true },
  });
  if (!item?.variantGroupId) return null;
  const g = await getPrisma().contentVariantGroup.findFirst({
    where: { id: item.variantGroupId, tenantId },
  });
  if (!g) return null;
  const members = await loadVariantMembers(tenantId, item.brandId, g.id, undefined, now);
  return {
    id: g.id,
    status: g.status,
    mode: g.mode,
    createdAt: g.createdAt,
    decidedAt: g.decidedAt,
    winnerContentId: g.winnerContentId,
    winnerLabel: g.winnerLabel,
    winnerHook: g.winnerHook,
    margin: g.margin,
    members,
  };
}
