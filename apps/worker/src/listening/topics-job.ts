import { computeListeningTopicsForBrand, getPrisma, reserveListeningAiAllowance } from '@oma/db';
import { weekStartUtc } from '@oma/domain';
import {
  buildClusterLabelPrompt,
  clusterLabelSchema,
  parseClusterLabels,
  type ClusterLabelInput,
  type ClusterLabelResult,
} from '@oma/ai';
import { listeningAiAvailable, runListeningAi } from './ai-structured';

const DAY_MS = 86_400_000;

/**
 * Weekly topic / audience-question / complaint clustering per brand (worker tick).
 *
 * State lives in ListeningTopicRun, so the job catches up on its own after downtime or a deploy:
 * every tick (first one a few minutes after boot, then every 6 h) finds brands whose
 *  - last full week was never computed, or was computed before that week ended (finalised now), or
 *  - current week has no run yet or a run older than the refresh interval,
 * and computes them, oldest first. No AI is needed; when AI is live the top rule-labelled topic /
 * complaint clusters get a short AI label, capped per brand per UTC day.
 *
 * Env:
 * - LISTENING_TOPICS_JOB=false disables the job (default on).
 * - LISTENING_TOPICS_BATCH (1–200, default 25): brand-weeks per tick.
 * - LISTENING_TOPICS_REFRESH_HOURS (6–168, default 24): refresh interval for the current week.
 * - LISTENING_AI_LABELS=false disables AI labelling (default on, still needs live AI).
 * - LISTENING_AI_LABELS_DAILY_CAP (0–50, default 8): clusters labelled per brand per day.
 */
export function listeningTopicsJobEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.LISTENING_TOPICS_JOB ?? 'true').trim().toLowerCase();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && raw !== undefined && raw !== ''
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
}

export type TopicsDue = {
  tenantId: string;
  brandId: string;
  weekStart: Date;
  reason: 'missing' | 'finalize' | 'refresh';
};

/** Which (brand, week) pairs need computing now. Pure so the catch-up rules are testable. */
export function topicsDue(input: {
  brands: ReadonlyArray<{ tenantId: string; brandId: string }>;
  runs: ReadonlyArray<{ tenantId: string; brandId: string; weekStart: Date; computedAt: Date }>;
  now: Date;
  refreshMs: number;
}): TopicsDue[] {
  const current = weekStartUtc(input.now);
  const last = new Date(current.getTime() - 7 * DAY_MS);
  const runOf = new Map(
    input.runs.map((r) => [r.tenantId + ':' + r.brandId + ':' + r.weekStart.getTime(), r] as const),
  );
  const due: TopicsDue[] = [];
  for (const b of input.brands) {
    const lastRun = runOf.get(b.tenantId + ':' + b.brandId + ':' + last.getTime());
    if (!lastRun) due.push({ ...b, weekStart: last, reason: 'missing' });
    else if (lastRun.computedAt.getTime() < current.getTime()) {
      due.push({ ...b, weekStart: last, reason: 'finalize' });
    }
    const curRun = runOf.get(b.tenantId + ':' + b.brandId + ':' + current.getTime());
    if (!curRun) due.push({ ...b, weekStart: current, reason: 'missing' });
    else if (input.now.getTime() - curRun.computedAt.getTime() >= input.refreshMs) {
      due.push({ ...b, weekStart: current, reason: 'refresh' });
    }
  }
  // Oldest week first (finish last week before refreshing this one), then a stable order.
  return due.sort(
    (a, b) =>
      a.weekStart.getTime() - b.weekStart.getTime() ||
      a.tenantId.localeCompare(b.tenantId) ||
      a.brandId.localeCompare(b.brandId),
  );
}

export type TopicsTickResult = {
  skipped: boolean;
  due: number;
  computed: number;
  failed: number;
  labelled: number;
};

export type TopicsDeps = {
  aiAvailable?: () => boolean;
  runAi?: typeof runListeningAi;
};

