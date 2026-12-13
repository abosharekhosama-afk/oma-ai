import { describe, expect, it } from 'vitest';
import { matchRequirements } from '../../apps/api/src/common/guards/capabilities.guard';
import { answerContentHref, clusterTrendText } from '../../apps/web/src/lib/listening-api';

describe('capability map', () => {
  it('maps the listening topics route and the generation-context route (deny-by-default guard)', () => {
    expect(matchRequirements('GET', '/api/v1/listening/topics')).toEqual(['content.read']);
    expect(matchRequirements('GET', '/api/v1/content/abc123/ai/generation-context')).toEqual([
      'content.read',
    ]);
  });
});

describe('listening topics UI helpers', () => {
  it('shows an arrow, with the percent when known', () => {
    expect(clusterTrendText({ trend: 'up', trend_pct: 40 })).toBe('↑ 40%');
    expect(clusterTrendText({ trend: 'down', trend_pct: -25 })).toBe('↓ 25%');
    expect(clusterTrendText({ trend: 'flat', trend_pct: 0 })).toBe('→ 0%');
    expect(clusterTrendText({ trend: 'new', trend_pct: null })).toBe('★');
  });

  it('builds the "create content that answers" link prefilled with the question', () => {
    const href = answerContentHref('b1', '  هل  يناسب البشرة الدهنية؟ ');
    const u = new URL(href, 'http://x');
    expect(u.pathname).toBe('/app/content');
    expect(u.searchParams.get('create')).toBe('1');
    expect(u.searchParams.get('brand')).toBe('b1');
    expect(u.searchParams.get('answer')).toBe('هل يناسب البشرة الدهنية؟');
    expect(answerContentHref(null, 'q?')).not.toContain('brand=');
  });
});
