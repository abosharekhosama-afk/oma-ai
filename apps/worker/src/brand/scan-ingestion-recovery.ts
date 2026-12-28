import { getPrisma } from '@oma/db';
import {
  brandAiAvailabilityAfterScanComplete,
  bullIngestionJobId,
  decideScanWatchdog,
  decideStallRecovery,
  resolveScanStagePlan,
  stallGenerationJobId,
} from '@oma/domain';
import { createProfileDraftFromScan } from './profile-draft.service';
import { createLogger } from '@oma/observability';
import { Queue } from 'bullmq';
import type IORedis from 'ioredis';
import {
  buildIngestionJobData,
  type IngestionJobPayload,
} from '../processors/ingestion-job-payload';

const log = createLogger('scan-ingestion-recovery');

function parseJobConfig(payloadJson: string | null): IngestionJobPayload['config'] {
  if (!payloadJson) return undefined;
  try {
    const parsed = JSON.parse(payloadJson) as { config?: IngestionJobPayload['config'] };
    return parsed.config;
  } catch {
    return undefined;
  }
}

export async function requeueScanIngestionJob(
  connection: IORedis,
  input: {
    jobRunId: string;
    tenantId: string;
    brandId: string;
    scanAttemptId: string;
    actorUserId: string | null;
    correlationId: string | null;
    config?: IngestionJobPayload['config'];
    heartbeatAtMs?: number | null;
    stallSeconds?: number;
  },
): Promise<{ requeued: boolean; reason?: string }> {
  const prefix = process.env.BULLMQ_PREFIX || 'oma';
  const queue = new Queue('ingestion', { connection, prefix });
  try {
    const baseJobId = bullIngestionJobId(input.jobRunId);
    let jobId = baseJobId;
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'active') {
        const stallSeconds = input.stallSeconds ?? 90;
        const decision = decideStallRecovery({
          jobState: state,
          heartbeatAtMs: input.heartbeatAtMs ?? null,
          nowMs: Date.now(),
          stallSeconds,
        });
        if (decision.action !== 'force_requeue') {
          return { requeued: false, reason: 'job_active' };
        }
        const removed = await existing
          .remove()
          .then(() => true)
          .catch(() => false);
        if (!removed) jobId = stallGenerationJobId(baseJobId, Date.now(), stallSeconds);
      }
      if (state === 'waiting' || state === 'delayed' || state === 'prioritized') {
        // Never refresh progressUpdatedAt here: it is the stall heartbeat.
        // v2 refreshed it on every resume click, so the watchdog kept
        // seeing a "fresh" scan and the promised auto-finalize never fired.
        return { requeued: false, reason: 'job_already_waiting' };
      }
      await existing.remove().catch(() => undefined);
    }

    if (jobId !== baseJobId) {
      const generation = await queue.getJob(jobId);
      if (generation) {
        const generationState = await generation.getState();
        if (['waiting', 'delayed', 'prioritized', 'active'].includes(generationState)) {
          return { requeued: false, reason: 'job_already_waiting' };
        }
        await generation.remove().catch(() => undefined);
      }
    }
    await queue.add(
      'ingestion.scan.started',
      buildIngestionJobData({
        jobRunId: input.jobRunId,
        tenantId: input.tenantId,
        brandId: input.brandId,
        scanAttemptId: input.scanAttemptId,
        actorUserId: input.actorUserId,
        correlationId: input.correlationId,
        config: input.config,
      }),
      {
        jobId,
        attempts: 5,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    await getPrisma().$transaction([
      getPrisma().jobRun.updateMany({
        where: { id: input.jobRunId, status: { notIn: ['SUCCEEDED', 'CANCELLED'] } },
        data: { status: 'QUEUED', finishedAt: null, errorCode: null, errorDetail: null },
      }),
      getPrisma().scanAttempt.updateMany({
        where: {
          id: input.scanAttemptId,
          status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
          cancelRequestedAt: null,
        },
        data: {
          // Heartbeat stays at last real progress; watchdog decides from it.
          errorCode: null,
          errorDetail: null,
          finishedAt: null,
        },
      }),
    ]);

    return { requeued: true };
  } finally {
    await queue.close().catch(() => undefined);
  }
}

/**
 * Guaranteed terminal state past the hard deadline / exhausted recovery.
 * Runs from the watchdog tick (and mirrors the API resume path), so a hung
 * active job, a dead worker, or repeated resume clicks can never leave a
 * scan "crawling" forever. Whatever the fast stage already published
 * (products, preliminary profile) stays usable; status is PARTIAL when any
 * page/product landed, FAILED only when nothing did.
 */
