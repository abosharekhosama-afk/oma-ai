import { describe, expect, it } from 'vitest';
import { calendarMonthRange } from '../../apps/web/src/lib/content-api';

describe('calendarMonthRange', () => {
  it('pads a week each side of the visible month', () => {
    const { from, to } = calendarMonthRange(2026, 11);
    expect(from).toBe('2026-11-24T00:00:00.000Z');
    expect(to).toBe('2027-01-08T00:00:00.000Z');
  });
  it('handles January spill into previous year', () => {
    const { from } = calendarMonthRange(2027, 0);
    expect(from).toBe('2026-12-25T00:00:00.000Z');
  });
});
