import { createHash } from 'node:crypto';
import { getPrisma } from './prisma.service';

/** Default cache window for identical AI requests (env AI_CACHE_TTL_SECONDS, 0 = off). */
export const DEFAULT_AI_CACHE_TTL_SECONDS = 300;

export function aiCacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_CACHE_TTL_SECONDS;
  const n = raw === undefined || raw === '' ? DEFAULT_AI_CACHE_TTL_SECONDS : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(3600, Math.round(n)) * 1000;
}

/**
 * Content-addressed key of a structured AI request: prompt text, planned model, the output
 * contract and the output-size params. Same key = same answer is acceptable inside the TTL.
 */
export function aiCacheKey(input: {
  inputHash: string;
  useCase: string;
  model: string;
  contractId?: string | null;
  schemaVersion?: string | null;
  maxOutputTokens: number;
}): string {
  return createHash('sha256')
    .update(
      [
        input.inputHash,
        input.useCase,
        input.model,
        input.contractId ?? '',
        input.schemaVersion ?? '',
        String(input.maxOutputTokens),
      ].join('\n'),
    )
    .digest('hex');
}

/** The newest succeeded run with this key inside the TTL (tenant-scoped), else null. */
export async function findCachedAiRun(
  tenantId: string,
  cacheKey: string,
  ttlMs: number,
  now: Date = new Date(),
) {
  if (ttlMs <= 0) return null;
  return getPrisma().aiRun.findFirst({
    where: {
      tenantId,
      cacheKey,
      status: 'SUCCEEDED',
      proposalJson: { not: null },
      createdAt: { gte: new Date(now.getTime() - ttlMs) },
    },
    orderBy: { createdAt: 'desc' },
  });
}
