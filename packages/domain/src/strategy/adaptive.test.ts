import { describe, expect, it } from 'vitest';
import {
  adaptiveActionVerdict,
  buildCalendarSuggestions,
  calibrationFactor,
  extractContentGenome,
  learnArms,
  predictPost,
  proposeStrategyRevision,
  rewardFromMetrics,
  winningArms,
  type GenomeObservation,
} from './adaptive';

function obs(armKey: string, reward: number, simulated = false): GenomeObservation {
  const [topic, angle, format, platform, timeBucket] = armKey.split('|');
  return {
    armKey,
    genome: {
      topic: topic!,
      angle: angle!,
      format: format!,
      length: 'short',
      timeBucket: timeBucket as GenomeObservation['genome']['timeBucket'],
      platform: platform!,
      cta: 'shop',
      media: 'video',
      armKey,
    },
    reward,
    reach: 1000,
    engagement: 50,
    simulated,
    observedAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('content genome', () => {
  it('extracts deterministic traits from Arabic copy', () => {
    const post = {
      captionAr: 'هل جرّبت قهوتنا الجديدة؟ تسوق الآن واحصل على خصم',
      contentType: 'REEL',
      channel: 'instagram',
      pillarKey: 'products',
      mediaAssetIds: ['a'],
      publishedAt: '2026-12-01T18:00:00.000Z',
    };
    const g1 = extractContentGenome(post);
    const g2 = extractContentGenome(post);
    expect(g1).toEqual(g2);
    expect(g1.topic).toBe('products');
    expect(g1.format).toBe('reel');
    expect(g1.platform).toBe('instagram');
    expect(g1.timeBucket).toBe('evening');
    expect(g1.media).toBe('video');
    expect(g1.cta).toBe('shop');
    expect(g1.armKey).toContain('products|');
  });

  it('marks unscheduled media-less posts honestly', () => {
    const g = extractContentGenome({ captionEn: 'Hello world', channel: 'facebook' });
    expect(g.timeBucket).toBe('unscheduled');
    expect(g.media).toBe('none');
    expect(g.cta).toBe('none');
  });
});

describe('bandit learning', () => {
  it('learns the winning combination from real outcomes', () => {
    const observations = [
      ...Array.from({ length: 6 }, () => obs('products|question|reel|instagram|evening', 0.8)),
      ...Array.from({ length: 6 }, () => obs('products|offer|post|facebook|morning', 0.2)),
    ];
    const arms = learnArms(observations);
    const winners = winningArms(arms);
    expect(winners[0]?.armKey).toBe('products|question|reel|instagram|evening');
    expect(winners[0]?.eligible).toBe(true);
    expect(winners[0]?.confidence).toBeGreaterThan(0.5);
  });

  it('requires minimum real samples before eligibility', () => {
    const arms = learnArms([obs('a|b|reel|instagram|evening', 0.9)]);
    expect(arms[0]?.eligible).toBe(false);
    expect(winningArms(arms)).toHaveLength(0);
  });

  it('simulated data never raises confidence or eligibility', () => {
    const observations = Array.from({ length: 20 }, () =>
      obs('a|b|reel|instagram|evening', 0.95, true),
    );
    const arms = learnArms(observations);
    expect(arms[0]?.confidence).toBe(0);
    expect(arms[0]?.eligible).toBe(false);
    expect(arms[0]?.simulatedSamples).toBe(20);
  });

  it('exploration bonus favours under-sampled arms', () => {
    const observations = [
      ...Array.from({ length: 20 }, () => obs('a|b|reel|instagram|evening', 0.5)),
      ...Array.from({ length: 3 }, () => obs('a|c|reel|instagram|evening', 0.5)),
    ];
    const arms = learnArms(observations);
    const under = arms.find((a) => a.armKey.includes('|c|'))!;
    const over = arms.find((a) => a.armKey.includes('|b|'))!;
    expect(under.ucb).toBeGreaterThan(over.ucb);
  });

  it('reward weights shares/comments above likes and bounds 0..1', () => {
    const likesOnly = rewardFromMetrics({ reach: 1000, likes: 50, comments: 0, shares: 0 });
    const shared = rewardFromMetrics({ reach: 1000, likes: 0, comments: 10, shares: 10 });
    expect(shared).toBeGreaterThan(likesOnly);
    expect(
      rewardFromMetrics({ reach: 1, likes: 9999, comments: 999, shares: 999 }),
    ).toBeLessThanOrEqual(1);
  });
});

describe('strategy revision proposal', () => {
  it('proposes evidence-backed diffs and always requires human approval', () => {
    const arms = learnArms([
      ...Array.from({ length: 8 }, () => obs('products|question|reel|instagram|evening', 0.85)),
      ...Array.from({ length: 8 }, () => obs('products|offer|post|facebook|morning', 0.15)),
    ]);
    const proposal = proposeStrategyRevision({
      planned: {
        plannedPosts: 20,
        publishedPosts: 10,
        plannedReach: 10000,
        actualReach: 20000,
        actualEngagement: 900,
        promotedPosts: 1,
        adSpend: 100,
        adConversions: 0,
        simulated: false,
      },
      arms,
      currentMix: { reel: 0.2, post: 0.8 },
    });
    expect(proposal.requiresHumanApproval).toBe(true);
    expect(proposal.confidence).toBeGreaterThan(0);
    const codes = proposal.diffs.map((d) => d.code);
    expect(codes).toContain('increase_winning_format');
    expect(codes).toContain('cadence_gap');
    expect(codes).toContain('paid_no_conversion');
    for (const diff of proposal.diffs) {
      expect(Object.keys(diff.evidence).length).toBeGreaterThan(0);
      expect(diff.changeAr.length).toBeGreaterThan(0);
    }
  });

  it('says plainly when evidence is insufficient', () => {
    const proposal = proposeStrategyRevision({
      planned: {
        plannedPosts: 4,
        publishedPosts: 4,
        plannedReach: null,
        actualReach: 100,
        actualEngagement: 5,
        promotedPosts: 0,
        adSpend: 0,
        adConversions: 0,
        simulated: false,
      },
      arms: [],
      currentMix: {},
    });
    expect(proposal.diffs).toHaveLength(0);
    expect(proposal.summaryAr).toContain('لا أدلة');
  });
});

describe('prediction + calibration', () => {
  it('predicts from measured history with reasons and one improvement', () => {
    const arms = learnArms(
      Array.from({ length: 10 }, () => obs('products|question|reel|instagram|evening', 0.8)),
    );
    const genome = extractContentGenome({
      captionAr: 'هل جرّبت؟',
      contentType: 'REEL',
      channel: 'instagram',
      pillarKey: 'products',
      publishedAt: '2026-12-01T18:00:00.000Z',
    });
    const prediction = predictPost({ genome, arms, medianReach: 2000, calibrationFactor: 1 });
    expect(prediction.score).toBeGreaterThan(50);
    expect(prediction.confidence).toBeGreaterThan(0.5);
    expect(prediction.expectedReach).toBeGreaterThan(0);
    expect(prediction.improvement?.code).toBe('add_cta');
  });

  it('calibration shrinks scores after systematic over-prediction', () => {
    const factor = calibrationFactor([
      { predictedScore: 80, actualReward: 0.4, simulated: false },
      { predictedScore: 90, actualReward: 0.45, simulated: false },
      { predictedScore: 70, actualReward: 0.35, simulated: false },
      { predictedScore: 100, actualReward: 1, simulated: true },
    ]);
    expect(factor).toBeLessThan(0.6);
    expect(calibrationFactor([])).toBe(1);
  });
});

describe('calendar suggestions + safety', () => {
  it('builds approval-only suggestions; promotion needs ads.manage', () => {
    const suggestions = buildCalendarSuggestions({
      breakoutPosts: [{ id: 'p1', title: 'Breakout', reward: 0.9, reach: 50000 }],
      staleDrafts: [{ id: 'd1', title: 'Old', ageDays: 21 }],
      gapDaysNextWeek: 2,
      freshProducts: [{ id: 'pr1', name: 'Coffee' }],
      risingTrends: [{ term: 'winter drinks', changePct: 40 }],
    });
    expect(suggestions.every((s) => s.requiresHumanApproval)).toBe(true);
    expect(suggestions.find((s) => s.kind === 'promote_breakout')?.requiresAdsManage).toBe(true);
    expect(suggestions.map((s) => s.kind)).toContain('fill_gap_product');
    expect(suggestions.map((s) => s.kind)).toContain('ride_trend');
  });

  it('rejects automatic publish/spend/resume/budget increase outright', () => {
    for (const action of [
      'auto_publish',
      'auto_spend',
      'resume_campaign',
      'increase_budget',
    ] as const) {
      const verdict = adaptiveActionVerdict({
        action,
        capabilities: ['tenant.manage', 'ads.manage', 'strategy.approve'],
        humanConfirmed: true,
      });
      expect(verdict.allowed).toBe(false);
    }
  });

  it('approver/editor without ads.manage cannot promote; holder can with confirmation', () => {
    expect(
      adaptiveActionVerdict({
        action: 'promote_post',
        capabilities: ['strategy.approve', 'content.approve'],
        humanConfirmed: true,
      }).allowed,
    ).toBe(false);
    expect(
      adaptiveActionVerdict({
        action: 'promote_post',
        capabilities: ['ads.manage'],
        humanConfirmed: false,
      }).allowed,
    ).toBe(false);
    expect(
      adaptiveActionVerdict({
        action: 'promote_post',
        capabilities: ['ads.manage'],
        humanConfirmed: true,
      }).allowed,
    ).toBe(true);
  });
});
