/**
 * Used only when neither the brand nor the user/workspace setting has a
 * valid IANA timezone. Matches the workspace-setting and user-preference
 * defaults (Asia/Jerusalem); the previous Asia/Dubai value leaked into
 * schedule surfaces as if it were the brand's timezone.
 */
export const FALLBACK_SCHEDULE_TZ = 'Asia/Jerusalem';

function tzOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - (at.getTime() - at.getMilliseconds());
}

export function isValidIanaTimezone(tz: string | null | undefined): tz is string {
  if (!tz?.trim()) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wall-clock UI value → UTC ISO instant, interpreted in the brand timezone.
 * Accepts "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm" / space-separated time.
 */
export function wallTimeToIso(
  value: string | null | undefined,
  timeZone: string,
  defaultTime = '10:00',
): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  const [dh, dm] = defaultTime.split(':');
  const h = Number(m[4] ?? dh);
  const mi = Number(m[5] ?? dm);
  const guess = Date.UTC(Number(y), Number(mo) - 1, Number(d), h, mi);
  if (Number.isNaN(guess)) return null;
  const check = new Date(guess);
  if (check.getUTCDate() !== Number(d) || check.getUTCMonth() !== Number(mo) - 1) return null;
  let t = guess - tzOffsetMs(new Date(guess), timeZone);
  const off2 = tzOffsetMs(new Date(t), timeZone);
  if (guess - off2 !== t) t = guess - off2;
  return new Date(t).toISOString();
}

/** Wall-clock "HH:mm" of an instant in the given timezone, or null when unparseable. */
export function wallClockTimeInTimezone(
  iso: string | null | undefined,
  timeZone: string,
): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(d);
    const hour = parts.find((p) => p.type === 'hour')?.value;
    const minute = parts.find((p) => p.type === 'minute')?.value;
    if (!hour || !minute) return null;
    return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  } catch {
    return null;
  }
}

/**
 * Move an instant to another calendar day (`YYYY-MM-DD`) keeping its wall-clock
 * time in the brand timezone. Dragging a post across days must never change
 * the time of day it was planned/scheduled for (OMA-008). Falls back to the
 * `wallTimeToIso` default time when there is no existing instant to preserve.
 */
export function moveInstantToDayPreservingWallTime(
  existingIso: string | null | undefined,
  dayKey: string,
  timeZone: string,
): string | null {
  const time = wallClockTimeInTimezone(existingIso, timeZone);
  return wallTimeToIso(time ? `${dayKey}T${time}` : dayKey, timeZone);
}

/** Parse schedule input: absolute ISO (Z/offset) or wall time in brand TZ. */
export function parseScheduleInstant(raw: string, timeZone: string): Date | null {
  const value = raw.trim();
  if (!value) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const iso = wallTimeToIso(value, timeZone);
  return iso ? new Date(iso) : null;
}
