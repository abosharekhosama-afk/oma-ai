import { describe, expect, it } from 'vitest';
import {
  adaptCopyForPlatform,
  agentKeyUsable,
  detectAnomalies,
  evergreenPlan,
  expandPostingSlots,
  fillSlotsFromQueue,
  forecastWeekly,
  learnHashtagGroups,
  negativeWave,
  performanceBoard,
  proposeBulkReschedule,
  schedulerCsv,
  smartCalendar,
  validateAgentScopes,
  winningTemplates,
  type DailyMetric,
  type PostingSlotRule,
} from './scheduler-intelligence';
import { buildActivityHeatmap, type TimingObservation } from './publish-timing';

const NOW = new Date('2026-12-22T08:00:00.000Z'); // Tuesday
const rules: PostingSlotRule[] = [
  { id: 'r1', platform: 'instagram', dayOfWeek: 3, timeLocal: '18:00', enabled: true },
  { id: 'r2', platform: 'instagram', dayOfWeek: 5, timeLocal: '18:00', enabled: true },
  { id: 'r3', platform: 'x', dayOfWeek: 3, timeLocal: '09:00', enabled: true },
  { id: 'r4', platform: 'x', dayOfWeek: 3, timeLocal: '10:00', enabled: false },
];

const obs = (over: Partial<TimingObservation> = {}): TimingObservation => ({
  publishedAt: '2026-12-16T16:00:00.000Z',
  platform: 'instagram',
  reward: 0.9,
  reach: 3000,
  engagement: 300,
  simulated: false,
  ...over,
});

describe('posting slots', () => {
  it('expands weekly rules per platform, skips disabled and past', () => {
    const slots = expandPostingSlots({ rules, timezone: 'UTC', now: NOW, horizonDays: 14 });
    expect(slots.length).toBeGreaterThanOrEqual(5);
    expect(slots.every((s) => new Date(s.at) > NOW)).toBe(true);
    expect(slots.some((s) => s.ruleId === 'r4')).toBe(false);
    expect(slots.filter((s) => s.platform === 'x').every((s) => s.timeLocal === '09:00')).toBe(
      true,
    );
  });

  it('marks occupied slots and scores from the measured heatmap', () => {
    const heatmap = buildActivityHeatmap(
      [obs(), obs({ publishedAt: '2026-12-09T16:00:00.000Z' })],
      'Asia/Jerusalem',
    );
    const slots = expandPostingSlots({
      rules,
      timezone: 'Asia/Jerusalem',
      now: NOW,
      horizonDays: 7,
      heatmap,
      scheduled: [{ contentId: 'c9', platform: 'instagram', at: '2026-12-23T16:10:00.000Z' }],
    });
    const wed = slots.find((s) => s.ruleId === 'r1');
    expect(wed?.occupiedByContentId).toBe('c9');
    expect(wed?.score).toBeGreaterThan(50);
  });
});

describe('queue fill', () => {
  it('assigns only approved items to free slots of their platform', () => {
    const slots = expandPostingSlots({ rules, timezone: 'UTC', now: NOW, horizonDays: 14 });
    const { assignments, unassigned } = fillSlotsFromQueue(
      [
        { id: 'a', title: 'A', platform: 'instagram', approved: true },
        { id: 'b', title: 'B', platform: 'instagram', approved: false },
        { id: 'c', title: 'C', platform: 'tiktok', approved: true },
      ],
      slots,
    );
    expect(assignments.map((x) => x.contentId)).toEqual(['a']);
    expect(assignments[0]!.requiresHumanApproval).toBe(true);
    expect(unassigned.map((x) => x.contentId).sort()).toEqual(['b', 'c']);
  });
});

describe('bulk reschedule proposal', () => {
  it('shifts a batch and never lands in the past', () => {
    const { moves, skipped } = proposeBulkReschedule({
      items: [
        { id: 'a', title: 'A', platform: 'instagram', scheduledAt: '2026-12-24T18:00:00.000Z' },
        { id: 'b', title: 'B', platform: 'instagram', scheduledAt: '2026-12-23T18:00:00.000Z' },
      ],
      shiftDays: -2,
      now: NOW,
    });
    expect(moves.map((m) => m.contentId)).toEqual(['a']);
    expect(moves[0]!.toAt).toBe('2026-12-22T18:00:00.000Z');
    expect(skipped.map((s) => s.contentId)).toEqual(['b']);
  });

  it('re-packs into free slots when given', () => {
    const slots = expandPostingSlots({ rules, timezone: 'UTC', now: NOW, horizonDays: 14 });
    const { moves } = proposeBulkReschedule({
      items: [{ id: 'a', title: 'A', platform: 'x', scheduledAt: '2026-12-30T09:00:00.000Z' }],
      shiftDays: 0,
      now: NOW,
      slots,
    });
    expect(moves[0]!.platform).toBe('x');
    expect(new Date(moves[0]!.toAt) > NOW).toBe(true);
  });
});

