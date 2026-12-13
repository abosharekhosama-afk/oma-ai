import {
  applySourceAttempt,
  evaluateSourceHealth,
  parseSourceDaily,
  shouldNotifySourceHealth,
  type SourceHealthEvaluation,
  type SourceHealthState,
  type SourceHealthStatus,
} from '@oma/domain';
import { newId } from '@oma/domain';
import { getPrisma } from './prisma.service';

export type SourceRun = { source: string; fetched: number; error?: string | null };

type Row = {
  firstAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
  consecutiveErrors: number;
  errorStreakSince: Date | null;
  dailyJson: string;
};

export function rowToSourceState(row: Row): SourceHealthState {
  return {
    firstAttemptAt: row.firstAttemptAt,
    lastAttemptAt: row.lastAttemptAt,
    lastSuccessAt: row.lastSuccessAt,
    lastErrorAt: row.lastErrorAt,
    lastError: row.lastError,
    consecutiveErrors: row.consecutiveErrors,
    errorStreakSince: row.errorStreakSince,
    daily: parseSourceDaily(row.dailyJson),
  };
}

/**
 * Records one poll's per-source outcome (results fetched or an error) for a rule or competitor
 * account. Best effort: never throws, so a health write can never break polling.
 */
export async function recordListeningSourceRuns(input: {
  tenantId: string;
  brandId: string | null;
  kind: 'RULE' | 'COMPETITOR_ACCOUNT';
  refId: string;
  label: string;
  runs: readonly SourceRun[];
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  const prisma = getPrisma();
  for (const run of input.runs) {
    try {
      const where = {
        tenantId_kind_refId_source: {
          tenantId: input.tenantId,
          kind: input.kind,
          refId: input.refId,
          source: run.source,
        },
      };
      const existing = await prisma.listeningSourceHealth.findUnique({ where });
      const next = applySourceAttempt(existing ? rowToSourceState(existing) : null, {
        at: now,
        fetched: run.fetched,
        error: run.error ?? null,
      });
      const evaluation = evaluateSourceHealth(next, now);
      const data = {
        brandId: input.brandId,
        label: input.label.slice(0, 120),
        firstAttemptAt: next.firstAttemptAt,
        lastAttemptAt: next.lastAttemptAt,
        lastSuccessAt: next.lastSuccessAt,
        lastErrorAt: next.lastErrorAt,
        lastError: next.lastError,
        consecutiveErrors: next.consecutiveErrors,
        errorStreakSince: next.errorStreakSince,
        dailyJson: JSON.stringify(next.daily),
        status: evaluation.status,
        ...(existing?.status !== evaluation.status ? { statusSince: now } : {}),
      };
      if (existing) await prisma.listeningSourceHealth.update({ where: { id: existing.id }, data });
      else {
        await prisma.listeningSourceHealth.create({
          data: {
            id: newId(),
            tenantId: input.tenantId,
            kind: input.kind,
            refId: input.refId,
            source: run.source,
            ...data,
            statusSince: now,
          },
        });
      }
    } catch {
      /* health tracking must never break polling */
    }
  }
}

export type SourceHealthView = {
  id: string;
  kind: string;
  refId: string;
  brandId: string | null;
  source: string;
  label: string;
  status: SourceHealthStatus;
  statusSince: Date | null;
  results7d: number;
  attempts7d: number;
  errors7d: number;
  lastSuccessAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
  lastAttemptAt: Date | null;
  lastNotifiedAt: Date | null;
};

/** Current health of the tenant's sources (optionally one brand), re-evaluated at read time. */
export async function loadListeningSourceHealth(
  tenantId: string,
  brandId: string | null | undefined,
  now: Date = new Date(),
): Promise<SourceHealthView[]> {
  try {
    const rows = await getPrisma().listeningSourceHealth.findMany({
      where: { tenantId, ...(brandId ? { OR: [{ brandId }, { brandId: null }] } : {}) },
      orderBy: [{ label: 'asc' }, { source: 'asc' }],
      take: 500,
    });
    return rows.map((r) => {
      const ev: SourceHealthEvaluation = evaluateSourceHealth(rowToSourceState(r), now);
      return {
        id: r.id,
        kind: r.kind,
        refId: r.refId,
        brandId: r.brandId,
        source: r.source,
        label: r.label,
        status: ev.status,
        statusSince: r.statusSince,
        results7d: ev.results7d,
        attempts7d: ev.attempts7d,
        errors7d: ev.errors7d,
        lastSuccessAt: r.lastSuccessAt,
        lastErrorAt: r.lastErrorAt,
        lastError: r.lastError,
        lastAttemptAt: r.lastAttemptAt,
        lastNotifiedAt: r.lastNotifiedAt,
      };
    });
  } catch {
    return [];
  }
}

export { shouldNotifySourceHealth };
