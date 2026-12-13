import {
  getCachedListeningSentiments,
  getPrisma,
  listeningTextHash,
  putCachedListeningSentiments,
  reserveListeningAiAllowance,
} from '@oma/db';
import { SENTIMENT_AI_MIN_CONFIDENCE } from '@oma/domain';
import {
  SENTIMENT_BATCH_MAX,
  buildSentimentBatchPrompt,
  parseSentimentBatch,
  sentimentBatchSchema,
  type SentimentBatchResult,
} from '@oma/ai';
import { listeningAiAvailable, runListeningAi, type ListeningAiResult } from './ai-structured';

type Label = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';

/**
 * AI sentiment for unclear listening mentions (worker tick).
 *
 * Only NEW mentions are considered: rows the lexicon classified with a low confidence in the last
 * 48 hours (older rows have no confidence recorded, so nothing is ever back-filled). Identical
 * texts are answered from a per-tenant hash cache, the rest are sent in batches, capped per brand
 * per UTC day. Nothing runs when AI is not configured.
 *
 * Env:
 * - LISTENING_AI_SENTIMENT=false disables it (default on, still needs live AI).
 * - LISTENING_AI_SENTIMENT_DAILY_CAP (0–500, default 40): mentions per brand per day.
 * - LISTENING_AI_SENTIMENT_BATCH (1–25, default 20): mentions per model call.
 * - LISTENING_AI_SENTIMENT_MIN_CONFIDENCE (0.1–0.9, default 0.5): below this goes to AI.
 * - LISTENING_AI_SENTIMENT_BRANDS_PER_TICK (1–100, default 20).
 */
export function listeningAiSentimentEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.LISTENING_AI_SENTIMENT ?? 'true').trim().toLowerCase();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && raw !== undefined && raw !== ''
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
}
function numEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && raw !== undefined && raw !== ''
    ? Math.min(max, Math.max(min, n))
    : fallback;
}

const scoreOf = (label: Label, confidence: number) =>
  label === 'POSITIVE' ? 0.7 * confidence : label === 'NEGATIVE' ? -0.7 * confidence : 0;

export type SentimentAiTickResult = {
  skipped: boolean;
  reason?: string;
  candidates: number;
  fromCache: number;
  sentToAi: number;
  relabelled: number;
  capped: number;
  failedBatches: number;
};

export type SentimentAiDeps = {
  available?: () => boolean;
  run?: typeof runListeningAi;
};

type Candidate = {
  id: string;
  tenantId: string;
  brandId: string;
  content: string;
  isHighPriority: boolean;
};

