import { describe, expect, it } from 'vitest';
import { buildCalendarSlots } from './calendar-slots';
import {
  channelsWithOptimalTimes,
  normalizePlanChannel,
  preferredTimesFor,
  preferredTimesFromSlots,
  type OptimalTimeRow,
} from './optimal-plan-times';
import {
  defaultKpiTarget,
  parseKpiUpliftPct,
  previousKpiWindows,
  resolveKpiTarget,
} from './kpi-targets';
import {
  nextWeekStartKey,
  normalizePlanFormat,
  reviewPlanAdjustments,
  type NextWeekPlanItem,
} from './review-apply';
import { computeContentGaps, contentGapsText } from './content-gaps';
import { textStems } from '../listening/topics';
import { buildStrategyEvidencePack, evidencePackText } from './evidence-pack';
import type { MonthlyReviewFinding } from './monthly-review';

const slot = (over: Partial<OptimalTimeRow> = {}): OptimalTimeRow => ({
  network: 'INSTAGRAM',
  dayOfWeek: 1,
  minuteOfDay: 19 * 60,
  rank: 1,
  score: 0.9,
  confidence: 0.7,
  source: 'model',
  ...over,
});

describe('optimal plan times', () => {
  it('keeps only measured (model) slots with enough confidence, best rank first', () => {
    const times = preferredTimesFromSlots([
      slot({ rank: 2, minuteOfDay: 12 * 60 + 30 }),
      slot(),
      slot({ source: 'prior', minuteOfDay: 9 * 60 }),
      slot({ confidence: 0.05, minuteOfDay: 8 * 60 }),
      slot({ network: 'linkedin', dayOfWeek: 2, minuteOfDay: 9 * 60 + 15 }),
    ]);
    expect(times.instagram?.[1]).toEqual(['19:00', '12:30']);
    expect(times.linkedin?.[2]).toEqual(['09:15']);
    expect(channelsWithOptimalTimes(times)).toEqual(['instagram', 'linkedin']);
    // 2027-01-04 is a Monday (weekday 1)
    expect(preferredTimesFor(times, 'Instagram', '2027-01-04')).toEqual(['19:00', '12:30']);
    expect(preferredTimesFor(times, 'instagram', '2027-01-05')).toEqual([]);
    expect(normalizePlanChannel('Twitter')).toBe('x');
  });

  it('calendar slots use measured times by default and fall back to default hours', () => {
    const base = {
      cadence: [
        { channel: 'instagram', posts_per_week: 1, formats: ['reel'] },
        { channel: 'linkedin', posts_per_week: 1, formats: [] },
      ],
      pillars: [{ key: 'edu', share_target_pct: 100 }],
      startDate: '2027-01-04',
      weeks: 1,
      timezone: 'Asia/Jerusalem',
    };
    const plain = buildCalendarSlots(base);
    expect(plain.slots.every((s) => s.time_source === undefined)).toBe(true);
    const optimal = buildCalendarSlots({
      ...base,
      preferredTimes: preferredTimesFromSlots([slot()]),
    });
    const ig = optimal.slots.find((s) => s.channel === 'instagram')!;
    const li = optimal.slots.find((s) => s.channel === 'linkedin')!;
    // 19:00 Asia/Jerusalem (UTC+2 in January) = 17:00Z
    expect(ig.planned_at).toBe('2027-01-04T17:00:00.000Z');
    expect(ig.time_source).toBe('optimal');
    expect(li.time_source).toBe('default');
    expect(new Set(optimal.slots.map((s) => s.planned_at)).size).toBe(optimal.slots.length);
  });
});

