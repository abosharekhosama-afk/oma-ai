import { clampScanMaxDurationSeconds, clampScanMaxPages } from './scan-bounds';
import { decideStallRecovery } from './scan-architecture';

/**
 * Catalog-first scan plan (2026-12-23 live failure): a scan must never hold
 * products/profile hostage to a multi-thousand-page crawl, and must never
 * stay "crawling" forever.
 *
 * Stage A (fast, minutes): platform/catalog probe + priority
 * product/service/menu/about/contact pages under a small page cap, with
 * incremental persistence. Stage B (deep, background): the remaining
 * frontier under a hard page cap and a hard wall-clock deadline anchored at
 * the scan's original startedAt — resume/requeue never resets the clock.
 */

export type ScanStageKey = 'catalog' | 'products' | 'profile' | 'deep';
export type ScanStageState = 'pending' | 'running' | 'done' | 'partial' | 'failed' | 'skipped';

export type ScanStageSnapshot = Record<
  ScanStageKey,
  { state: ScanStageState; detail?: string; count?: number }
>;

export function emptyScanStages(): ScanStageSnapshot {
  return {
    catalog: { state: 'pending' },
    products: { state: 'pending' },
    profile: { state: 'pending' },
    deep: { state: 'pending' },
  };
}

export type ScanStagePlan = {
  startedAtMs: number;
  /** Stage A must finish (or be cut) by this instant. */
  fastDeadlineMs: number;
  /** Sitemap inventory must finish (or be cut) by this instant. */
  mapDeadlineMs: number;
  /** Absolute terminal deadline: past it the scan ends PARTIAL/FAILED. */
  hardDeadlineMs: number;
  fastMaxPages: number;
  deepMaxPages: number;
  totalDurationSeconds: number;
};

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
  const n = Number(env[name]);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function resolveScanStagePlan(input: {
  startedAtMs: number;
  nowMs?: number;
  config?: { max_pages?: number; max_duration_seconds?: number };
  env?: NodeJS.ProcessEnv;
}): ScanStagePlan {
  const env = input.env ?? process.env;
  const totalDurationSeconds = clampScanMaxDurationSeconds(input.config?.max_duration_seconds, env);
  const hardDeadlineMs = input.startedAtMs + totalDurationSeconds * 1000;
  const fastSeconds = envInt(env, 'BRAND_SCAN_FAST_STAGE_SECONDS', 240, 30, 900);
  const mapSeconds = envInt(env, 'BRAND_SCAN_MAP_STAGE_SECONDS', 90, 15, 600);
  const requestedPages = clampScanMaxPages(input.config?.max_pages, env);
  const deepMaxPages = Math.min(
    requestedPages,
    envInt(env, 'BRAND_SCAN_DEEP_MAX_PAGES', 2000, 50, 50000),
  );
  const fastMaxPages = Math.min(
    deepMaxPages,
    envInt(env, 'BRAND_SCAN_FAST_MAX_PAGES', 150, 10, 1000),
  );
  return {
    startedAtMs: input.startedAtMs,
    fastDeadlineMs: Math.min(hardDeadlineMs, input.startedAtMs + fastSeconds * 1000),
    mapDeadlineMs: Math.min(hardDeadlineMs, Date.now() + mapSeconds * 1000),
    hardDeadlineMs,
    fastMaxPages,
    deepMaxPages,
    totalDurationSeconds,
  };
}

/** Progress percent is monotonic: a later patch can never move it backwards. */
export function monotonicProgressPercent(previous: number, candidate: number): number {
  const prev = Number.isFinite(previous) ? previous : 0;
  const next = Number.isFinite(candidate) ? candidate : prev;
  return Math.min(100, Math.max(0, Math.max(prev, Math.round(next))));
}

/**
 * Percent against a denominator frozen when inventory finished. The old
 * formula divided by frontier.discovered, which grows as links are found,
 * so Darna regressed 86% -> 5% with identical counts.
 */
export function plannedProgressPercent(input: {
  accounted: number;
  plannedTotal: number;
  stage: 'catalog' | 'fast' | 'deep' | 'extract';
}): number {
  if (input.stage === 'catalog') return 12;
  if (input.stage === 'extract') return 96;
  const total = Math.max(1, input.plannedTotal);
  const ratio = Math.min(1, Math.max(0, input.accounted / total));
  // Fast stage occupies 12..55, deep 55..96, both against the same frozen plan.
  return input.stage === 'fast' ? Math.round(12 + ratio * 43) : Math.round(55 + ratio * 41);
}

export type ScanWatchdogDecision =
  | { action: 'none'; reason: 'heartbeat_fresh' }
  | { action: 'already_waiting'; reason: 'job_waiting' }
  | { action: 'requeue'; reason: 'job_missing_or_finished' }
  | { action: 'force_requeue'; reason: 'active_job_stale_heartbeat' }
  | { action: 'terminal_partial'; reason: 'hard_deadline_exceeded' }
  | { action: 'terminal_partial'; reason: 'stall_recovery_exhausted' };

const TERMINAL = new Set(['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED']);

/**
 * Watchdog verdict for an in-flight scan. The hard deadline wins over
 * everything: past it the scan is finalized PARTIAL (or FAILED when nothing
 * was fetched) even if the BullMQ job is still "active", the worker is
 * dead, or resume was clicked repeatedly. Resume clicks must not refresh
 * the heartbeat — callers pass the last real progress time.
 */
export function decideScanWatchdog(input: {
  status: string;
  startedAtMs: number | null;
  heartbeatAtMs: number | null;
  nowMs: number;
  hardDeadlineMs: number;
  stallSeconds: number;
  jobState: string | null;
  /** How many force-requeues already happened for this scan. */
  recoveryAttempts?: number;
  maxRecoveryAttempts?: number;
}): ScanWatchdogDecision {
  if (TERMINAL.has(input.status)) return { action: 'none', reason: 'heartbeat_fresh' };
  if (input.nowMs >= input.hardDeadlineMs) {
    return { action: 'terminal_partial', reason: 'hard_deadline_exceeded' };
  }
  const stall = decideStallRecovery({
    jobState: input.jobState,
    heartbeatAtMs: input.heartbeatAtMs,
    nowMs: input.nowMs,
    stallSeconds: input.stallSeconds,
  });
  if (stall.action === 'force_requeue' || stall.action === 'requeue') {
    const max = input.maxRecoveryAttempts ?? 3;
    if ((input.recoveryAttempts ?? 0) >= max) {
      return { action: 'terminal_partial', reason: 'stall_recovery_exhausted' };
    }
  }
  return stall;
}

export type FailedPageSample = { url: string; reason: string };

/** Merge failed-page samples without duplicates; the list is never wiped by a progress patch. */
export function mergeFailedPageSamples(
  existing: FailedPageSample[] | undefined,
  incoming: FailedPageSample[] | undefined,
  cap = 48,
): FailedPageSample[] {
  const out: FailedPageSample[] = [];
  const seen = new Set<string>();
  for (const sample of [...(existing ?? []), ...(incoming ?? [])]) {
    if (!sample?.url || seen.has(sample.url)) continue;
    seen.add(sample.url);
    out.push({ url: sample.url, reason: sample.reason ?? 'FETCH_ERROR' });
    if (out.length >= cap) break;
  }
  return out;
}
