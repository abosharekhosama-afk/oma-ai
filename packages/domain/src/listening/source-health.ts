/**
 * Listening / competitor source health (pure).
 *
 * Per source (a rule + platform feed, or a competitor account collector) we keep the last
 * successful fetch, the last error and daily result counts. A source is flagged when it returned
 * 0 results for 7 days or keeps erroring; admins are notified at most once per source per week.
 * Missing credentials are "not configured", never an error and never a notification.
 */

export const SOURCE_HEALTH_NO_RESULTS_DAYS = 7;
export const SOURCE_HEALTH_ERROR_MIN_ATTEMPTS = 3;
export const SOURCE_HEALTH_ERROR_MIN_HOURS = 24;
export const SOURCE_HEALTH_NOTIFY_DAYS = 7;
export const SOURCE_HEALTH_KEEP_DAYS = 14;

export type SourceHealthStatus = 'OK' | 'NO_RESULTS' | 'ERRORING' | 'NOT_CONFIGURED';

/** Per-day counters: attempts, results fetched, errors. */
export type SourceDayStat = { a: number; f: number; e: number };

export type SourceHealthState = {
  firstAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
  consecutiveErrors: number;
  errorStreakSince: Date | null;
  daily: Record<string, SourceDayStat>;
};

export const EMPTY_SOURCE_HEALTH: SourceHealthState = {
  firstAttemptAt: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: null,
  consecutiveErrors: 0,
  errorStreakSince: null,
  daily: {},
};

/** Credentials / configuration problems, not source failures. */
export function isConfigError(code: string | null | undefined): boolean {
  if (!code) return false;
  return /(_missing|not_configured|not configured|collector_not_configured|key missing)/i.test(
    code,
  );
}

/** Short, provider-free error text safe to store and show (no tokens, no URLs, no bodies). */
export function safeSourceError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const one = raw
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/(key|token|secret|bearer)[=:\s]+\S+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return one.slice(0, 160) || 'error';
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export type SourceAttempt = {
  at: Date;
  /** Results the source returned (before keyword filtering). Ignored when error is set. */
  fetched: number;
  error?: string | null;
};

/** Applies one fetch attempt to the stored state (returns a new state). */
export function applySourceAttempt(
  prev: SourceHealthState | null | undefined,
  attempt: SourceAttempt,
): SourceHealthState {
  const s: SourceHealthState = {
    ...EMPTY_SOURCE_HEALTH,
    ...(prev ?? {}),
    daily: { ...(prev?.daily ?? {}) },
  };
  const key = dayKey(attempt.at);
  const day = { ...(s.daily[key] ?? { a: 0, f: 0, e: 0 }) };
  const error = attempt.error ? safeSourceError(attempt.error) : null;
  const config = isConfigError(error);
  if (config) {
    // Not an attempt against the source: remember why, count nothing, keep any error streak.
    s.lastError = error;
    s.lastAttemptAt = attempt.at;
    s.consecutiveErrors = 0;
    s.errorStreakSince = null;
    return s;
  }
  day.a += 1;
  s.firstAttemptAt = s.firstAttemptAt ?? attempt.at;
  s.lastAttemptAt = attempt.at;
  if (error) {
    day.e += 1;
    s.lastErrorAt = attempt.at;
    s.lastError = error;
    s.consecutiveErrors += 1;
    s.errorStreakSince = s.errorStreakSince ?? attempt.at;
  } else {
    day.f += Math.max(0, Math.round(attempt.fetched));
    s.lastSuccessAt = attempt.at;
    s.consecutiveErrors = 0;
    s.errorStreakSince = null;
    if (s.lastError && isConfigError(s.lastError)) s.lastError = null;
  }
  s.daily[key] = day;
  // Keep only the last KEEP_DAYS days.
  const cutoff = dayKey(new Date(attempt.at.getTime() - SOURCE_HEALTH_KEEP_DAYS * 86_400_000));
  for (const k of Object.keys(s.daily)) if (k < cutoff) delete s.daily[k];
  return s;
}

