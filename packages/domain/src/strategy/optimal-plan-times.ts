/**
 * Phase 4: optimal posting times for plan slots, from the brand's OWN engagement data
 * (OptimalTimeSlot rows computed by the worker). Industry priors ("prior" rows) are ignored here:
 * a plan slot only moves when the brand's measured data says so; otherwise the default hours stay.
 */

export type OptimalTimeRow = {
  network: string;
  /** Local weekday, Sunday = 0 (account/brand timezone). */
  dayOfWeek: number;
  /** Local minute of day (0–1439). */
  minuteOfDay: number;
  rank: number;
  score: number;
  confidence: number;
  /** "model" = measured from the brand's posts; "prior" = industry prior (ignored). */
  source: string;
};

/** channel (normalized) → weekday (0–6) → local HH:MM, best first. */
export type PreferredTimes = Record<string, Record<number, string[]>>;

export const OPTIMAL_PLAN_TIMES = {
  /** Slots below this confidence are treated as noise. */
  minConfidence: 0.2,
  /** Hours kept per channel + weekday. */
  perDay: 3,
} as const;

const CHANNEL_ALIASES: Record<string, string> = {
  twitter: 'x',
  'x (twitter)': 'x',
  fb: 'facebook',
  ig: 'instagram',
  insta: 'instagram',
  li: 'linkedin',
  tt: 'tiktok',
};

/** Lowercase network/channel key so plan cadence channels match connected page networks. */
export function normalizePlanChannel(channel: string | null | undefined): string {
  const key = String(channel ?? '')
    .trim()
    .toLowerCase();
  return CHANNEL_ALIASES[key] ?? key;
}

function hhmm(minutes: number): string {
  const m = Math.max(0, Math.min(1439, Math.round(minutes)));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/** Measured ("model") slots → preferred local times per channel and weekday. */
export function preferredTimesFromSlots(
  rows: ReadonlyArray<OptimalTimeRow>,
  opts: { minConfidence?: number; perDay?: number } = {},
): PreferredTimes {
  const minConfidence = opts.minConfidence ?? OPTIMAL_PLAN_TIMES.minConfidence;
  const perDay = opts.perDay ?? OPTIMAL_PLAN_TIMES.perDay;
  const usable = rows
    .filter(
      (r) =>
        r.source === 'model' &&
        Number.isFinite(r.minuteOfDay) &&
        r.dayOfWeek >= 0 &&
        r.dayOfWeek <= 6 &&
        (r.confidence ?? 0) >= minConfidence,
    )
    .sort((a, b) => a.rank - b.rank || b.score - a.score || a.minuteOfDay - b.minuteOfDay);
  const out: PreferredTimes = {};
  for (const r of usable) {
    const channel = normalizePlanChannel(r.network);
    if (!channel) continue;
    const days = (out[channel] ??= {});
    const list = (days[r.dayOfWeek] ??= []);
    const time = hhmm(r.minuteOfDay);
    if (list.length < perDay && !list.includes(time)) list.push(time);
  }
  return out;
}

/** Local weekday (Sunday = 0) of a YYYY-MM-DD date key. */
export function weekdayOfDateKey(dateKey: string): number {
  return new Date(dateKey + 'T00:00:00.000Z').getUTCDay();
}

/** Preferred times for one channel on one date; empty when the brand has no measured slots. */
export function preferredTimesFor(
  times: PreferredTimes | null | undefined,
  channel: string,
  dateKey: string,
): string[] {
  if (!times) return [];
  return times[normalizePlanChannel(channel)]?.[weekdayOfDateKey(dateKey)] ?? [];
}

/** Channels that have at least one measured time (for UI + calendar summary). */
export function channelsWithOptimalTimes(times: PreferredTimes | null | undefined): string[] {
  if (!times) return [];
  return Object.keys(times)
    .filter((c) => Object.values(times[c] ?? {}).some((l) => l.length > 0))
    .sort();
}
