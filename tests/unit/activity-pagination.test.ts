import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_DEFAULT_LIMIT,
  ACTIVITY_MAX_LIMIT,
  categoryForAction,
  categoryWhere,
  clampActivityLimit,
  decodeActivityCursor,
  encodeActivityCursor,
  keysetWhere,
} from '../../apps/api/src/audit/activity-pagination';

describe('activity keyset pagination', () => {
  it('round-trips a cursor carrying occurredAt and id', () => {
    const at = new Date('2026-12-05T10:00:00.123Z');
    const token = encodeActivityCursor({ occurredAt: at, id: '01HXYZ.with.dots' });
    expect(decodeActivityCursor(token)).toEqual({ at, id: '01HXYZ.with.dots' });
  });

  it('accepts a legacy bare-id cursor and ignores an empty one', () => {
    expect(decodeActivityCursor('01HLEGACYID')).toEqual({ legacyId: '01HLEGACYID' });
    expect(decodeActivityCursor(undefined)).toBeNull();
    expect(decodeActivityCursor('')).toBeNull();
  });

  it('orders ties on occurredAt by id', () => {
    const at = new Date('2026-12-05T10:00:00Z');
    expect(keysetWhere({ at, id: 'b' })).toEqual({
      OR: [{ occurredAt: { lt: at } }, { occurredAt: at, id: { lt: 'b' } }],
    });
  });

  it('clamps the page size', () => {
    expect(clampActivityLimit(undefined)).toBe(ACTIVITY_DEFAULT_LIMIT);
    expect(clampActivityLimit('abc')).toBe(ACTIVITY_DEFAULT_LIMIT);
    expect(clampActivityLimit('0')).toBe(ACTIVITY_DEFAULT_LIMIT);
    expect(clampActivityLimit('10')).toBe(10);
    expect(clampActivityLimit('100000')).toBe(ACTIVITY_MAX_LIMIT);
  });
});

describe('activity category filter', () => {
  it('keeps the category priority used for labels', () => {
    expect(categoryForAction('membership.invited')).toBe('members');
    expect(categoryForAction('content.approved')).toBe('approvals');
    expect(categoryForAction('content.created')).toBe('content');
    expect(categoryForAction('tenant.updated')).toBe('settings');
    expect(categoryForAction('mail.sent')).toBe('other');
  });

  it('builds no filter for all/unknown categories and a SQL filter otherwise', () => {
    expect(categoryWhere(undefined)).toBeNull();
    expect(categoryWhere('nope')).toBeNull();
    expect(categoryWhere('members')).toBeTruthy();
    expect(JSON.stringify(categoryWhere('content'))).toContain('"NOT"');
    expect(JSON.stringify(categoryWhere('other'))).toContain('"NOT"');
  });
});