describe('dynamic KPI targets', () => {
  it('previous windows have the same length and end right before the window', () => {
    const w = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') };
    const prev = previousKpiWindows(w, 2);
    expect(prev).toHaveLength(2);
    expect(prev[0]!.to.getTime()).toBe(w.from.getTime() - 1);
    expect(prev[0]!.to.getTime() - prev[0]!.from.getTime()).toBe(
      w.to.getTime() - w.from.getTime() - 1,
    );
    expect(prev[1]!.to.getTime()).toBeLessThan(prev[0]!.from.getTime());
  });

  it('AUTO uses the median baseline + uplift once there is enough history', () => {
    const r = resolveKpiTarget({
      metric: 'engagements',
      mode: 'AUTO',
      staticTarget: 5000,
      history: [900, 1100, 1000],
      upliftPct: 10,
    });
    expect(r).toMatchObject({
      source: 'dynamic',
      baseline: 1000,
      target: 1100,
      history_windows: 3,
    });
    const pct = resolveKpiTarget({
      metric: 'engagement_rate',
      mode: 'AUTO',
      staticTarget: null,
      history: [3.1, null, 2.9],
    });
    expect(pct.source).toBe('dynamic');
    expect(pct.target).toBe(3.3);
    const cap = resolveKpiTarget({
      metric: 'publish_rate',
      mode: 'AUTO',
      staticTarget: null,
      history: [98, 99],
    });
    expect(cap.target).toBe(100);
  });

  it('new brands fall back to the typed target, then a plan default, then none', () => {
    expect(
      resolveKpiTarget({ metric: 'reach', mode: 'AUTO', staticTarget: 20000, history: [5000] }),
    ).toMatchObject({ source: 'static_fallback', target: 20000 });
    expect(
      resolveKpiTarget({
        metric: 'posts_published',
        mode: 'AUTO',
        staticTarget: null,
        history: [null, null, null],
        fallback: defaultKpiTarget('posts_published', { postsPerWeek: 3, days: 30 }),
      }),
    ).toMatchObject({ source: 'default', target: 13 });
    expect(
      resolveKpiTarget({ metric: 'reach', mode: 'AUTO', staticTarget: null, history: [] }),
    ).toMatchObject({ source: 'none', target: null });
    expect(defaultKpiTarget('publish_rate', { days: 30 })).toBe(90);
    expect(defaultKpiTarget('reach', { days: 30 })).toBeNull();
  });

  it('FIXED pins the typed target even with history; zero baselines never become targets', () => {
    expect(
      resolveKpiTarget({
        metric: 'reach',
        mode: 'FIXED',
        staticTarget: 700,
        history: [1000, 1200],
      }),
    ).toMatchObject({ source: 'fixed', target: 700, baseline: 1100 });
    expect(
      resolveKpiTarget({
        metric: 'posts_published',
        mode: 'AUTO',
        staticTarget: 8,
        history: [0, 0],
      }),
    ).toMatchObject({ source: 'static_fallback', target: 8 });
    expect(parseKpiUpliftPct('25')).toBe(25);
    expect(parseKpiUpliftPct('abc')).toBe(10);
    expect(parseKpiUpliftPct('500')).toBe(10);
  });
});

const weekStart = new Date('2027-01-04T00:00:00Z');
const item = (id: string, over: Partial<NextWeekPlanItem> = {}): NextWeekPlanItem => ({
  id,
  channel: 'instagram',
  content_type: 'POST',
  pillar_key: 'edu',
  planned_at: '2027-01-04T10:00:00.000Z',
  editable: true,
  ...over,
});
const f = (
  code: MonthlyReviewFinding['code'],
  subject: string,
  facts: MonthlyReviewFinding['facts'] = {},
): MonthlyReviewFinding => ({ code, severity: 'warn', subject, facts });
const context = {
  pillars: [
    { key: 'edu', name_en: 'Education', name_ar: 'تعليم' },
    { key: 'promo', name_en: 'Promotions', name_ar: 'عروض' },
  ],
  cadence: [{ channel: 'instagram', posts_per_week: 4, formats: ['reel', 'post', 'carousel'] }],
};

