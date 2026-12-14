import { describe, expect, it } from 'vitest';
import {
  moveInstantToDayPreservingWallTime,
  parseScheduleInstant,
  wallClockTimeInTimezone,
  wallTimeToIso,
} from './schedule-time';

describe('schedule-time', () => {
  it('wallTimeToIso builds a real ISO instant in the brand timezone', () => {
    expect(wallTimeToIso('2026-10-28T14:30', 'Asia/Dubai')).toBe('2026-10-28T10:30:00.000Z');
    expect(wallTimeToIso('2026-10-28', 'Asia/Dubai')).toBe('2026-10-28T06:00:00.000Z');
    expect(wallTimeToIso('2026-07-01 09:00', 'Asia/Jerusalem')).toBe('2026-07-01T06:00:00.000Z');
  });

  it('dragging to another day preserves the wall-clock time in the brand timezone (OMA-008)', () => {
    // Planned 2026-12-16 18:00 Asia/Jerusalem (UTC+2) = 16:00Z.
    const planned = wallTimeToIso('2026-12-16T18:00', 'Asia/Jerusalem');
    expect(planned).toBe('2026-12-16T16:00:00.000Z');
    const moved = moveInstantToDayPreservingWallTime(planned, '2026-12-17', 'Asia/Jerusalem');
    expect(moved).toBe('2026-12-17T16:00:00.000Z');
    expect(wallClockTimeInTimezone(moved, 'Asia/Jerusalem')).toBe('18:00');
    // Same instant read in Dubai is 20:00; moving under Dubai keeps 20:00 Dubai.
    const movedDubai = moveInstantToDayPreservingWallTime(planned, '2026-12-17', 'Asia/Dubai');
    expect(wallClockTimeInTimezone(movedDubai, 'Asia/Dubai')).toBe('20:00');
    // No existing instant: falls back to the default 10:00 wall time.
    expect(moveInstantToDayPreservingWallTime(null, '2026-12-17', 'Asia/Jerusalem')).toBe(
      '2026-12-17T08:00:00.000Z',
    );
    expect(wallClockTimeInTimezone('not-a-date', 'Asia/Jerusalem')).toBeNull();
  });

  it('parseScheduleInstant accepts wall time and absolute ISO', () => {
    const wall = parseScheduleInstant('2026-10-28T14:30', 'Asia/Dubai');
    expect(wall?.toISOString()).toBe('2026-10-28T10:30:00.000Z');
    const abs = parseScheduleInstant('2026-10-28T10:30:00.000Z', 'Asia/Dubai');
    expect(abs?.toISOString()).toBe('2026-10-28T10:30:00.000Z');
  });
});