describe('platform copy adaptation', () => {
  it('truncates to X limits and caps hashtags', () => {
    const long = `${'قهوة الشتاء الدافئة '.repeat(30)} #a #b #c #d #e`;
    const adapted = adaptCopyForPlatform(long, 'x');
    expect(adapted.caption.length).toBeLessThanOrEqual(280);
    expect(adapted.hashtags).toHaveLength(3);
    expect(adapted.truncated).toBe(true);
  });
  it('keeps short copy intact for instagram', () => {
    const adapted = adaptCopyForPlatform('صباح الخير #قهوة', 'instagram');
    expect(adapted.truncated).toBe(false);
    expect(adapted.caption).toContain('#قهوة');
  });
});

describe('evergreen', () => {
  const candidate = {
    contentId: 'e1',
    title: 'Evergreen',
    platform: 'instagram',
    format: 'reel',
    publishedAt: '2026-11-01T10:00:00.000Z',
    reward: 0.9,
    simulated: false,
    repeatCount: 0,
    lastRecycledAt: null,
  };
  it('computes interval/cap and eligibility', () => {
    const [item] = evergreenPlan({ candidates: [candidate], now: NOW, negativeWave: false });
    expect(item!.intervalDays).toBeGreaterThanOrEqual(14);
    expect(item!.maxRepeats).toBe(6);
    expect(item!.eligibleNow).toBe(true);
  });
  it('blocks during a negative wave and at the repeat cap', () => {
    const [wave] = evergreenPlan({ candidates: [candidate], now: NOW, negativeWave: true });
    expect(wave!.eligibleNow).toBe(false);
    expect(wave!.blockedReasonAr).toContain('موجة سلبية');
    const [capped] = evergreenPlan({
      candidates: [{ ...candidate, repeatCount: 6 }],
      now: NOW,
      negativeWave: false,
    });
    expect(capped!.eligibleNow).toBe(false);
  });
  it('excludes simulated and weak posts; negative wave detector works', () => {
    expect(
      evergreenPlan({
        candidates: [{ ...candidate, simulated: true }],
        now: NOW,
        negativeWave: false,
      }),
    ).toEqual([]);
    expect(negativeWave({ recentNegative: 8, recentTotal: 10 }).negative).toBe(true);
    expect(negativeWave({ recentNegative: 1, recentTotal: 10 }).negative).toBe(false);
    expect(negativeWave({ recentNegative: 2, recentTotal: 3 }).negative).toBe(false);
  });
});

describe('smart calendar', () => {
  it('scores week/month, warns on fatigue and gaps', () => {
    const cal = smartCalendar({
      observations: [obs(), obs({ publishedAt: '2026-12-09T16:00:00.000Z' })],
      timezone: 'Asia/Jerusalem',
      now: NOW,
      scheduledAt: [
        '2026-12-23T08:00:00.000Z',
        '2026-12-23T10:00:00.000Z',
        '2026-12-23T12:00:00.000Z',
        '2026-12-23T14:00:00.000Z',
      ],
    });
    expect(cal.week).toHaveLength(7);
    expect(cal.month).toHaveLength(28);
    expect(cal.month.some((d) => d.warningEn?.includes('fatigue'))).toBe(true);
    expect(cal.gaps.length).toBeGreaterThan(0);
    expect(cal.heatmap.realSamples).toBe(2);
  });
});

const history = (days: number, simulated = false): DailyMetric[] =>
  Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 22 - (days - i)));
    const dow = date.getUTCDay();
    const base = dow === 5 ? 2000 : 1000; // Friday seasonality
    return {
      date: date.toISOString().slice(0, 10),
      reach: base + (i % 3) * 40,
      engagement: Math.round(base * 0.1),
      simulated,
    };
  });

describe('forecast', () => {
  it('forecasts 7 days with seasonality, interval and real-only confidence', () => {
    const f = forecastWeekly({
      history: history(28),
      observations: [obs()],
      timezone: 'UTC',
      now: NOW,
    });
    expect(f.days).toHaveLength(7);
    expect(f.confidence).toBeGreaterThan(0.7);
    expect(f.simulated).toBe(false);
    const friday = f.days.find((d) => d.dayOfWeek === 5)!;
    const monday = f.days.find((d) => d.dayOfWeek === 1)!;
    expect(friday.reach).toBeGreaterThan(monday.reach);
    expect(f.days.every((d) => d.reachLow <= d.reach && d.reach <= d.reachHigh)).toBe(true);
    expect(f.hourSeasonality).toHaveLength(24);
  });
  it('simulated history never raises confidence', () => {
    const f = forecastWeekly({ history: history(28, true), timezone: 'UTC', now: NOW });
    expect(f.confidence).toBe(0);
    expect(f.simulated).toBe(true);
    expect(f.totalReach).toBe(0);
  });
});

