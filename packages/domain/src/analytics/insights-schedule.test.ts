import { describe, expect, it } from 'vitest';
import { SocialProviderError } from '../social/adapter';
import {
  classifyInsightsError,
  INSIGHTS_SCHEDULE_MS,
  insightsRetryDelayMs,
  insightsWindowClosed,
  nextInsightsFetchAt,
  summarizeInsightsCoverage,
} from './insights-schedule';

const H = 3_600_000;
const D = 24 * H;
const pub = new Date('2026-12-01T10:00:00Z');
const at = (ms: number) => new Date(pub.getTime() + ms);

describe('insights schedule', () => {
  it('covers 1h, 6h, 24h, daily to day 7, D14 and D30', () => {
    expect(INSIGHTS_SCHEDULE_MS).toEqual([
      H,
      6 * H,
      D,
      2 * D,
      3 * D,
      4 * D,
      5 * D,
      6 * D,
      7 * D,
      14 * D,
      30 * D,
    ]);
  });

  it('first point is 1h after publish when never fetched', () => {
    expect(nextInsightsFetchAt({ publishedAt: pub })).toEqual(at(H));
  });

  it('walks the schedule from the last successful fetch', () => {
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(H) })).toEqual(at(6 * H));
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(D) })).toEqual(at(2 * D));
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(7 * D) })).toEqual(at(14 * D));
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(14 * D) })).toEqual(
      at(30 * D),
    );
  });

  it('a slightly early fetch still satisfies its point', () => {
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(55 * 60_000) })).toEqual(
      at(6 * H),
    );
  });

  it('catches up after the worker slept: returns the first missed point (in the past)', () => {
    // Last read at 6h, worker down until day 5 → 24h point is due now; after that the 6d point.
    const next = nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(6 * H) });
    expect(next).toEqual(at(D));
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(5 * D) })).toEqual(at(6 * D));
  });

  it('is complete after the D30 read', () => {
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(30 * D) })).toBeNull();
    expect(nextInsightsFetchAt({ publishedAt: pub, lastFetchedAt: at(90 * D) })).toBeNull();
  });

  it('legacy post never fetched gets one catch-up read, then completes', () => {
    const old = new Date('2026-01-01T00:00:00Z');
    expect(nextInsightsFetchAt({ publishedAt: old })!.getTime()).toBeLessThan(Date.now());
    expect(nextInsightsFetchAt({ publishedAt: old, lastFetchedAt: new Date() })).toBeNull();
  });

  it('stories are read densely before the 24h expiry', () => {
    let last: Date | null = null;
    const points: number[] = [];
    for (;;) {
      const n = nextInsightsFetchAt({
        publishedAt: pub,
        lastFetchedAt: last,
        contentType: 'STORY',
      });
      if (!n) break;
      points.push(n.getTime() - pub.getTime());
      last = n;
    }
    expect(points.length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...points)).toBeLessThan(D);
  });

  it('backs off failures and gives up only after the window closes', () => {
    expect(insightsRetryDelayMs(1)).toBe(15 * 60_000);
    expect(insightsRetryDelayMs(2)).toBe(H);
    expect(insightsRetryDelayMs(99)).toBe(D);
    expect(insightsWindowClosed({ publishedAt: pub, now: at(20 * D) })).toBe(false);
    expect(insightsWindowClosed({ publishedAt: pub, now: at(34 * D) })).toBe(true);
  });
});

describe('classifyInsightsError', () => {
  it('maps token, rate limit, permission and other errors', () => {
    expect(
      classifyInsightsError(new SocialProviderError('x', { retryable: false, reauth: true })).kind,
    ).toBe('reauth');
    expect(
      classifyInsightsError(new SocialProviderError('x', { retryable: true, status: 429 })).kind,
    ).toBe('rate_limited');
    expect(
      classifyInsightsError(
        new SocialProviderError('x', { retryable: false, status: 400, providerCode: '4' }),
      ).kind,
    ).toBe('rate_limited');
    expect(
      classifyInsightsError(
        new SocialProviderError('x', { retryable: false, status: 400, providerCode: '10' }),
      ).kind,
    ).toBe('permission');
    expect(
      classifyInsightsError(new SocialProviderError('x', { retryable: false, status: 403 })).kind,
    ).toBe('permission');
    expect(classifyInsightsError(new Error('socket hang up')).kind).toBe('failed');
  });
});

describe('summarizeInsightsCoverage', () => {
  it('counts health buckets and overdue targets', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    const s = summarizeInsightsCoverage(
      [
        {
          insightsStatus: 'ok',
          nextInsightsAt: new Date(now.getTime() + H),
          lastInsightsAt: new Date(now.getTime() - H),
        },
        {
          insightsStatus: 'complete',
          nextInsightsAt: null,
          lastInsightsAt: new Date(now.getTime() - D),
        },
        { insightsStatus: 'reauth', nextInsightsAt: null, lastInsightsAt: null },
        {
          insightsStatus: 'failed',
          nextInsightsAt: new Date(now.getTime() - 5 * H),
          lastInsightsAt: null,
        },
        { insightsStatus: null, nextInsightsAt: null, lastInsightsAt: null },
        { insightsStatus: 'unsupported', nextInsightsAt: null, lastInsightsAt: null },
      ],
      now,
    );
    expect(s).toMatchObject({
      published_posts: 6,
      tracked: 2,
      needs_reconnect: 1,
      failing: 1,
      pending: 1,
      unsupported: 1,
      overdue: 2,
      last_fetched_at: new Date(now.getTime() - H).toISOString(),
    });
  });
});
