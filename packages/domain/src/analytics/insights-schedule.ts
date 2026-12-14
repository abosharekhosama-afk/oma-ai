/**
 * Post insights coverage (engagement fetch schedule). Every published target is re-fetched on a
 * fixed post-age schedule instead of "every 15 minutes forever": dense right after publishing,
 * daily through the first week, then a D14 and a final D30 read. Missed points (worker asleep,
 * deploy, outage) are caught up on the next tick because the next point is computed from the
 * last successful fetch, not from wall-clock ticks.
 */
import { SocialProviderError } from '../social/adapter';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Default post-age fetch points: 1h, 6h, 24h, daily to day 7, D14, D30. */
export const INSIGHTS_SCHEDULE_MS: readonly number[] = [
  1 * HOUR,
  6 * HOUR,
  24 * HOUR,
  2 * DAY,
  3 * DAY,
  4 * DAY,
  5 * DAY,
  6 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
];

/**
 * Stories disappear after 24h and most networks stop returning their insights after that,
 * so they get denser reads that all land before expiry.
 */
export const STORY_INSIGHTS_SCHEDULE_MS: readonly number[] = [
  30 * MIN,
  2 * HOUR,
  6 * HOUR,
  12 * HOUR,
  20 * HOUR,
  23 * HOUR,
];

/** Keep retrying failures until this long after the last schedule point, then give up. */
export const INSIGHTS_GIVE_UP_AFTER_LAST_POINT_MS = 3 * DAY;

/** Failure backoff steps by consecutive failure count (1-based): 15m, 1h, 3h, 6h, 12h, 24h. */
export const INSIGHTS_RETRY_BACKOFF_MS: readonly number[] = [
  15 * MIN,
  1 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
];

/** Minimum wait after a provider rate limit. */
export const INSIGHTS_RATE_LIMIT_DELAY_MS = 30 * MIN;

export type InsightsFetchStatus =
  /** Enrolled; waiting for the next schedule point. */
  | 'scheduled'
  /** Last fetch succeeded; more schedule points remain. */
  | 'ok'
  /** Final schedule point fetched; tracking finished. */
  | 'complete'
  /** Last fetch failed (network/provider error); retrying with backoff. */
  | 'failed'
  /** The network returned no metrics for the post (deleted, not ready, unsupported type). */
  | 'no_data'
  /** Provider rate limit; retrying later. */
  | 'rate_limited'
  /** Account token expired/revoked or account disconnected: reconnect needed. */
  | 'reauth'
  /** The token lacks the insights permission/scope (or the API tier has no read access). */
  | 'permission'
  /** The network has no per-post insights API. */
  | 'unsupported'
  /** Published without a stored platform post id, so nothing can be fetched. */
  | 'no_external_id'
  /** A user asked for an immediate fetch (post card "refresh now"); the next tick fetches it. */
  | 'refresh_requested';

export const INSIGHTS_FETCH_STATUSES: readonly InsightsFetchStatus[] = [
  'scheduled',
  'ok',
  'complete',
  'failed',
  'no_data',
  'rate_limited',
  'reauth',
  'permission',
  'unsupported',
  'no_external_id',
  'refresh_requested',
];

/** Statuses the user should act on or know about (shown as a warning). */
export function insightsStatusNeedsAttention(status: string | null | undefined): boolean {
  return (
    status === 'reauth' || status === 'permission' || status === 'failed' || status === 'no_data'
  );
}

export function insightsScheduleFor(contentType?: string | null): readonly number[] {
  return String(contentType ?? '').toUpperCase() === 'STORY'
    ? STORY_INSIGHTS_SCHEDULE_MS
    : INSIGHTS_SCHEDULE_MS;
}

function toMs(d: Date | string | null | undefined): number | null {
  if (!d) return null;
  const n = d instanceof Date ? d.getTime() : Date.parse(d);
  return Number.isFinite(n) ? n : null;
}

/** A fetch slightly before a point (up to 10% of its offset, max 1h) still satisfies it. */
function earlyTolerance(offsetMs: number) {
  return Math.min(offsetMs * 0.1, HOUR);
}

/**
 * The next time insights should be fetched for a post, given the last successful fetch.
 * Returns a date that may be in the past (= due now, e.g. after the worker slept), or null
 * when every schedule point is already covered (tracking complete).
 */
export function nextInsightsFetchAt(input: {
  publishedAt: Date | string | null | undefined;
  lastFetchedAt?: Date | string | null;
  contentType?: string | null;
}): Date | null {
  const published = toMs(input.publishedAt);
  if (published == null) return null;
  const last = toMs(input.lastFetchedAt);
  for (const offset of insightsScheduleFor(input.contentType)) {
    const at = published + offset;
    if (last == null || last < at - earlyTolerance(offset)) return new Date(at);
  }
  return null;
}