describe('anomaly detection', () => {
  it('flags a drop and a spike with candidate causes', () => {
    const h = history(28);
    h[h.length - 2] = { ...h[h.length - 2]!, reach: 120, engagement: 10 };
    h[h.length - 1] = { ...h[h.length - 1]!, reach: 9000, engagement: 900 };
    const anomalies = detectAnomalies({ history: h, context: { negativeWave: true } });
    expect(
      anomalies.some((a) => a.direction === 'drop' && a.candidateCauseAr.includes('سلبية')),
    ).toBe(true);
    expect(anomalies.some((a) => a.direction === 'spike')).toBe(true);
  });
  it('needs enough real history', () => {
    expect(detectAnomalies({ history: history(5) })).toEqual([]);
    expect(detectAnomalies({ history: history(28, true) })).toEqual([]);
  });
});

describe('performance board + CSV', () => {
  const posts = Array.from({ length: 8 }, (_, i) => ({
    contentId: `p${i}`,
    title: `Post ${i}`,
    platform: i % 2 ? 'instagram' : 'facebook',
    format: i % 2 ? 'reel' : 'post',
    publishedAt: `2026-12-${10 + i}T16:00:00.000Z`,
    reach: 1000 + i * 200,
    engagement: 100 + i * 20,
    reward: 0.5 + i * 0.05,
    simulated: false,
    slotScore: i % 2 ? 80 : 30,
  }));
  it('ranks times/formats/platforms, accuracy and timing effect', () => {
    const board = performanceBoard({
      posts,
      timezone: 'UTC',
      predictions: [{ predictedScore: 80, actualReward: 0.75, simulated: false }],
    });
    expect(board.bestFormats[0]!.format).toBe('reel');
    expect(board.bestPlatforms.length).toBe(2);
    expect(board.forecastAccuracyPct).toBe(95);
    expect(board.timingEffectPct).toBeGreaterThan(0);
    expect(board.simulated).toBe(false);
  });
  it('exports Arabic CSV with BOM and forecast rows', () => {
    const board = performanceBoard({ posts, timezone: 'UTC' });
    const forecast = forecastWeekly({ history: history(14), timezone: 'UTC', now: NOW });
    const csv = schedulerCsv({ board, forecast, locale: 'ar' });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('توقع وصول');
    expect(csv.split('\n').length).toBeGreaterThan(8);
  });
});

describe('agent key scopes', () => {
  it('allows only draft/propose/read scopes', () => {
    expect(validateAgentScopes(['draft.create', 'analytics.read']).ok).toBe(true);
    expect(validateAgentScopes(['content.publish']).ok).toBe(false);
    expect(validateAgentScopes(['ads.manage']).ok).toBe(false);
    expect(validateAgentScopes([]).ok).toBe(false);
  });
  it('enforces revocation, expiry and scope', () => {
    const key = { revokedAt: null, expiresAt: null, scopes: ['draft.create'] };
    expect(agentKeyUsable(key, 'draft.create', NOW).ok).toBe(true);
    expect(agentKeyUsable(key, 'analytics.read', NOW)).toEqual({ ok: false, reason: 'scope' });
    expect(
      agentKeyUsable({ ...key, revokedAt: NOW.toISOString() }, 'draft.create', NOW).reason,
    ).toBe('revoked');
    expect(
      agentKeyUsable({ ...key, expiresAt: '2026-12-01T00:00:00.000Z' }, 'draft.create', NOW).reason,
    ).toBe('expired');
  });
});

describe('hashtag groups + winning templates', () => {
  it('learns co-occurring groups from above-median posts', () => {
    const posts = [
      { caption: 'أ #قهوة #شتاء', reward: 0.9, simulated: false },
      { caption: 'ب #قهوة #شتاء', reward: 0.85, simulated: false },
      { caption: 'ج #قهوة #شتاء', reward: 0.8, simulated: false },
      { caption: 'د #رياضة', reward: 0.2, simulated: false },
      { caption: 'هـ #رياضة', reward: 0.25, simulated: false },
      { caption: 'و #رياضة', reward: 0.3, simulated: false },
    ];
    const groups = learnHashtagGroups(posts);
    expect(groups.length).toBeGreaterThanOrEqual(1);
    expect(groups[0]!.tags).toContain('#قهوة');
    expect(groups[0]!.avgReward).toBeGreaterThan(0.8);
  });
  it('extracts templates with placeholders, skipping simulated', () => {
    const templates = winningTemplates([
      {
        id: 'w1',
        title: 'عرض',
        caption: 'خصم 30% اليوم https://example.com #قهوة',
        platform: 'instagram',
        format: 'reel',
        reward: 0.9,
        simulated: false,
      },
      {
        id: 'w2',
        title: 'محاكاة',
        caption: 'نص',
        platform: 'instagram',
        format: 'post',
        reward: 0.95,
        simulated: true,
      },
    ]);
    expect(templates).toHaveLength(1);
    expect(templates[0]!.templateCaption).toContain('{number}');
    expect(templates[0]!.templateCaption).toContain('{link}');
  });
});