export async function finalizeStalledScan(input: {
  scanId: string;
  jobRunId: string;
  reason: 'hard_deadline_exceeded' | 'stall_recovery_exhausted';
}): Promise<boolean> {
  const prisma = getPrisma();
  const scan = await prisma.scanAttempt.findUnique({ where: { id: input.scanId } });
  if (!scan || ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(scan.status)) return false;
  const [products, observations] = await Promise.all([
    prisma.discoveredProductService.count({ where: { scanAttemptId: scan.id } }),
    prisma.extractedObservation.count({ where: { scanAttemptId: scan.id } }),
  ]);
  const usable = scan.pagesFetched > 0 || products > 0;
  let coverage: Record<string, unknown> = {};
  try {
    coverage = scan.coverageJson ? (JSON.parse(scan.coverageJson) as Record<string, unknown>) : {};
  } catch {
    coverage = {};
  }
  const stages = (coverage.scan_stages as Record<string, unknown> | undefined) ?? {};
  coverage = {
    ...coverage,
    products_discovered: products,
    watchdog: { reason: input.reason, finalized_at: new Date().toISOString() },
    scan_stages: {
      catalog: stages.catalog ?? { state: products > 0 ? 'done' : 'partial' },
      products: stages.products ?? { state: products > 0 ? 'done' : 'partial', count: products },
      profile: stages.profile ?? { state: observations > 0 ? 'partial' : 'failed' },
      deep: { state: 'partial', detail: input.reason },
    },
  };
  const updated = await prisma.scanAttempt.updateMany({
    where: { id: scan.id, status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] } },
    data: {
      status: usable ? 'PARTIAL' : 'FAILED',
      progressPercent: 100,
      finishedAt: new Date(),
      errorCode: input.reason === 'hard_deadline_exceeded' ? 'SCAN_HARD_DEADLINE' : 'SCAN_STALLED',
      coverageJson: JSON.stringify(coverage),
    },
  });
  if (updated.count === 0) return false;
  await prisma.jobRun
    .updateMany({
      where: { id: input.jobRunId, status: { notIn: ['SUCCEEDED', 'CANCELLED'] } },
      data: {
        status: usable ? 'SUCCEEDED' : 'FAILED',
        finishedAt: new Date(),
        errorCode: usable ? null : 'SCAN_STALLED',
      },
    })
    .catch(() => undefined);
  // Preliminary profile from whatever evidence landed; never hostage to deep crawl.
  if (observations > 0 && scan.tenantId) {
    await createProfileDraftFromScan({
      tenantId: scan.tenantId,
      brandId: scan.brandId,
      scanAttemptId: scan.id,
      aiAvailability: brandAiAvailabilityAfterScanComplete(),
      coverageSnapshot: coverage,
    }).catch(() => undefined);
  }
  log.warn({ scanId: scan.id, reason: input.reason, usable }, 'watchdog finalized stalled scan');
  return true;
}

export async function tickStalledBrandScans(connection: IORedis) {
  const stallSec = Number(process.env.BRAND_SCAN_PROGRESS_STALE_SECONDS ?? 90);
  const prisma = getPrisma();
  const scans = await prisma.scanAttempt.findMany({
    where: {
      status: { in: ['QUEUED', 'CRAWLING', 'EXTRACTING'] },
      cancelRequestedAt: null,
    },
    orderBy: { progressUpdatedAt: 'asc' },
    take: 40,
  });
  const prefix = process.env.BULLMQ_PREFIX || 'oma';
  const queue = new Queue('ingestion', { connection, prefix });
  try {
    for (const scan of scans) {
      if (!scan.jobRunId) continue;
      const jobRun = await prisma.jobRun.findUnique({ where: { id: scan.jobRunId } });
      if (!jobRun) continue;
      const config = parseJobConfig(jobRun.payloadJson);
      const startedAtMs = (scan.startedAt ?? scan.progressUpdatedAt ?? new Date()).getTime();
      const plan = resolveScanStagePlan({ startedAtMs, config, env: process.env });
      let coverage: Record<string, unknown> = {};
      try {
        coverage = scan.coverageJson ? JSON.parse(scan.coverageJson) : {};
      } catch {
        coverage = {};
      }
      const recoveryAttempts = Number(coverage.recovery_attempts ?? 0) || 0;
      const job = await queue.getJob(bullIngestionJobId(jobRun.id)).catch(() => null);
      const jobState = job ? await job.getState().catch(() => null) : null;
      const decision = decideScanWatchdog({
        status: scan.status,
        startedAtMs,
        heartbeatAtMs: (scan.progressUpdatedAt ?? scan.startedAt)?.getTime() ?? null,
        nowMs: Date.now(),
        hardDeadlineMs: plan.hardDeadlineMs,
        stallSeconds: stallSec,
        jobState,
        recoveryAttempts,
        maxRecoveryAttempts: Number(process.env.BRAND_SCAN_MAX_RECOVERY_ATTEMPTS ?? 3) || 3,
      });
      if (decision.action === 'none' || decision.action === 'already_waiting') continue;
      if (decision.action === 'terminal_partial') {
        await finalizeStalledScan({
          scanId: scan.id,
          jobRunId: jobRun.id,
          reason: decision.reason,
        });
        await job?.remove().catch(() => undefined);
        continue;
      }
      const result = await requeueScanIngestionJob(connection, {
        jobRunId: jobRun.id,
        tenantId: scan.tenantId,
        brandId: scan.brandId,
        scanAttemptId: scan.id,
        actorUserId: jobRun.actorUserId,
        correlationId: jobRun.correlationId,
        config,
        heartbeatAtMs: (scan.progressUpdatedAt ?? scan.startedAt)?.getTime() ?? null,
        stallSeconds: stallSec,
      });
      if (result.requeued) {
        await prisma.scanAttempt
          .updateMany({
            where: {
              id: scan.id,
              status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
            },
            data: {
              coverageJson: JSON.stringify({
                ...coverage,
                recovery_attempts: recoveryAttempts + 1,
              }),
            },
          })
          .catch(() => undefined);
        log.info({ scanId: scan.id, jobRunId: jobRun.id }, 'requeued stalled brand scan');
      }
    }
  } finally {
    await queue.close().catch(() => undefined);
  }
}