describe('apply monthly review to next week', () => {
  it('next week starts on the following Monday', () => {
    expect(nextWeekStartKey('2026-12-14')).toBe('2026-12-21'); // Monday → next Monday
    expect(nextWeekStartKey('2026-12-17')).toBe('2026-12-21'); // Thursday
    expect(nextWeekStartKey('2026-12-20')).toBe('2026-12-21'); // Sunday
    expect(normalizePlanFormat('Reels')).toBe('REEL');
    expect(normalizePlanFormat('video')).toBe('REEL');
    expect(normalizePlanFormat('podcast')).toBeNull();
  });

  it('swaps weak-format drafts to the top format and never touches locked posts', () => {
    const out = reviewPlanAdjustments({
      findings: [f('PERFORMANCE_TOP_FORMAT', 'REEL'), f('PERFORMANCE_WEAK_FORMAT', 'STATIC')],
      items: [
        item('a', { content_type: 'STATIC' }),
        item('b', { content_type: 'STATIC', planned_at: '2027-01-05T10:00:00.000Z' }),
        item('c', { content_type: 'STATIC', planned_at: '2027-01-06T10:00:00.000Z' }),
        item('locked', { content_type: 'STATIC', editable: false }),
      ],
      context,
      weekStart,
    });
    const swaps = out.filter((a) => a.kind === 'format_swap');
    expect(swaps.map((s) => s.kind === 'format_swap' && [s.content_id, s.to])).toEqual([
      ['a', 'REEL'],
      ['b', 'REEL'],
    ]);
  });

  it('respects channel formats and reports why a finding was not applied', () => {
    const out = reviewPlanAdjustments({
      findings: [f('PERFORMANCE_TOP_FORMAT', 'STORY'), f('KPI_BEHIND', 'Reach')],
      items: [item('a')],
      context,
      weekStart,
    });
    expect(out).toEqual([
      {
        kind: 'skipped',
        finding: 'PERFORMANCE_TOP_FORMAT',
        subject: 'STORY',
        reason: 'no_editable_slot',
      },
      { kind: 'skipped', finding: 'KPI_BEHIND', subject: 'Reach', reason: 'not_plan_actionable' },
    ]);
  });

  it('moves one draft from an over-delivered pillar to an under-delivered / top pillar', () => {
    const out = reviewPlanAdjustments({
      findings: [
        f('PILLAR_DRIFT', 'promo', { drift_pct: 25 }),
        f('PERFORMANCE_TOP_PILLAR', 'Education'),
      ],
      items: [
        item('p1', { pillar_key: 'promo' }),
        item('p2', { pillar_key: 'promo', planned_at: '2027-01-05T10:00:00.000Z' }),
        item('e1', { pillar_key: 'edu', planned_at: '2027-01-06T10:00:00.000Z' }),
      ],
      context,
      weekStart,
    });
    const shifts = out.filter((a) => a.kind === 'pillar_shift');
    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toMatchObject({ content_id: 'p1', from: 'promo', to: 'edu' });
  });

  it('fills a cadence shortfall up to the weekly cadence on the emptiest days', () => {
    const out = reviewPlanAdjustments({
      findings: [f('CADENCE_SHORTFALL', 'Instagram', { expected: 16, published: 6 })],
      items: [item('a'), item('b', { planned_at: '2027-01-06T10:00:00.000Z' })],
      context,
      weekStart,
    });
    const adds = out.filter((a) => a.kind === 'add_slot');
    expect(adds).toHaveLength(2);
    expect(adds.map((a) => a.kind === 'add_slot' && a.day_offset)).toEqual([1, 3]);
    expect(adds.every((a) => a.kind === 'add_slot' && a.channel === 'instagram')).toBe(true);
    // A full week adds nothing.
    const full = reviewPlanAdjustments({
      findings: [f('CADENCE_MISSED', 'instagram')],
      items: ['a', 'b', 'c', 'd'].map((id) => item(id)),
      context,
      weekStart,
    });
    expect(full).toEqual([
      {
        kind: 'skipped',
        finding: 'CADENCE_MISSED',
        subject: 'instagram',
        reason: 'week_already_full',
      },
    ]);
  });

  it('is deterministic and does not mutate its input', () => {
    const items = [item('p1', { pillar_key: 'promo' }), item('p2', { pillar_key: 'promo' })];
    const input = {
      findings: [f('PILLAR_DRIFT', 'edu', { drift_pct: -30 })],
      items,
      context,
      weekStart,
    };
    const a = reviewPlanAdjustments(input);
    const b = reviewPlanAdjustments(input);
    expect(a).toEqual(b);
    expect(items[0]!.pillar_key).toBe('promo');
  });
});

