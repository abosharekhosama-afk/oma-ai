import {
  CLUSTER_LIMITS,
  clusterListeningHits,
  newId,
  type ClusterExample,
  type ClusterKind,
  type ClusterTrend,
  type TopicCluster,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

const DAY_MS = 86_400_000;
const MAX_HITS = 2000;

/** Current week needs this many clusters (or mentions) to take over from the last full week. */
export const CURRENT_WEEK_MIN_CLUSTERS = 3;
export const CURRENT_WEEK_MIN_MENTIONS = 15;

export type StoredListeningCluster = {
  key: string;
  kind: ClusterKind;
  label: string;
  labelSource: 'RULE' | 'AI';
  terms: string[];
  mentions: number;
  prevMentions: number;
  trend: ClusterTrend;
  trendPct: number | null;
  sentiment: { positive: number; neutral: number; negative: number };
  engagement: number;
  examples: ClusterExample[];
};

export type BrandListeningClusters = {
  weekStart: string;
  /** True when this is the (partial) current week; false when it is the last full week. */
  currentWeek: boolean;
  mentions: number;
  prevMentions: number;
  computedAt: string;
  clusters: StoredListeningCluster[];
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function listFromJson(raw: string | null | undefined): string[] {
  const v = parseJson<unknown>(raw, []);
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
}

/**
 * Computes (or refreshes) the weekly clusters of one brand: the week's mentions against the same
 * span of the previous week. Replaces the run's rows in one transaction, keeps AI labels of
 * clusters that are still present, and writes the run row even when nothing clustered (it is the
 * worker's catch-up marker). No AI here.
 */
export async function computeListeningTopicsForBrand(input: {
  tenantId: string;
  brandId: string;
  weekStart: Date;
  now?: Date;
}): Promise<{ runId: string; mentions: number; prevMentions: number; clusters: number }> {
  const prisma = getPrisma();
  const now = input.now ?? new Date();
  const weekEnd = new Date(input.weekStart.getTime() + 7 * DAY_MS);
  const to = new Date(Math.min(weekEnd.getTime(), now.getTime()));
  const elapsed = Math.max(DAY_MS, to.getTime() - input.weekStart.getTime());
  const prevStart = new Date(input.weekStart.getTime() - 7 * DAY_MS);
  const prevEnd = new Date(Math.min(input.weekStart.getTime(), prevStart.getTime() + elapsed));
  const select = {
    id: true,
    content: true,
    sentiment: true,
    platform: true,
    likeCount: true,
    commentCount: true,
    shareCount: true,
    capturedAt: true,
  } as const;
  const base = {
    tenantId: input.tenantId,
    isHidden: false,
    isExcluded: false,
    rule: { brandId: input.brandId },
  };
  const [current, previous, rules, brand, existing] = await Promise.all([
    prisma.listeningHit.findMany({
      where: { ...base, capturedAt: { gte: input.weekStart, lt: to } },
      orderBy: { capturedAt: 'desc' },
      take: MAX_HITS,
      select,
    }),
    prisma.listeningHit.findMany({
      where: { ...base, capturedAt: { gte: prevStart, lt: prevEnd } },
      orderBy: { capturedAt: 'desc' },
      take: MAX_HITS,
      select,
    }),
    prisma.listeningRule.findMany({
      where: { tenantId: input.tenantId, brandId: input.brandId },
      select: { keywordsJson: true, hashtagsJson: true },
      take: 100,
    }),
    prisma.brandWorkspace.findFirst({
      where: { id: input.brandId, tenantId: input.tenantId },
      select: { name: true },
    }),
    prisma.listeningTopicRun.findUnique({
      where: {
        tenantId_brandId_weekStart: {
          tenantId: input.tenantId,
          brandId: input.brandId,
          weekStart: input.weekStart,
        },
      },
      select: {
        id: true,
        clusters: { select: { clusterKey: true, label: true, labelSource: true } },
      },
    }),
  ]);
  const excludeTerms = [
    brand?.name ?? '',
    ...rules.flatMap((r) => [...listFromJson(r.keywordsJson), ...listFromJson(r.hashtagsJson)]),
  ].filter(Boolean);
  const clusters = clusterListeningHits(current, previous, { excludeTerms });
  const aiLabels = new Map(
    (existing?.clusters ?? [])
      .filter((c) => c.labelSource === 'AI')
      .map((c) => [c.clusterKey, c.label] as const),
  );
  const runId = existing?.id ?? newId();
  const rows = clusters.map((c: TopicCluster, i) => ({
    id: newId(),
    runId,
    tenantId: input.tenantId,
    brandId: input.brandId,
    weekStart: input.weekStart,
    kind: c.kind,
    clusterKey: c.key,
    label: aiLabels.get(c.key) ?? c.label,
    labelSource: aiLabels.has(c.key) ? 'AI' : 'RULE',
    termsJson: JSON.stringify(c.terms),
    mentions: c.mentions,
    prevMentions: c.prevMentions,
    trend: c.trend,
    trendPct: c.trendPct,
    positive: c.sentiment.positive,
    neutral: c.sentiment.neutral,
    negative: c.sentiment.negative,
    engagement: Math.round(c.engagement),
    examplesJson: JSON.stringify(c.examples),
    rank: i,
  }));
  await prisma.$transaction(async (tx) => {
    await tx.listeningTopicRun.upsert({
      where: {
        tenantId_brandId_weekStart: {
          tenantId: input.tenantId,
          brandId: input.brandId,
          weekStart: input.weekStart,
        },
      },
      create: {
        id: runId,
        tenantId: input.tenantId,
        brandId: input.brandId,
        weekStart: input.weekStart,
        mentions: current.length,
        prevMentions: previous.length,
        clusterCount: rows.length,
      },
      update: {
        mentions: current.length,
        prevMentions: previous.length,
        clusterCount: rows.length,
        computedAt: now,
      },
    });
    await tx.listeningTopicCluster.deleteMany({ where: { runId } });
    if (rows.length) await tx.listeningTopicCluster.createMany({ data: rows });
  });
  return { runId, mentions: current.length, prevMentions: previous.length, clusters: rows.length };
}

type ClusterRow = {
  clusterKey: string;
  kind: string;
  label: string;
  labelSource: string;
  termsJson: string;
  mentions: number;
  prevMentions: number;
  trend: string;
  trendPct: number | null;
  positive: number;
  neutral: number;
  negative: number;
  engagement: number;
  examplesJson: string;
};

export function storedClusterFromRow(r: ClusterRow): StoredListeningCluster {
  return {
    key: r.clusterKey,
    kind: (['TOPIC', 'QUESTION', 'COMPLAINT'].includes(r.kind) ? r.kind : 'TOPIC') as ClusterKind,
    label: r.label,
    labelSource: r.labelSource === 'AI' ? 'AI' : 'RULE',
    terms: listFromJson(r.termsJson),
    mentions: r.mentions,
    prevMentions: r.prevMentions,
    trend: (['new', 'up', 'down', 'flat'].includes(r.trend) ? r.trend : 'flat') as ClusterTrend,
    trendPct: r.trendPct,
    sentiment: { positive: r.positive, neutral: r.neutral, negative: r.negative },
    engagement: r.engagement,
    examples: parseJson<ClusterExample[]>(r.examplesJson, []).slice(0, 3),
  };
}

/**
 * The brand's most useful weekly clusters: this week's when it has enough signal, otherwise the
 * last run that has clusters (≤ 3 weeks old). Never throws; null when nothing was clustered.
 */
export async function loadBrandListeningClusters(
  tenantId: string,
  brandId: string,
  now: Date = new Date(),
): Promise<BrandListeningClusters | null> {
  try {
    const since = new Date(now.getTime() - 21 * DAY_MS);
    const runs = await getPrisma().listeningTopicRun.findMany({
      where: { tenantId, brandId, weekStart: { gte: since }, clusterCount: { gt: 0 } },
      orderBy: { weekStart: 'desc' },
      take: 3,
      include: { clusters: { orderBy: { rank: 'asc' } } },
    });
    if (!runs.length) return null;
    const currentStart = weekStartOf(now).getTime();
    const usable = (r: (typeof runs)[number]) =>
      r.weekStart.getTime() !== currentStart ||
      r.clusterCount >= CURRENT_WEEK_MIN_CLUSTERS ||
      r.mentions >= CURRENT_WEEK_MIN_MENTIONS;
    const run = runs.find(usable) ?? runs[0]!;
    return {
      weekStart: run.weekStart.toISOString().slice(0, 10),
      currentWeek: run.weekStart.getTime() === currentStart,
      mentions: run.mentions,
      prevMentions: run.prevMentions,
      computedAt: run.computedAt.toISOString(),
      clusters: run.clusters.map(storedClusterFromRow),
    };
  } catch {
    return null;
  }
}

function weekStartOf(d: Date): Date {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

export const LISTENING_CLUSTER_LIMITS = CLUSTER_LIMITS;
