import { frontierKey } from './smart-scan';

/**
 * Scanner architecture v2 primitives, written in-house from studied ideas:
 * Crawlee (Apache-2.0) request queue + autoscaled pool, Scrapy (BSD)
 * scheduler/dupefilter/pipelines, Crawl4AI (Apache-2.0) interchangeable
 * extraction strategies, Trafilatura (Apache-2.0) feed/sitemap discovery,
 * Firecrawl (AGPL) map/scrape/crawl separation as an idea only — no code
 * copied from any of them. See docs/THIRD_PARTY_NOTICES.md.
 *
 * Phases stay separate so each can fail, retry and report on its own:
 *   map (inventory) → fetch (polite, bounded) → extract (strategies)
 *   → persist (batched) — with a checkpoint between fetch and persist.
 */
export type ScanPhase = 'map' | 'fetch' | 'extract' | 'persist';

export type ScanPhaseStats = Record<
  ScanPhase,
  { attempted: number; succeeded: number; failed: number; totalMs: number }
>;

export function emptyScanPhaseStats(): ScanPhaseStats {
  return {
    map: { attempted: 0, succeeded: 0, failed: 0, totalMs: 0 },
    fetch: { attempted: 0, succeeded: 0, failed: 0, totalMs: 0 },
    extract: { attempted: 0, succeeded: 0, failed: 0, totalMs: 0 },
    persist: { attempted: 0, succeeded: 0, failed: 0, totalMs: 0 },
  };
}

export function recordPhase(
  stats: ScanPhaseStats,
  phase: ScanPhase,
  ok: boolean,
  durationMs: number,
): void {
  const row = stats[phase];
  row.attempted += 1;
  if (ok) row.succeeded += 1;
  else row.failed += 1;
  row.totalMs += Math.max(0, Math.round(durationMs));
}

/**
 * Canonical request fingerprint (Scrapy dupefilter idea): method + canonical
 * URL with www/apex and http/https collapsed, so the same page reached via
 * sitemap, home links and redirects is fetched once per scan.
 */
export function requestFingerprint(method: string, url: string): string {
  return `${method.toUpperCase()} ${frontierKey(url)}`;
}

/**
 * Bounded adaptive concurrency (Crawlee AutoscaledPool idea, politeness
 * first): starts small, grows only on sustained success, shrinks immediately
 * on 429/503/5xx or timeouts. The caller's per-host rate spacing still
 * governs how often requests start; this only bounds overlap.
 */
export class AdaptiveConcurrency {
  private current: number;
  private successStreak = 0;
  readonly min: number;
  readonly max: number;

  constructor(options: { min?: number; max?: number; initial?: number } = {}) {
    this.min = Math.max(1, options.min ?? 1);
    this.max = Math.max(this.min, options.max ?? 3);
    this.current = Math.min(this.max, Math.max(this.min, options.initial ?? 2));
  }

  get value(): number {
    return this.current;
  }

  observe(status: number | null): number {
    if (status === null || status === 429 || status === 503 || status >= 500) {
      this.current = this.min;
      this.successStreak = 0;
      return this.current;
    }
    if (status < 400) {
      this.successStreak += 1;
      if (this.successStreak >= 8 && this.current < this.max) {
        this.current += 1;
        this.successStreak = 0;
      }
    } else {
      // 4xx other than rate limiting is the site's answer, not pressure:
      // keep concurrency but do not grow on it.
      this.successStreak = 0;
    }
    return this.current;
  }
}

export type StallRecoveryDecision =
  | { action: 'none'; reason: 'heartbeat_fresh' }
  | { action: 'requeue'; reason: 'job_missing_or_finished' }
  | { action: 'force_requeue'; reason: 'active_job_stale_heartbeat' }
  | { action: 'already_waiting'; reason: 'job_waiting' };

/**
 * What recovery must do for a scan whose progress heartbeat went stale.
 * The live Allbirds defect: the BullMQ job stayed `active` while no page
 * completed, so both auto-recovery and the resume button answered
 * `job_active` forever. An active job with a stale heartbeat is therefore
 * force-requeued (generation job id), never silently left hanging.
 */
export function decideStallRecovery(input: {
  jobState: string | null;
  heartbeatAtMs: number | null;
  nowMs: number;
  stallSeconds: number;
}): StallRecoveryDecision {
  const stallMs = Math.max(30, input.stallSeconds) * 1000;
  const stale = input.heartbeatAtMs === null || input.nowMs - input.heartbeatAtMs > stallMs;
  if (!stale) return { action: 'none', reason: 'heartbeat_fresh' };
  if (
    input.jobState === 'waiting' ||
    input.jobState === 'delayed' ||
    input.jobState === 'prioritized'
  ) {
    return { action: 'already_waiting', reason: 'job_waiting' };
  }
  if (input.jobState === 'active') {
    return { action: 'force_requeue', reason: 'active_job_stale_heartbeat' };
  }
  return { action: 'requeue', reason: 'job_missing_or_finished' };
}

/**
 * Deterministic generation suffix for a force-requeued job: repeated resume
 * clicks inside one stall window enqueue one generation job, not a pile.
 */
export function stallGenerationJobId(
  baseJobId: string,
  nowMs: number,
  stallSeconds: number,
): string {
  const windowMs = Math.max(30, stallSeconds) * 1000;
  return `${baseJobId}-r${Math.floor(nowMs / windowMs)}`;
}

/** Per-request fetch timeout: one slow page can never hold a scan hostage. */
export function scanPageTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.BRAND_SCANNER_PAGE_TIMEOUT_MS ?? 12_000);
  if (!Number.isFinite(raw)) return 12_000;
  return Math.min(30_000, Math.max(3_000, Math.round(raw)));
}
