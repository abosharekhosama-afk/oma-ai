import { describe, expect, it } from 'vitest';
import {
  buildActivityHeatmap,
  calibrateTiming,
  deadTimeWarning,
  evidenceLabel,
  fatigueReport,
  momentAlerts,
  prePublishGuard,
  promotionTiming,
  recycleProposals,
  smartQueue,
  suggestPublishWindows,
  timingExperiments,
  type TimingObservation,
} from './publish-timing';

const TZ = 'Asia/Jerusalem';
// Sundays 19:00 Jerusalem = 17:00 UTC in winter; Mondays 03:00 local dead.
function obs(day: number, hourUtc: number, reward: number, simulated = false): TimingObservation {
  return {
    publishedAt: new Date(Date.UTC(2026, 11, day, hourUtc)).toISOString(),
    platform: 'instagram',
    reward,
    reach: 1000,
    engagement: 80,
    simulated,
  };
}
const observations: TimingObservation[] = [
  obs(6, 17, 0.9), obs(13, 17, 0.85), obs(20, 17, 0.95), obs(27, 17, 0.8),
  obs(7, 1, 0.05), obs(14, 1, 0.1), obs(21, 1, 0.02), obs(28, 1, 0.08),
  obs(6, 10, 0.5), obs(13, 10, 0.55), obs(20, 10, 0.45),
];
const heatmap = buildActivityHeatmap(observations, TZ);
const now = new Date(Date.UTC(2026, 11, 22, 8));

describe('publish timing intelligence', () => {
  it('builds heatmap in audience timezone with confidence from real samples', () => {
    expect(heatmap.realSamples).toBe(11);
    expect(heatmap.confidence).toBeGreaterThan(0.5);
    expect(heatmap.peak[0]!.hour).toBe(19);
    expect(heatmap.peak[0]!.score).toBeGreaterThan(70);
  });

  it('simulated data is labelled and never raises confidence', () => {
    const sim = buildActivityHeatmap([obs(6, 17, 0.99, true), obs(13, 17, 0.99, true)], TZ);
    expect(sim.simulated).toBe(true);
    expect(sim.confidence).toBe(0);
    expect(sim.peak).toHaveLength(0);
    expect(suggestPublishWindows(sim, now)).toHaveLength(0);
  });

  it('suggests three ranked windows and warns on dead time', () => {
    const windows = suggestPublishWindows(heatmap, now, 'instagram');
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows[0]!.hour).toBe(19);
    expect(windows[0]!.requiresHumanApproval).toBe(true);
    const dead = deadTimeWarning(heatmap, new Date(Date.UTC(2026, 11, 28, 1)).toISOString(), 'instagram');
    expect(dead.dead).toBe(true);
    expect(dead.messageAr).toContain('وقت ميت');
  });

  it('calibrates and separates time effect from content baseline', () => {
    const cal = calibrateTiming([
      { predictedScore: 80, actualReward: 0.9, contentScore: 0.4, simulated: false },
      { predictedScore: 70, actualReward: 0.85, contentScore: 0.4, simulated: false },
      { predictedScore: 60, actualReward: 0.8, contentScore: 0.4, simulated: false },
      { predictedScore: 10, actualReward: 1, contentScore: 0.4, simulated: true },
    ]);
    expect(cal.samples).toBe(3);
    expect(cal.factor).toBeGreaterThan(1);
    expect(cal.timeEffect).toBeGreaterThan(0.4);
  });

  it('fatigue: saturation and silent gaps', () => {
    const busy = fatigueReport(
      Array.from({ length: 5 }, () => now.toISOString()),
      now,
    );
    expect(busy.saturated).toBe(true);
    const quiet = fatigueReport([], now);
    expect(quiet.silentDays).toBe(7);
    expect(quiet.proposalAr).toContain('فجوات');
  });

  it('smart queue orders trend matches first, approved only, never publishes', () => {
    const queue = smartQueue(
      [
        { id: 'a', title: 'منشور عادي', platform: 'instagram', approved: true },
        { id: 'b', title: 'قهوة الشتاء وصلت', platform: 'instagram', approved: true },
        { id: 'c', title: 'قهوة غير معتمدة', platform: 'instagram', approved: false },
      ],
      heatmap,
      now,
      ['قهوة الشتاء'],
    );
    expect(queue.map((q) => q.id)).toEqual(['b', 'a']);
    expect(queue[0]!.requiresHumanApproval).toBe(true);
  });

  it('recycle, guard, promotion timing, experiments, moments stay approval-only', () => {
    const recycle = recycleProposals(
      [{ id: 'p1', title: 'فائز', format: 'post', platform: 'instagram', publishedAt: '2026-11-01T17:00:00Z', reward: 0.9, simulated: false },
       { id: 'p2', title: 'محاكاة', format: 'post', platform: 'instagram', publishedAt: '2026-11-01T17:00:00Z', reward: 0.99, simulated: true }],
      now,
    );
    expect(recycle).toHaveLength(1);
    expect(recycle[0]!.toFormat).toBe('reel');

    const guard = prePublishGuard({
      spreadScore: 30, heatmap, platform: 'instagram',
      plannedAt: new Date(Date.UTC(2026, 11, 28, 1)).toISOString(),
      negativeSentiment: true, conflictingScheduledSameHour: true, now,
    });
    expect(guard.verdict).toBe('wait');
    expect(guard.warnings.map((w) => w.code)).toContain('dead_time');

    const promo = promotionTiming({
      earlyVelocity: 2.1, hoursSincePublish: 3, heatmap, platform: 'instagram',
      approvedDailyCap: 50, now,
    });
    expect(promo.signalReady).toBe(true);
    expect(promo.autoSpend).toBe(false);
    expect(promo.requiresAdsManage).toBe(true);
    expect(promo.hourlyAllocation.reduce((s, a) => s + a.sharePct, 0)).toBe(100);
    const noSignal = promotionTiming({
      earlyVelocity: 0.8, hoursSincePublish: 3, heatmap, platform: 'instagram',
      approvedDailyCap: 50, now,
    });
    expect(noSignal.signalReady).toBe(false);

    const experiments = timingExperiments(heatmap);
    expect(experiments.every((e) => e.autoExecute === false)).toBe(true);
    const moments = momentAlerts([
      { term: 'قهوة', changePct: 80 },
      { term: 'أزمة', changePct: 90, negative: true },
      { term: 'هادئ', changePct: 5 },
    ]);
    expect(moments).toHaveLength(2);
    expect(moments[1]!.promotionReady).toBe(false);
  });

  it('evidence labels are human in both languages, never raw keys', () => {
    expect(evidenceLabel('planned_posts', 'ar')).toBe('منشورات مخططة');
    expect(evidenceLabel('mean_reward', 'en')).toBe('Mean reward');
    expect(evidenceLabel('some_unknown_key', 'en')).toBe('Some unknown key');
    expect(evidenceLabel('some_unknown_key', 'ar')).not.toContain('_');
  });
});
