/**
 * Post-age windows for metric history (content loop phase 3). Each insights tick writes the
 * window that matches how old the post is, so one row per window captures the post's 24h, 7d
 * and 30d performance without storing every 15-minute sample.
 */
export type PostMetricWindowKey = 'H24' | 'D7' | 'D30';

export const POST_METRIC_WINDOWS: readonly PostMetricWindowKey[] = ['H24', 'D7', 'D30'];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Upper age bound (inclusive) of each window; slack past 24h/7d/30d absorbs late insight ticks. */
export const POST_METRIC_WINDOW_MAX_AGE_MS: Record<PostMetricWindowKey, number> = {
  H24: 36 * HOUR_MS,
  D7: 10 * DAY_MS,
  D30: 35 * DAY_MS,
};

/**
 * Window for a post published at publishedAt, observed at now. Null when the post is older than
 * 35 days (no window left to fill) or the dates are invalid / in the future beyond clock skew.
 */
export function postMetricWindowFor(
  publishedAt: Date | string | null | undefined,
  now: Date = new Date(),
): PostMetricWindowKey | null {
  if (!publishedAt) return null;
  const published = publishedAt instanceof Date ? publishedAt.getTime() : Date.parse(publishedAt);
  if (!Number.isFinite(published) || !Number.isFinite(now.getTime())) return null;
  const age = now.getTime() - published;
  // Tolerate a few minutes of clock skew between the network and us.
  if (age < -10 * 60 * 1000) return null;
  for (const window of POST_METRIC_WINDOWS) {
    if (age <= POST_METRIC_WINDOW_MAX_AGE_MS[window]) return window;
  }
  return null;
}