export async function runListeningSentimentAiTick(
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  deps: SentimentAiDeps = {},
): Promise<SentimentAiTickResult> {
  const empty = (reason: string): SentimentAiTickResult => ({
    skipped: true,
    reason,
    candidates: 0,
    fromCache: 0,
    sentToAi: 0,
    relabelled: 0,
    capped: 0,
    failedBatches: 0,
  });
  if (!listeningAiSentimentEnabled(env)) return empty('disabled');
  if (!(deps.available ?? (() => listeningAiAvailable(env)))()) return empty('ai_not_configured');
  const run = deps.run ?? runListeningAi;
  const dailyCap = intEnv(env.LISTENING_AI_SENTIMENT_DAILY_CAP, 40, 0, 500);
  const batchSize = intEnv(env.LISTENING_AI_SENTIMENT_BATCH, 20, 1, SENTIMENT_BATCH_MAX);
  const minConfidence = numEnv(
    env.LISTENING_AI_SENTIMENT_MIN_CONFIDENCE,
    SENTIMENT_AI_MIN_CONFIDENCE,
    0.1,
    0.9,
  );
  const maxBrands = intEnv(env.LISTENING_AI_SENTIMENT_BRANDS_PER_TICK, 20, 1, 100);
  if (dailyCap === 0) return empty('cap_zero');

  const prisma = getPrisma();
  const rows = await prisma.listeningHit.findMany({
    where: {
      sentimentSource: 'LEXICON',
      sentimentConfidence: { lt: minConfidence },
      sentimentLocked: false,
      isHidden: false,
      isExcluded: false,
      ruleId: { not: null },
      capturedAt: { gte: new Date(now.getTime() - 48 * 3_600_000) },
    },
    orderBy: { capturedAt: 'desc' },
    take: 600,
    select: {
      id: true,
      tenantId: true,
      content: true,
      isHighPriority: true,
      rule: { select: { brandId: true } },
    },
  });
  const result: SentimentAiTickResult = {
    skipped: false,
    candidates: rows.length,
    fromCache: 0,
    sentToAi: 0,
    relabelled: 0,
    capped: 0,
    failedBatches: 0,
  };
  const groups = new Map<string, Candidate[]>();
  for (const r of rows) {
    const brandId = r.rule?.brandId;
    if (!brandId || !r.content.trim()) continue;
    const key = r.tenantId + ':' + brandId;
    const list = groups.get(key) ?? [];
    list.push({
      id: r.id,
      tenantId: r.tenantId,
      brandId,
      content: r.content,
      isHighPriority: r.isHighPriority,
    });
    groups.set(key, list);
  }

  const apply = async (hits: Candidate[], label: Label, confidence: number) => {
    for (const hit of hits) {
      await prisma.listeningHit.updateMany({
        where: { id: hit.id, sentimentLocked: false },
        data: {
          sentiment: label,
          sentimentScore: scoreOf(label, confidence),
          sentimentConfidence: confidence,
          sentimentSource: 'AI',
          ...(label === 'NEGATIVE' && !hit.isHighPriority ? { isHighPriority: true } : {}),
        },
      });
      result.relabelled += 1;
    }
  };

  for (const [, list] of [...groups.entries()].slice(0, maxBrands)) {
    const { tenantId, brandId } = list[0]!;
    // Identical texts share one answer.
    const byHash = new Map<string, Candidate[]>();
    for (const c of list) {
      const h = listeningTextHash(c.content);
      const arr = byHash.get(h) ?? [];
      arr.push(c);
      byHash.set(h, arr);
    }
    const cached = await getCachedListeningSentiments(tenantId, [...byHash.keys()]).catch(
      () => new Map(),
    );
    const misses: Array<{ hash: string; text: string; hits: Candidate[] }> = [];
    for (const [hash, hits] of byHash) {
      const hit = cached.get(hash);
      if (hit) {
        await apply(hits, hit.label, 0.8);
        result.fromCache += hits.length;
      } else misses.push({ hash, text: hits[0]!.content, hits });
    }
    if (!misses.length) continue;
    const granted = await reserveListeningAiAllowance({
      tenantId,
      brandId,
      kind: 'sentiment',
      want: misses.length,
      dailyCap,
      now,
    });
    result.capped += misses.length - granted;
    const batchMisses = misses.slice(0, granted);
    for (let i = 0; i < batchMisses.length; i += batchSize) {
      const chunk = batchMisses.slice(i, i + batchSize);
      const items = chunk.map((m, k) => ({ id: String(k + 1), text: m.text }));
      const prompt = buildSentimentBatchPrompt({ items });
      const res: ListeningAiResult<SentimentBatchResult[]> = await run({
        tenantId,
        brandId,
        sourceEntityType: 'listening_sentiment',
        sourceEntityId: brandId,
        prompt,
        schema: sentimentBatchSchema(),
        parse: (raw) =>
          parseSentimentBatch(
            raw,
            items.map((x) => x.id),
          ),
        maxOutputTokens: 80 + items.length * 30,
      });
      result.sentToAi += chunk.length;
      if (!res.ok) {
        result.failedBatches += 1;
        // Not configured / plan / budget: nothing more to try for this brand today.
        if (res.reason !== 'PROVIDER_ERROR' && res.reason !== 'SCHEMA_INVALID') break;
        continue;
      }
      const cacheRows: Array<{ textHash: string; label: Label; score: number }> = [];
      for (const r of res.value) {
        const m = chunk[Number(r.id) - 1];
        if (!m) continue;
        await apply(m.hits, r.label, r.confidence);
        cacheRows.push({ textHash: m.hash, label: r.label, score: scoreOf(r.label, r.confidence) });
      }
      await putCachedListeningSentiments(tenantId, cacheRows).catch(() => undefined);
    }
  }
  return result;
}