describe('content gaps', () => {
  const clusters = [
    {
      key: 'c1',
      kind: 'QUESTION' as const,
      label: 'delivery time to riyadh',
      terms: ['delivery', 'riyadh'],
      mentions: 12,
      trend: 'up' as const,
      trendPct: 40,
      examples: [{ text: 'how long is delivery to riyadh?' }],
    },
    {
      key: 'c2',
      kind: 'TOPIC' as const,
      label: 'vitamin serum',
      terms: ['vitamin', 'serum'],
      mentions: 8,
      trend: 'flat' as const,
      trendPct: 0,
    },
    {
      key: 'c3',
      kind: 'COMPLAINT' as const,
      label: 'late orders',
      terms: ['late', 'order'],
      mentions: 30,
      trend: 'up' as const,
      trendPct: 10,
    },
    {
      key: 'c4',
      kind: 'TOPIC' as const,
      label: 'tiny',
      terms: ['tiny'],
      mentions: 1,
      trend: 'flat' as const,
      trendPct: 0,
    },
  ];
  it('ranks uncovered demand first and skips complaints / low-signal clusters', () => {
    const gaps = computeContentGaps({
      clusters,
      trends: [{ term: 'sunscreen', recent: 80, changePct: 60, rising: [] }],
      docs: [
        { id: 'p1', text: 'Our new Vitamin C serum is here', state: 'published' },
        { id: 'p2', text: 'Vitamin serum routine for winter', state: 'planned' },
      ],
    });
    expect(gaps.map((g) => [g.key, g.status])).toEqual([
      ['trend:sunscreen', 'gap'],
      ['cluster:c1', 'gap'],
    ]);
    expect(gaps[1]).toMatchObject({ kind: 'question', rising: true, published_posts: 0 });
    const all = computeContentGaps({ clusters, docs: [], includeCovered: true });
    expect(all.find((g) => g.key === 'cluster:c3')).toBeUndefined();
    expect(all.find((g) => g.key === 'cluster:c4')).toBeUndefined();
    const covered = computeContentGaps({
      clusters,
      docs: [
        { id: 'p1', text: 'Our new Vitamin C serum is here', state: 'published' },
        { id: 'p2', text: 'Vitamin serum routine for winter', state: 'planned' },
      ],
      includeCovered: true,
    }).find((g) => g.key === 'cluster:c2');
    expect(covered).toMatchObject({ status: 'covered', published_posts: 1, planned_posts: 1 });
  });

  it('matches Arabic text after normalization', () => {
    const gaps = computeContentGaps({
      clusters: [
        {
          key: 'ar',
          kind: 'TOPIC',
          label: 'توصيل الرياض',
          terms: [...textStems('توصيل الرياض')],
          mentions: 5,
          trend: 'flat',
          trendPct: 0,
        },
      ],
      docs: [{ id: 'p1', text: 'التوصيل إلى الرياض خلال يومين فقط', state: 'published' }],
      includeCovered: true,
    });
    expect(gaps[0]).toMatchObject({ key: 'cluster:ar', status: 'thin', published_posts: 1 });
    const none = computeContentGaps({
      clusters: [
        { key: 'x', kind: 'TOPIC', label: 'x', terms: [], mentions: 5, trend: 'flat', trendPct: 0 },
      ],
      docs: [],
    });
    expect(none).toEqual([]); // no terms → not a measurable topic
  });

  it('feeds the evidence pack and its prompt text', () => {
    const gaps = computeContentGaps({ clusters, docs: [] });
    expect(contentGapsText(gaps)).toContain('Q: delivery time to riyadh (12 mentions, no posts)');
    const pack = buildStrategyEvidencePack({
      now: new Date('2026-12-14T10:00:00Z'),
      windowDays: 60,
      scored: [],
      contentGaps: gaps,
    });
    expect(pack?.content_gaps?.length).toBe(2);
    expect(evidencePackText(pack)).toContain('Content gaps');
    expect(
      buildStrategyEvidencePack({ now: new Date(), windowDays: 60, scored: [], contentGaps: [] }),
    ).toBeNull();
  });
});
