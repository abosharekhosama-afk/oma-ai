import { createHash } from 'node:crypto';
import { newId, textKey } from '@oma/domain';
import { getPrisma } from './prisma.service';

type Label = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';

/** Cache key of a mention: sha256 of its normalized words (so spacing/diacritics/case do not matter). */
export function listeningTextHash(text: string): string {
  return createHash('sha256')
    .update(textKey(text) || text.trim().toLowerCase())
    .digest('hex');
}

export const utcDay = (now: Date = new Date()) => now.toISOString().slice(0, 10);

/**
 * Reserves up to `want` units of today's per-brand AI allowance (kind "sentiment" counts
 * mentions, "labels" counts clusters). Returns how many were granted (0 when the cap is hit).
 */
export async function reserveListeningAiAllowance(input: {
  tenantId: string;
  brandId: string;
  kind: 'sentiment' | 'labels';
  want: number;
  dailyCap: number;
  now?: Date;
}): Promise<number> {
  if (input.want <= 0 || input.dailyCap <= 0) return 0;
  const prisma = getPrisma();
  const day = utcDay(input.now);
  const key = {
    tenantId_brandId_day_kind: {
      tenantId: input.tenantId,
      brandId: input.brandId,
      day,
      kind: input.kind,
    },
  };
  const row = await prisma.listeningAiUsage.findUnique({ where: key });
  const remaining = Math.max(0, input.dailyCap - (row?.mentions ?? 0));
  const grant = Math.min(input.want, remaining);
  if (grant <= 0) return 0;
  await prisma.listeningAiUsage.upsert({
    where: key,
    create: {
      id: newId(),
      tenantId: input.tenantId,
      brandId: input.brandId,
      day,
      kind: input.kind,
      mentions: grant,
      calls: 1,
    },
    update: { mentions: { increment: grant }, calls: { increment: 1 } },
  });
  return grant;
}

/** Cached AI labels by text hash (tenant-scoped). */
export async function getCachedListeningSentiments(
  tenantId: string,
  hashes: readonly string[],
): Promise<Map<string, { label: Label; score: number }>> {
  if (!hashes.length) return new Map();
  const rows = await getPrisma().listeningSentimentCache.findMany({
    where: { tenantId, textHash: { in: [...hashes] } },
    select: { textHash: true, label: true, score: true },
  });
  return new Map(rows.map((r) => [r.textHash, { label: r.label as Label, score: r.score }]));
}

export async function putCachedListeningSentiments(
  tenantId: string,
  rows: ReadonlyArray<{ textHash: string; label: Label; score: number }>,
): Promise<void> {
  if (!rows.length) return;
  await getPrisma().listeningSentimentCache.createMany({
    data: rows.map((r) => ({ id: newId(), tenantId, ...r })),
    skipDuplicates: true,
  });
}
