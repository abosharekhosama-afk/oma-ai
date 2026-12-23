import { describe, expect, it } from 'vitest';
import {
  AdaptiveConcurrency,
  decideStallRecovery,
  emptyScanPhaseStats,
  recordPhase,
  requestFingerprint,
  scanPageTimeoutMs,
  stallGenerationJobId,
} from './scan-architecture';

describe('scanner architecture v2', () => {
  it('fingerprints canonical requests across www/http/tracking variants', () => {
    expect(
      requestFingerprint('get', 'http://www.example.com/products/shoe/?utm_source=x#top'),
    ).toBe(requestFingerprint('GET', 'https://example.com/products/shoe'));
    expect(requestFingerprint('GET', 'https://example.com/products/other')).not.toBe(
      requestFingerprint('GET', 'https://example.com/products/shoe'),
    );
  });

  it('adaptive concurrency grows on sustained success and collapses on pressure', () => {
    const pool = new AdaptiveConcurrency({ min: 1, max: 3, initial: 2 });
    for (let i = 0; i < 8; i += 1) pool.observe(200);
    expect(pool.value).toBe(3);
    pool.observe(429);
    expect(pool.value).toBe(1);
    pool.observe(null);
    expect(pool.value).toBe(1);
    pool.observe(404);
    expect(pool.value).toBe(1);
  });

  it('force-requeues an active job whose heartbeat is stale (Allbirds stall)', () => {
    const now = 1_000_000;
    expect(
      decideStallRecovery({
        jobState: 'active',
        heartbeatAtMs: now - 10_000,
        nowMs: now,
        stallSeconds: 90,
      }),
    ).toEqual({ action: 'none', reason: 'heartbeat_fresh' });
    expect(
      decideStallRecovery({
        jobState: 'active',
        heartbeatAtMs: now - 200_000,
        nowMs: now,
        stallSeconds: 90,
      }),
    ).toEqual({ action: 'force_requeue', reason: 'active_job_stale_heartbeat' });
    expect(
      decideStallRecovery({
        jobState: 'waiting',
        heartbeatAtMs: now - 200_000,
        nowMs: now,
        stallSeconds: 90,
      }),
    ).toEqual({ action: 'already_waiting', reason: 'job_waiting' });
    expect(
      decideStallRecovery({ jobState: null, heartbeatAtMs: null, nowMs: now, stallSeconds: 90 }),
    ).toEqual({ action: 'requeue', reason: 'job_missing_or_finished' });
  });

  it('generation job id is stable inside one stall window', () => {
    expect(stallGenerationJobId('ingestion-x', 100_000, 90)).toBe(
      stallGenerationJobId('ingestion-x', 170_000, 90),
    );
    expect(stallGenerationJobId('ingestion-x', 100_000, 90)).not.toBe(
      stallGenerationJobId('ingestion-x', 300_000, 90),
    );
  });

  it('page timeout is bounded', () => {
    expect(scanPageTimeoutMs({} as NodeJS.ProcessEnv)).toBe(12_000);
    expect(
      scanPageTimeoutMs({ BRAND_SCANNER_PAGE_TIMEOUT_MS: '999999' } as NodeJS.ProcessEnv),
    ).toBe(30_000);
    expect(scanPageTimeoutMs({ BRAND_SCANNER_PAGE_TIMEOUT_MS: '10' } as NodeJS.ProcessEnv)).toBe(
      3_000,
    );
  });

  it('phase stats accumulate per phase', () => {
    const stats = emptyScanPhaseStats();
    recordPhase(stats, 'fetch', true, 120);
    recordPhase(stats, 'fetch', false, 30);
    recordPhase(stats, 'extract', true, 5);
    expect(stats.fetch).toEqual({ attempted: 2, succeeded: 1, failed: 1, totalMs: 150 });
    expect(stats.extract.succeeded).toBe(1);
    expect(stats.persist.attempted).toBe(0);
  });
});
