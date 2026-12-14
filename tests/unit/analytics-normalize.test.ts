import { describe, expect, it } from 'vitest';
import {
  normalizeContentOverview,
  normalizeSocialOverview,
  normalizeWorkAnalytics,
} from '../../apps/web/src/lib/analytics-api';

/**
 * OMA-001: web/API deploy skew. The pre-measured-social API returned a
 * placeholder social object; the new client dereferenced social.kpis and
 * crashed the whole analytics page. Normalizers must coerce partial
 * payloads to honest empty shapes.
 */
describe('analytics payload normalization (OMA-001)', () => {
  it('placeholder social shape becomes a full not-connected overview', () => {
    const social = normalizeSocialOverview({
      connected: false,
      unavailable: ['followers', 'impressions', 'engagements', 'engagement_rate'],
    });
    expect(social.connected).toBe(false);
    expect(social.kpis.reach.value).toBeNull();
    expect(social.kpis.followers.value).toBeNull();
    expect(social.series).toEqual([]);
    expect(social.by_network).toEqual([]);
    expect(social.posts_measured).toBe(0);
    expect(social.unavailable).toContain('followers');
  });

  it('missing social entirely is treated as not connected', () => {
    const social = normalizeSocialOverview(undefined);
    expect(social.connected).toBe(false);
    expect(social.kpis.engagement_rate.value).toBeNull();
  });

  it('content overview with placeholder social and missing arrays does not throw', () => {
    const data = normalizeContentOverview({
      range: { from: '2026-11-15', to: '2026-12-14', period: '30', granularity: 'day' },
      kpis: { posts: { value: 8, previous: 0, delta: null } },
      social: { connected: false, unavailable: ['followers'] },
    });
    expect(data.kpis.posts.value).toBe(8);
    expect(data.kpis.comments.value).toBe(0);
    expect(data.series).toEqual([]);
    expect(data.channels).toEqual([]);
    expect(data.top_content).toEqual({ comments: [], approvals: [] });
    expect(data.content.rows).toEqual([]);
    expect(data.filters.available_channels).toEqual([]);
    expect(data.social.kpis.reach.value).toBeNull();
  });

  it('core-shape-missing payload throws for the error state instead of rendering', () => {
    expect(() => normalizeContentOverview({})).toThrow();
    expect(() => normalizeContentOverview(null)).toThrow();
    expect(() => normalizeWorkAnalytics({})).toThrow();
  });

  it('work analytics partial payload gets empty approvals/on-time/team', () => {
    const work = normalizeWorkAnalytics({
      range: { from: '2026-11-15', to: '2026-12-14' },
      content: { total: 0, by_status: {}, by_channel: {} },
    });
    expect(work.approvals.content.avg_hours_to_approval).toBeNull();
    expect(work.on_time.overdue_posts).toBe(0);
    expect(work.on_time.task_on_time_rate).toBeNull();
    expect(work.team).toEqual([]);
    expect(work.social.connected).toBe(false);
  });
});