/** True when the post is past its last schedule point plus the give-up grace period. */
export function insightsWindowClosed(input: {
  publishedAt: Date | string | null | undefined;
  contentType?: string | null;
  now: Date;
}): boolean {
  const published = toMs(input.publishedAt);
  if (published == null) return true;
  const schedule = insightsScheduleFor(input.contentType);
  const lastPoint = schedule[schedule.length - 1] ?? 0;
  return input.now.getTime() > published + lastPoint + INSIGHTS_GIVE_UP_AFTER_LAST_POINT_MS;
}

export function insightsRetryDelayMs(consecutiveFailures: number): number {
  const i = Math.min(Math.max(consecutiveFailures, 1), INSIGHTS_RETRY_BACKOFF_MS.length) - 1;
  return INSIGHTS_RETRY_BACKOFF_MS[i]!;
}

/** Meta Graph throttling codes (app, user, page, custom and business-use-case limits). */
const META_RATE_LIMIT_CODES = new Set([
  '4',
  '17',
  '32',
  '613',
  '80001',
  '80002',
  '80004',
  '80005',
  '80006',
  '80008',
  '80014',
]);
/** Meta / generic permission codes (missing scope such as read_insights). */
const PERMISSION_CODES = new Set([
  '10',
  '200',
  '283',
  'permission_denied',
  'insufficient_scope',
  'scope_not_authorized',
]);

export type InsightsErrorKind = 'reauth' | 'rate_limited' | 'permission' | 'failed';

/** YouTube Data / Analytics API quota and rate-limit reasons (403 with these reasons). */
const YOUTUBE_QUOTA_CODES = new Set([
  'quotaExceeded',
  'dailyLimitExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
]);

export function classifyInsightsError(error: unknown): {
  kind: InsightsErrorKind;
  message: string;
} {
  const message = String((error as Error)?.message ?? error ?? 'Insights fetch failed').slice(
    0,
    500,
  );
  if (!(error instanceof SocialProviderError)) return { kind: 'failed', message };
  const code = error.opts.providerCode ? String(error.opts.providerCode) : '';
  if (error.opts.reauth) return { kind: 'reauth', message };
  if (
    error.opts.status === 429 ||
    META_RATE_LIMIT_CODES.has(code) ||
    YOUTUBE_QUOTA_CODES.has(code)
  ) {
    return { kind: 'rate_limited', message };
  }
  if (error.opts.status === 403 || PERMISSION_CODES.has(code))
    return { kind: 'permission', message };
  return { kind: 'failed', message };
}

/**
 * Adapters swallow per-metric errors (unknown metric names differ by media type and API
 * version) but must surface errors that apply to the whole account so the scheduler can flag
 * the account, back off, or tell the user: token invalid, rate limit, missing permission.
 */
export function isAccountLevelInsightsError(error: unknown): boolean {
  return classifyInsightsError(error).kind !== 'failed';
}

export type InsightsCoverageSummary = {
  published_posts: number;
  /** Fetched at least once and healthy (ok / complete). */
  tracked: number;
  /** Enrolled, waiting for the first scheduled read. */
  pending: number;
  /** Failing fetches (failed / no_data / rate_limited) being retried. */
  failing: number;
  /** Account token expired / revoked / missing insights permission: reconnect needed. */
  needs_reconnect: number;
  unsupported: number;
  no_external_id: number;
  /** Due more than 2h ago: the worker is probably not running. */
  overdue: number;
  last_fetched_at: string | null;
};

const OVERDUE_MS = 2 * HOUR;

/** Coverage of the insights schedule over a brand's published targets. */
export function summarizeInsightsCoverage(
  rows: Array<{
    insightsStatus: string | null;
    nextInsightsAt: Date | null;
    lastInsightsAt: Date | null;
  }>,
  now: Date,
): InsightsCoverageSummary {
  const out: InsightsCoverageSummary = {
    published_posts: rows.length,
    tracked: 0,
    pending: 0,
    failing: 0,
    needs_reconnect: 0,
    unsupported: 0,
    no_external_id: 0,
    overdue: 0,
    last_fetched_at: null,
  };
  let last = 0;
  for (const r of rows) {
    const s = r.insightsStatus;
    if (s === 'ok' || s === 'complete') out.tracked++;
    else if (s === 'failed' || s === 'no_data' || s === 'rate_limited') out.failing++;
    else if (s === 'reauth' || s === 'permission') out.needs_reconnect++;
    else if (s === 'unsupported') out.unsupported++;
    else if (s === 'no_external_id') out.no_external_id++;
    else out.pending++;
    if (r.nextInsightsAt && now.getTime() - r.nextInsightsAt.getTime() > OVERDUE_MS) out.overdue++;
    // Never enrolled at all (no worker since deploy) also counts as overdue.
    else if (!s && !r.nextInsightsAt) out.overdue++;
    const l = r.lastInsightsAt?.getTime() ?? 0;
    if (l > last) last = l;
  }
  out.last_fetched_at = last ? new Date(last).toISOString() : null;
  return out;
}
