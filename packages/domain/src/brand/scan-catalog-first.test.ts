import { describe, expect, it } from 'vitest';
import {
  decideScanWatchdog,
  mergeFailedPageSamples,
  monotonicProgressPercent,
  plannedProgressPercent,
  resolveScanStagePlan,
} from './scan-catalog-first';

const START = Date.parse('2026-12-23T19:31:00Z');

describe('catalog-first stage plan', () => {
  it('anchors the hard deadline at original start, not at resume time', () => {
    const plan = resolveScanStagePlan({
      startedAtMs: START,
      nowMs: START + 2 * 3600_000,
      config: { max_duration_seconds: 1800 },
      env: {},
    });
    expect(plan.hardDeadlineMs).toBe(START + 1800_000);
    expect(plan.fastDeadlineMs).toBe(START + 240_000);
    expect(plan.fastMaxPages).toBeLessThanOrEqual(150);
    expect(plan.deepMaxPages).toBeLessThanOrEqual(2000);
  });

  it('progress never regresses and uses a frozen denominator', () => {
    expect(monotonicProgressPercent(86, 5)).toBe(86);
    const a = plannedProgressPercent({ accounted: 372, plannedTotal: 2000, stage: 'deep' });
    const b = plannedProgressPercent({ accounted: 372, plannedTotal: 2000, stage: 'deep' });
    expect(a).toBe(b);
    expect(
      plannedProgressPercent({ accounted: 600, plannedTotal: 2000, stage: 'deep' }),
    ).toBeGreaterThan(a);
  });
});

describe('hard deadline watchdog (live Allbirds stall)', () => {
  const hard = START + 1800_000;
  it('finalizes terminally past the hard deadline even with an active job and fresh resume clicks', () => {
    // 2h24m elapsed, frozen at 372/19%, resume clicked repeatedly.
    const decision = decideScanWatchdog({
      status: 'CRAWLING',
      startedAtMs: START,
      heartbeatAtMs: START + 2 * 3600_000, // resume refreshed it in v2
      nowMs: START + (2 * 60 + 24) * 60_000,
      hardDeadlineMs: hard,
      stallSeconds: 90,
      jobState: 'active',
      recoveryAttempts: 4,
    });
    expect(decision).toEqual({ action: 'terminal_partial', reason: 'hard_deadline_exceeded' });
  });

  it('force-requeues a stale active job before the deadline, then gives up terminally', () => {
    const base = {
      status: 'CRAWLING',
      startedAtMs: START,
      heartbeatAtMs: START,
      nowMs: START + 10 * 60_000,
      hardDeadlineMs: hard,
      stallSeconds: 90,
      jobState: 'active',
    };
    expect(decideScanWatchdog({ ...base, recoveryAttempts: 0 }).action).toBe('force_requeue');
    expect(decideScanWatchdog({ ...base, recoveryAttempts: 3 })).toEqual({
      action: 'terminal_partial',
      reason: 'stall_recovery_exhausted',
    });
  });

  it('does nothing for terminal scans or fresh heartbeats', () => {
    expect(
      decideScanWatchdog({
        status: 'PARTIAL',
        startedAtMs: START,
        heartbeatAtMs: START,
        nowMs: hard + 999_000,
        hardDeadlineMs: hard,
        stallSeconds: 90,
        jobState: null,
      }).action,
    ).toBe('none');
    expect(
      decideScanWatchdog({
        status: 'CRAWLING',
        startedAtMs: START,
        heartbeatAtMs: START + 60_000,
        nowMs: START + 90_000,
        hardDeadlineMs: hard,
        stallSeconds: 90,
        jobState: 'active',
      }).action,
    ).toBe('none');
  });
});

describe('failed page samples', () => {
  it('merges without duplicates and never wipes the list', () => {
    const merged = mergeFailedPageSamples(
      [{ url: 'https://x.test/a', reason: 'HTTP_404' }],
      [
        { url: 'https://x.test/a', reason: 'HTTP_404' },
        { url: 'https://x.test/b', reason: 'HTTP_500' },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(mergeFailedPageSamples(merged, undefined)).toHaveLength(2);
    expect(mergeFailedPageSamples(merged, [])).toHaveLength(2);
  });
});
