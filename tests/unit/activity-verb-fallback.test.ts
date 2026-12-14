import { describe, expect, it } from 'vitest';
import { activityVerb } from '../../apps/web/src/components/activity/activity-feed-item';

const catalog: Record<string, string> = {
  'activity.verb.media_uploaded': 'رفع وسائط',
  'activity.verb.fallback': 'أجرى تغييراً',
};
const t = (key: string) => catalog[key] ?? key;

describe('activityVerb (OMA-015)', () => {
  it('uses the localized verb when the action has one', () => {
    expect(activityVerb(t, { action: 'media.uploaded', title: 'Media uploaded' })).toBe(
      'رفع وسائط',
    );
  });

  it('falls back to a readable localized phrase, never the English server title or raw key', () => {
    const verb = activityVerb(t, { action: 'some.future_action', title: 'Some future action' });
    expect(verb).toBe('أجرى تغييراً');
    expect(verb).not.toContain('activity.verb');
  });
});
