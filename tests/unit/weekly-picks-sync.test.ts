import { describe, expect, it } from 'vitest';
import {
  weeklyPicksSyncEnabled,
  weeklyPicksTargetWeek,
} from '../../apps/worker/src/brand/weekly-picks-sync';

describe('weekly picks sync (phase 3 worker tick)', () => {
  it('targets next Monday only within the lead window', () => {
    // Sunday 12:00 UTC → next Monday is 12h away.
    expect(weeklyPicksTargetWeek(new Date('2026-12-13T12:00:00Z'), 3)?.toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
    // Friday 00:00 → exactly 3 days away.
    expect(weeklyPicksTargetWeek(new Date('2026-12-11T00:00:00Z'), 3)?.toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
    // Wednesday → nothing due yet.
    expect(weeklyPicksTargetWeek(new Date('2026-12-09T12:00:00Z'), 3)).toBeNull();
    // Monday morning → next Monday is ~7 days away.
    expect(weeklyPicksTargetWeek(new Date('2026-12-14T01:00:00Z'), 6)).toBeNull();
  });

  it('is on by default and can be disabled', () => {
    expect(weeklyPicksSyncEnabled({})).toBe(true);
    expect(weeklyPicksSyncEnabled({ WEEKLY_PICKS_AUTO_SYNC: 'false' })).toBe(false);
    expect(weeklyPicksSyncEnabled({ WEEKLY_PICKS_AUTO_SYNC: '0' })).toBe(false);
  });
});