function sumDays(state: SourceHealthState, now: Date, days: number) {
  const cutoff = dayKey(new Date(now.getTime() - (days - 1) * 86_400_000));
  let a = 0;
  let f = 0;
  let e = 0;
  for (const [k, d] of Object.entries(state.daily)) {
    if (k >= cutoff && k <= dayKey(now)) {
      a += d.a;
      f += d.f;
      e += d.e;
    }
  }
  return { attempts: a, results: f, errors: e };
}

export type SourceHealthEvaluation = {
  status: SourceHealthStatus;
  results7d: number;
  attempts7d: number;
  errors7d: number;
};

export function evaluateSourceHealth(state: SourceHealthState, now: Date): SourceHealthEvaluation {
  const w = sumDays(state, now, SOURCE_HEALTH_NO_RESULTS_DAYS);
  const base = { results7d: w.results, attempts7d: w.attempts, errors7d: w.errors };
  // The latest thing we know is a configuration problem (cleared by the next successful fetch).
  if (isConfigError(state.lastError)) {
    return { status: 'NOT_CONFIGURED', ...base };
  }
  if (
    state.consecutiveErrors >= SOURCE_HEALTH_ERROR_MIN_ATTEMPTS &&
    state.errorStreakSince &&
    now.getTime() - state.errorStreakSince.getTime() >= SOURCE_HEALTH_ERROR_MIN_HOURS * 3_600_000
  ) {
    return { status: 'ERRORING', ...base };
  }
  const observedMs = state.firstAttemptAt ? now.getTime() - state.firstAttemptAt.getTime() : 0;
  if (
    observedMs >= SOURCE_HEALTH_NO_RESULTS_DAYS * 86_400_000 &&
    w.results === 0 &&
    w.attempts - w.errors > 0
  ) {
    return { status: 'NO_RESULTS', ...base };
  }
  return { status: 'OK', ...base };
}

/** True when an admin notification is due (flagged, and not notified in the last week). */
export function shouldNotifySourceHealth(
  status: SourceHealthStatus,
  lastNotifiedAt: Date | null | undefined,
  now: Date,
): boolean {
  if (status !== 'NO_RESULTS' && status !== 'ERRORING') return false;
  if (!lastNotifiedAt) return true;
  return now.getTime() - lastNotifiedAt.getTime() >= SOURCE_HEALTH_NOTIFY_DAYS * 86_400_000;
}

export function parseSourceDaily(json: string | null | undefined): Record<string, SourceDayStat> {
  try {
    const v = JSON.parse(json || '{}') as Record<string, Partial<SourceDayStat>>;
    const out: Record<string, SourceDayStat> = {};
    for (const [k, d] of Object.entries(v ?? {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
      out[k] = { a: Number(d?.a) || 0, f: Number(d?.f) || 0, e: Number(d?.e) || 0 };
    }
    return out;
  } catch {
    return {};
  }
}

const SOURCE_LABELS: Record<string, { en: string; ar: string }> = {
  reddit: { en: 'Reddit search', ar: 'بحث Reddit' },
  youtube: { en: 'YouTube search', ar: 'بحث يوتيوب' },
  web: { en: 'Web search', ar: 'بحث الويب' },
  x: { en: 'X search', ar: 'بحث X' },
  tiktok: { en: 'TikTok search', ar: 'بحث تيك توك' },
  linkedin: { en: 'LinkedIn search', ar: 'بحث لينكدإن' },
  fb_tagged: { en: 'Facebook tagged posts', ar: 'منشورات فيسبوك المُشار فيها' },
  ig_tags: { en: 'Instagram tags', ar: 'إشارات إنستغرام' },
  ig_hashtag: { en: 'Instagram hashtags', ar: 'وسوم إنستغرام' },
  x_mentions: { en: 'X mentions', ar: 'إشارات X' },
  competitor_youtube: { en: 'Competitor YouTube channel', ar: 'قناة يوتيوب المنافس' },
  competitor_x: { en: 'Competitor X account', ar: 'حساب X للمنافس' },
};

export function sourceLabel(source: string, locale: 'en' | 'ar' = 'en'): string {
  const l = SOURCE_LABELS[source];
  return l ? l[locale] : source;
}