async function labelTopClusters(
  tenantId: string,
  brandId: string,
  runId: string,
  now: Date,
  env: NodeJS.ProcessEnv,
  deps: TopicsDeps,
): Promise<number> {
  const flag = (env.LISTENING_AI_LABELS ?? 'true').trim().toLowerCase();
  if (flag === 'false' || flag === '0' || flag === 'off') return 0;
  if (!(deps.aiAvailable ?? (() => listeningAiAvailable(env)))()) return 0;
  const cap = intEnv(env.LISTENING_AI_LABELS_DAILY_CAP, 8, 0, 50);
  if (cap === 0) return 0;
  const prisma = getPrisma();
  const rows = await prisma.listeningTopicCluster.findMany({
    where: {
      runId,
      kind: { in: ['TOPIC', 'COMPLAINT'] },
      labelSource: 'RULE',
      mentions: { gte: 3 },
    },
    orderBy: { rank: 'asc' },
    take: 12,
    select: { id: true, clusterKey: true, kind: true, termsJson: true, examplesJson: true },
  });
  if (!rows.length) return 0;
  const granted = await reserveListeningAiAllowance({
    tenantId,
    brandId,
    kind: 'labels',
    want: Math.min(rows.length, 6),
    dailyCap: cap,
    now,
  });
  if (granted <= 0) return 0;
  const chosen = rows.slice(0, granted);
  const parseJson = <T>(raw: string, fallback: T): T => {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };
  const inputs: ClusterLabelInput[] = chosen.map((r) => ({
    key: r.clusterKey,
    kind: r.kind === 'COMPLAINT' ? 'COMPLAINT' : 'TOPIC',
    keywords: parseJson<string[]>(r.termsJson, []),
    examples: parseJson<Array<{ text?: string }>>(r.examplesJson, [])
      .map((e) => String(e.text ?? ''))
      .filter(Boolean),
  }));
  const prompt = buildClusterLabelPrompt({ clusters: inputs });
  const res = await (deps.runAi ?? runListeningAi)<ClusterLabelResult[]>({
    tenantId,
    brandId,
    sourceEntityType: 'listening_clusters',
    sourceEntityId: runId,
    prompt,
    schema: clusterLabelSchema(),
    parse: (raw) =>
      parseClusterLabels(
        raw,
        inputs.map((i) => i.key),
      ),
    maxOutputTokens: 300,
  });
  if (!res.ok) return 0;
  let n = 0;
  for (const l of res.value) {
    const row = chosen.find((r) => r.clusterKey === l.key);
    if (!row) continue;
    await prisma.listeningTopicCluster.update({
      where: { id: row.id },
      data: { label: l.label, labelSource: 'AI' },
    });
    n += 1;
  }
  return n;
}

export async function runListeningTopicsTick(
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  deps: TopicsDeps = {},
): Promise<TopicsTickResult> {
  if (!listeningTopicsJobEnabled(env))
    return { skipped: true, due: 0, computed: 0, failed: 0, labelled: 0 };
  const batch = intEnv(env.LISTENING_TOPICS_BATCH, 25, 1, 200);
  const refreshMs = intEnv(env.LISTENING_TOPICS_REFRESH_HOURS, 24, 6, 168) * 3_600_000;
  const prisma = getPrisma();
  const rules = await prisma.listeningRule.findMany({
    where: { brandId: { not: null } },
    distinct: ['tenantId', 'brandId'],
    select: { tenantId: true, brandId: true },
    take: 2000,
  });
  const candidates = rules.filter((r): r is { tenantId: string; brandId: string } =>
    Boolean(r.brandId),
  );
  if (!candidates.length) return { skipped: false, due: 0, computed: 0, failed: 0, labelled: 0 };
  const brandIds = [...new Set(candidates.map((c) => c.brandId))];
  const current = weekStartUtc(now);
  const last = new Date(current.getTime() - 7 * DAY_MS);
  const [live, runs] = await Promise.all([
    prisma.brandWorkspace.findMany({
      where: { id: { in: brandIds }, archivedAt: null, deletedAt: null },
      select: { id: true },
    }),
    prisma.listeningTopicRun.findMany({
      where: { brandId: { in: brandIds }, weekStart: { in: [last, current] } },
      select: { tenantId: true, brandId: true, weekStart: true, computedAt: true },
    }),
  ]);
  const liveSet = new Set(live.map((b) => b.id));
  const due = topicsDue({
    brands: candidates.filter((c) => liveSet.has(c.brandId)),
    runs,
    now,
    refreshMs,
  });
  const result: TopicsTickResult = {
    skipped: false,
    due: due.length,
    computed: 0,
    failed: 0,
    labelled: 0,
  };
  for (const item of due.slice(0, batch)) {
    try {
      const res = await computeListeningTopicsForBrand({
        tenantId: item.tenantId,
        brandId: item.brandId,
        weekStart: item.weekStart,
        now,
      });
      result.computed += 1;
      if (res.clusters > 0) {
        result.labelled += await labelTopClusters(
          item.tenantId,
          item.brandId,
          res.runId,
          now,
          env,
          deps,
        ).catch(() => 0);
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
