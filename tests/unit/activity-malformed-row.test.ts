import { describe, expect, it } from 'vitest';
import {
  activityVerb,
  fullTime,
  relativeTime,
} from '../../apps/web/src/components/activity/activity-feed-item';
import { normalizeActivityItem } from '../../apps/web/src/lib/activity-api';
import {
  categoryForAction,
  encodeActivityCursor,
} from '../../apps/api/src/audit/activity-pagination';

/**
 * Regression: the Activity page rendered the 500 error boundary («حدث خطأ ما»)
 * whenever the feed had rows. Root cause: the tooltip formatter combined
 * dateStyle/timeStyle with timeZoneName, which Intl rejects with TypeError on
 * every row. The malformed-row guards below keep legacy rows (null action,
 * missing/invalid date, target without a name) from doing the same.
 */
describe('activity feed malformed rows', () => {
  const t = (key: string) => (key === 'activity.verb.fallback' ? 'made a change' : key);

  it('does not throw on a null action', () => {
    expect(activityVerb(t, { action: null as never, title: '' })).toBe('made a change');
    expect(categoryForAction(null)).toBe('other');
    expect(categoryForAction(undefined)).toBe('other');
  });

  it('does not throw on a missing/invalid date (Intl RangeError)', () => {
    expect(fullTime('', 'ar')).toBe('');
    expect(fullTime(null, 'en')).toBe('');
    expect(fullTime('not-a-date', 'ar')).toBe('');
    expect(relativeTime('', 'ar')).toBe('');
    expect(fullTime('2026-12-19T10:00:00Z', 'en')).not.toBe('');
  });

  it('normalizes a legacy row into a render-safe item', () => {
    const item = normalizeActivityItem({
      id: 'evt-1',
      at: null as never,
      action: null as never,
      actor_name: null as never,
      target: { type: 'content', href: '/app/content?item=x', name: null as never },
    });
    expect(item.at).toBe('');
    expect(item.action).toBe('');
    expect(item.actor_name).toBe('Someone');
    expect(item.target?.name).toEqual({ en: '', ar: '' });
    expect(normalizeActivityItem(null).id).toBe('');
    expect(normalizeActivityItem({ id: 'e', target: { href: '' } as never }).target).toBeNull();
  });

  it('keeps a well-formed row untouched', () => {
    const item = normalizeActivityItem({
      id: 'evt-2',
      at: '2026-12-19T10:00:00.000Z',
      action: 'content.approved',
      category: 'approvals',
      title: 'Content Approved',
      summary: 'Content Approved',
      actor_name: 'Osama',
      target: {
        type: 'content',
        href: '/app/content?item=y',
        name: { en: 'Post', ar: 'منشور' },
      },
    });
    expect(item.actor_name).toBe('Osama');
    expect(item.target?.name).toEqual({ en: 'Post', ar: 'منشور' });
  });

  it('cursor encoding survives an invalid timestamp', () => {
    expect(encodeActivityCursor({ occurredAt: new Date(Number.NaN), id: 'evt-3' })).toBe('evt-3');
  });
});
