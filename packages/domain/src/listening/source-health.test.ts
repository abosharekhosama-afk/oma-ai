import { describe, expect, it } from 'vitest';
import {
  EMPTY_SOURCE_HEALTH,
  applySourceAttempt,
  evaluateSourceHealth,
  isConfigError,
  parseSourceDaily,
  safeSourceError,
  shouldNotifySourceHealth,
  sourceLabel,
  type SourceHealthState,
} from './source-health';

const DAY = 86_400_000;
const T0 = new Date('2026-12-01T08:00:00Z');
const at = (d: number, h = 0) => new Date(T0.getTime() + d * DAY + h * 3_600_000);

function run(attempts: Array<{ d: number; fetched?: number; error?: string }>): SourceHealthState {
  let s: SourceHealthState = EMPTY_SOURCE_HEALTH;
  for (const a of attempts) {
    s = applySourceAttempt(s, { at: at(a.d), fetched: a.fetched ?? 0, error: a.error });
  }
  return s;
}

describe('applySourceAttempt', () => {
  it('records success, results and resets the error streak', () => {
    let s = run([{ d: 0, error: 'http_500' }]);
    expect(s.consecutiveErrors).toBe(1);
    s = applySourceAttempt(s, { at: at(0, 6), fetched: 4 });
    expect(s.consecutiveErrors).toBe(0);
    expect(s.errorStreakSince).toBeNull();
    expect(s.lastSuccessAt).toEqual(at(0, 6));
    expect(s.daily['2026-12-01']).toEqual({ a: 2, f: 4, e: 1 });
    expect(s.lastError).toBe('http_500');
  });
  it('config errors never count as attempts', () => {
    const s = run([{ d: 0, error: 'youtube_key_missing' }]);
    expect(s.firstAttemptAt).toBeNull();
    expect(s.consecutiveErrors).toBe(0);
    expect(evaluateSourceHealth(s, at(10)).status).toBe('NOT_CONFIGURED');
  });
  it('prunes days beyond the retention window', () => {
    const s = run([
      { d: 0, fetched: 1 },
      { d: 30, fetched: 1 },
    ]);
    expect(Object.keys(s.daily)).toEqual(['2026-12-31']);
  });
});

describe('evaluateSourceHealth', () => {
  it('OK while results arrive', () => {
    const s = run([0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({ d, fetched: 3 })));
    expect(evaluateSourceHealth(s, at(7, 1))).toMatchObject({ status: 'OK', results7d: 21 });
  });
  it('NO_RESULTS after 7 days observed with zero results', () => {
    const s = run([0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({ d })));
    expect(evaluateSourceHealth(s, at(7, 1)).status).toBe('NO_RESULTS');
  });
  it('is not flagged before 7 days of observation', () => {
    const s = run([0, 1, 2].map((d) => ({ d })));
    expect(evaluateSourceHealth(s, at(3)).status).toBe('OK');
  });
  it('ERRORING needs 3 consecutive errors across at least 24h', () => {
    const quick = run([
      { d: 0, error: 'http_500' },
      { d: 0.1, error: 'http_500' },
      { d: 0.2, error: 'http_500' },
    ]);
    expect(evaluateSourceHealth(quick, at(0.3)).status).toBe('OK');
    const long = run([
      { d: 0, error: 'http_500' },
      { d: 1, error: 'http_500' },
      { d: 2, error: 'http_500' },
    ]);
    expect(evaluateSourceHealth(long, at(2.1)).status).toBe('ERRORING');
  });
  it('a lone failing source with only errors is ERRORING, not NO_RESULTS', () => {
    const s = run([0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({ d, error: 'http_429' })));
    expect(evaluateSourceHealth(s, at(7, 1)).status).toBe('ERRORING');
  });
  it('a success clears the streak and the config flag', () => {
    let s = run([{ d: 0, error: 'x_token_missing' }]);
    s = applySourceAttempt(s, { at: at(1), fetched: 2 });
    expect(evaluateSourceHealth(s, at(1, 1)).status).toBe('OK');
  });
});

describe('shouldNotifySourceHealth', () => {
  const now = at(10);
  it('only for flagged statuses', () => {
    expect(shouldNotifySourceHealth('OK', null, now)).toBe(false);
    expect(shouldNotifySourceHealth('NOT_CONFIGURED', null, now)).toBe(false);
    expect(shouldNotifySourceHealth('NO_RESULTS', null, now)).toBe(true);
    expect(shouldNotifySourceHealth('ERRORING', null, now)).toBe(true);
  });
  it('at most once per 7 days', () => {
    expect(shouldNotifySourceHealth('ERRORING', new Date(now.getTime() - 3 * DAY), now)).toBe(
      false,
    );
    expect(shouldNotifySourceHealth('ERRORING', new Date(now.getTime() - 7 * DAY), now)).toBe(true);
  });
});

describe('helpers', () => {
  it('safeSourceError strips urls and secrets', () => {
    const out = safeSourceError(
      new Error('GET https://api.x.com/2?token=abc failed bearer sk-123'),
    );
    expect(out).not.toContain('https://');
    expect(out).not.toContain('sk-123');
    expect(out.length).toBeLessThanOrEqual(160);
  });
  it('isConfigError', () => {
    expect(isConfigError('youtube_key_missing')).toBe(true);
    expect(isConfigError('collector_not_configured')).toBe(true);
    expect(isConfigError('http_500')).toBe(false);
    expect(isConfigError(null)).toBe(false);
  });
  it('parseSourceDaily tolerates garbage', () => {
    expect(parseSourceDaily('nope')).toEqual({});
    expect(parseSourceDaily('{"2026-12-01":{"a":2,"f":"3"},"bad":{"a":1}}')).toEqual({
      '2026-12-01': { a: 2, f: 3, e: 0 },
    });
  });
  it('labels sources in both languages and falls back to the key', () => {
    expect(sourceLabel('reddit')).toBe('Reddit search');
    expect(sourceLabel('reddit', 'ar')).toContain('Reddit');
    expect(sourceLabel('zzz')).toBe('zzz');
  });
});
