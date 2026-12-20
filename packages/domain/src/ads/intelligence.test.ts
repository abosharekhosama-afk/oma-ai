import { describe, expect, it } from 'vitest';
import {
  buildListeningAlerts,
  detectAdAnomalies,
  evaluateCampaignWarnings,
  forecastNextCampaign,
  generateCopyVariants,
  planAdsAiAction,
  rankCopyVariants,
  scorePromoteCandidate,
  suggestBudgetAllocation,
  summarizeSentiment,
  type CampaignForAnalysis,
  type CampaignHistorySummary,
} from './intelligence';
import type { AdMetricRow } from './index';

const NOW = new Date('2026-12-20T12:00:00.000Z');

function metric(date: string, partial: Partial<AdMetricRow> = {}): AdMetricRow {
  return {
    date,
    impressions: 1000,
    reach: 800,
    clicks: 20,
    spend: 10,
    conversions: 1,
    revenue: 30,
    source: 'platform',
    ...partial,
  };
}

function campaign(partial: Partial<CampaignForAnalysis> = {}): CampaignForAnalysis {
  return {
    id: 'c1',
    platform: 'meta',
    objective: 'sales',
    status: 'active',
    mode: 'live',
    budgetTotal: 700,
    budgetDaily: 100,
    currency: 'USD',
    startDate: '2026-12-14',
    endDate: '2026-12-20',
    audience: {
      locations: ['Dubai'],
      ageMin: 18,
      ageMax: 65,
      genders: ['all'],
      interests: ['fitness', 'food', 'travel', 'tech'],
      languages: [],
    },
    creative: { title: 'Sale', caption: 'Buy now', imageUrl: 'https://x.test/a.png' },
    ...partial,
  };
}

describe('promote scoring', () => {
  const base = {
    contentItemId: 'post1',
    channel: 'instagram',
    contentType: 'POST',
    text: 'Our new fitness meal plan is here',
    hasCreative: true,
    hookType: 'OFFER',
    ctaType: 'SHOP',
    labels: ['fitness'],
    publishedAt: new Date('2026-12-18T10:00:00Z'),
    updatedAt: new Date('2026-12-18T10:00:00Z'),
    peerMedianEngagementRate: 0.03,
    peerMedianEngagements: 100,
    brandKeywords: ['fitness', 'meal'],
    trendTerms: [{ term: 'fitness', changePct: 45, mentions: 80 }],
    alreadyPromoted: false,
    currency: 'USD',
    now: NOW,
  };

  it('scores strong organic + trend overlap high with reasons and suggestion', () => {
    const scored = scorePromoteCandidate({
      ...base,
      organic: {
        impressions: 10000,
        reach: 8000,
        likes: 300,
        comments: 60,
        shares: 40,
        views: 0,
        engagementRate: 0.05,
      },
    });
    expect(scored.score).toBeGreaterThan(65);
    expect(scored.data_source).toBe('organic');
    expect(scored.suggested.platform).toBe('meta');
    expect(scored.suggested.objective).toBe('sales');
    expect(scored.suggested.budget_total).toBeGreaterThan(0);
    expect(scored.suggested.audience.interests).toContain('fitness');
    const codes = scored.reasons.map((r) => r.code);
    expect(codes).toContain('strong_organic_engagement');
    expect(codes).toContain('listening_trend_overlap');
    expect(scored.reasons.every((r) => r.message_en && r.message_ar)).toBe(true);
  });

  it('approved content without metrics scores lower and says so', () => {
    const scored = scorePromoteCandidate({ ...base, organic: null, publishedAt: null });
    expect(scored.data_source).toBe('approved_content');
    expect(scored.reasons.map((r) => r.code)).toContain('no_organic_metrics_yet');
    const strong = scorePromoteCandidate({
      ...base,
      organic: {
        impressions: 10000,
        reach: 8000,
        likes: 300,
        comments: 60,
        shares: 40,
        views: 0,
        engagementRate: 0.05,
      },
    });
    expect(scored.score).toBeLessThan(strong.score);
  });

  it('is deterministic', () => {
    const input = {
      ...base,
      organic: {
        impressions: 5000,
        reach: 4000,
        likes: 100,
        comments: 10,
        shares: 5,
        views: 0,
        engagementRate: 0.028,
      },
    };
    expect(scorePromoteCandidate(input)).toEqual(scorePromoteCandidate(input));
  });
});

describe('campaign warnings', () => {
  it('healthy campaign produces no underperformance warning', () => {
    const metrics = Array.from({ length: 7 }, (_, i) =>
      metric(`2026-12-${14 + i}`, {
        impressions: 10000,
        clicks: 200,
        spend: 100,
        conversions: 10,
        revenue: 400,
      }),
    );
    const warnings = evaluateCampaignWarnings({
      campaign: campaign(),
      metrics,
      history: null,
      now: NOW,
    });
    expect(warnings.filter((w) => w.code === 'underperformance')).toEqual([]);
  });

  it('bad CTR/CPC/ROAS produce severe warning with approve-to-apply actions', () => {
    const metrics = Array.from({ length: 7 }, (_, i) =>
      metric(`2026-12-${14 + i}`, {
        impressions: 10000,
        clicks: 40,
        spend: 100,
        conversions: 0,
        revenue: 0,
      }),
    );
    const warnings = evaluateCampaignWarnings({
      campaign: campaign(),
      metrics,
      history: { ctr: 0.02, cpc: 0.5, cpm: 10, roas: 3, campaigns: 4 },
      now: NOW,
    });
    const under = warnings.find((w) => w.code === 'underperformance');
    expect(under?.severity).toBe('severe');
    const codes = under!.signals.map((s) => s.code);
    expect(codes).toContain('low_ctr');
    expect(codes).toContain('high_cpc');
    expect(codes).toContain('low_roas');
    expect(under!.actions.map((a) => a.action)).toContain('pause_campaign');
    expect(under!.actions.every((a) => a.requires_approval && a.safe)).toBe(true);
  });

  it('non-active campaigns are never warned', () => {
    expect(
      evaluateCampaignWarnings({
        campaign: campaign({ status: 'paused' }),
        metrics: [metric('2026-12-19', { impressions: 0, clicks: 0, spend: 0 })],
        history: null,
        now: NOW,
      }),
    ).toEqual([]);
  });

  it('no delivery while active is severe', () => {
    const warnings = evaluateCampaignWarnings({
      campaign: campaign(),
      metrics: [],
      history: null,
      now: NOW,
    });
    expect(warnings[0]?.severity).toBe('severe');
    expect(warnings[0]?.signals.map((s) => s.code)).toContain('no_delivery');
    expect(warnings[0]?.actions.map((a) => a.action)).toContain('widen_audience_draft');
  });
});

describe('anomalies', () => {
  it('detects spend spike, CPC doubling and early exhaustion', () => {
    const rows: AdMetricRow[] = [
      ...Array.from({ length: 7 }, (_, i) =>
        metric(`2026-12-${11 + i}`, { impressions: 5000, clicks: 100, spend: 50 }),
      ),
      metric('2026-12-18', { impressions: 5000, clicks: 50, spend: 100 }),
      metric('2026-12-19', { impressions: 5000, clicks: 50, spend: 100 }),
      metric('2026-12-20', { impressions: 5000, clicks: 50, spend: 200 }),
    ];
    const anomalies = detectAdAnomalies({
      metrics: rows,
      budgetTotal: 800,
      endDate: '2026-12-31',
      status: 'active',
      now: NOW,
    });
    const codes = anomalies.map((a) => a.code);
    expect(codes).toContain('spend_spike');
    expect(codes).toContain('cpc_doubling');
    expect(codes).toContain('early_budget_exhaustion');
  });

  it('steady metrics produce no anomalies', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      metric(`2026-12-${11 + i}`, { impressions: 5000, clicks: 100, spend: 50 }),
    );
    expect(
      detectAdAnomalies({
        metrics: rows,
        budgetTotal: 5000,
        endDate: '2026-12-31',
        status: 'active',
        now: NOW,
      }),
    ).toEqual([]);
  });
});

describe('safe apply planning', () => {
  it('refuses resume / budget increase / unknown actions', () => {
    for (const action of ['resume', 'increase_budget', 'resume_campaign', 'spend_more']) {
      const plan = planAdsAiAction({ action, campaign: campaign(), spentSoFar: 100 });
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.code).toBe('unsafe_action');
    }
  });

  it('reduce_daily_budget only ever lowers the daily budget', () => {
    const plan = planAdsAiAction({
      action: 'reduce_daily_budget',
      campaign: campaign(),
      spentSoFar: 100,
    });
    expect(plan).toMatchObject({ ok: true, kind: 'reduce_daily_budget', new_daily_budget: 80 });
  });

  it('audience draft budget is capped at unspent approved remainder', () => {
    const plan = planAdsAiAction({
      action: 'narrow_audience_draft',
      campaign: campaign(),
      spentSoFar: 650,
    });
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'create_audience_draft') {
      expect(plan.budget_total).toBe(50);
      expect(plan.audience.interests).toHaveLength(3);
      expect(plan.audience.ageMin).toBe(25);
      expect(plan.audience.ageMax).toBe(44);
    }
    const exhausted = planAdsAiAction({
      action: 'widen_audience_draft',
      campaign: campaign(),
      spentSoFar: 700,
    });
    expect(exhausted.ok).toBe(false);
  });

  it('pause only applies to active campaigns', () => {
    expect(
      planAdsAiAction({ action: 'pause_campaign', campaign: campaign(), spentSoFar: 0 }).ok,
    ).toBe(true);
    expect(
      planAdsAiAction({
        action: 'pause_campaign',
        campaign: campaign({ status: 'paused' }),
        spentSoFar: 0,
      }).ok,
    ).toBe(false);
  });
});

const history: CampaignHistorySummary[] = [
  {
    campaignId: 'h1',
    platform: 'meta',
    objective: 'sales',
    status: 'completed',
    mode: 'live',
    source: 'platform',
    spend: 500,
    impressions: 50000,
    clicks: 1000,
    conversions: 50,
    revenue: 2000,
    interests: ['fitness'],
    hookType: 'OFFER',
    ctaType: 'SHOP',
  },
  {
    campaignId: 'h2',
    platform: 'tiktok',
    objective: 'engagement',
    status: 'active',
    mode: 'demo',
    source: 'demo',
    spend: 200,
    impressions: 40000,
    clicks: 1200,
    conversions: 12,
    revenue: 100,
    interests: ['food'],
    hookType: 'QUESTION',
    ctaType: null,
  },
];

describe('forecast + allocation', () => {
  it('forecast is deterministic and labels its data basis', () => {
    const input = {
      history,
      platform: 'meta' as const,
      objective: 'sales' as const,
      budgetTotal: 300,
      durationDays: 7,
    };
    const a = forecastNextCampaign(input);
    expect(a).toEqual(forecastNextCampaign(input));
    expect(a.data_basis.campaigns_used).toBe(1);
    expect(a.data_basis.sources).toEqual({ demo: 0, platform: 1 });
    expect(a.data_basis.fallback).toBeNull();
    expect(a.predicted.impressions).toBeGreaterThan(0);
    expect(a.range.impressions[0]).toBeLessThan(a.predicted.impressions);
    expect(a.range.impressions[1]).toBeGreaterThan(a.predicted.impressions);
  });

  it('no history falls back to benchmarks with low confidence', () => {
    const f = forecastNextCampaign({
      history: [],
      platform: 'meta',
      objective: 'traffic',
      budgetTotal: 100,
      durationDays: 7,
    });
    expect(f.data_basis.fallback).toBe('benchmark');
    expect(f.confidence).toBe('low');
    expect(f.predicted.impressions).toBeGreaterThan(0);
  });

  it('allocation shares sum to 100 and respect caps', () => {
    const alloc = suggestBudgetAllocation({ history, totalBudget: 1000 });
    const sum = alloc.allocations.reduce((t, a) => t + a.share_pct, 0);
    expect(Math.round(sum * 10) / 10).toBe(100);
    for (const a of alloc.allocations) {
      expect(a.share_pct).toBeGreaterThanOrEqual(10);
      expect(a.share_pct).toBeLessThanOrEqual(60);
      expect(a.amount).toBeGreaterThan(0);
    }
  });
});

describe('listening alerts + sentiment', () => {
  it('negative wave and competitor opening are flagged', () => {
    const alerts = buildListeningAlerts({
      trends: [{ term: 'meal plan', changePct: 80, recent: 70, rising: [] }],
      clusters: [],
      brandSentiment: summarizeSentiment({ positive: 10, neutral: 10, negative: 30 }),
      competitorSentiment: summarizeSentiment({ positive: 5, neutral: 5, negative: 20 }),
    });
    const codes = alerts.map((a) => a.code);
    expect(codes).toContain('negative_wave');
    expect(codes).toContain('competitor_negative_sentiment');
    expect(codes).toContain('trend_rising');
    expect(alerts.find((a) => a.code === 'negative_wave')?.suggested_action).toBe(
      'pause_and_review',
    );
  });

  it('small samples never claim a negative wave', () => {
    expect(summarizeSentiment({ positive: 0, neutral: 0, negative: 5 }).negative_wave).toBe(false);
  });
});

describe('copy variants', () => {
  it('deterministic templates in EN and AR with objective CTA', () => {
    const en = generateCopyVariants({
      brandName: 'FitFood',
      baseTitle: 'Healthy meals',
      baseCaption: 'Fresh healthy meals delivered daily.',
      objective: 'sales',
      destinationType: 'url',
      language: 'en',
      count: 4,
    });
    expect(en).toHaveLength(4);
    expect(en.every((v) => v.source === 'template' && v.cta === 'Shop now')).toBe(true);
    expect(new Set(en.map((v) => v.angle)).size).toBe(4);

    const ar = generateCopyVariants({
      brandName: 'FitFood',
      baseTitle: 'وجبات صحية',
      baseCaption: 'وجبات صحية طازجة تصل يوميًا.',
      objective: 'leads',
      destinationType: 'whatsapp',
      language: 'ar',
      count: 3,
    });
    expect(ar[0]?.cta).toBe('أرسل رسالة واتساب');
    expect(ar.every((v) => v.language === 'ar')).toBe(true);
  });

  it('winner needs enough delivery; then ranks by score', () => {
    const thin = rankCopyVariants([
      { id: 'a', impressions: 100, clicks: 5, spend: 5, conversions: 0, revenue: 0 },
      { id: 'b', impressions: 100, clicks: 2, spend: 5, conversions: 0, revenue: 0 },
    ]);
    expect(thin.winner_id).toBeNull();
    expect(thin.confidence).toBe('insufficient_data');

    const decided = rankCopyVariants([
      { id: 'a', impressions: 5000, clicks: 200, spend: 100, conversions: 20, revenue: 600 },
      { id: 'b', impressions: 5000, clicks: 50, spend: 100, conversions: 2, revenue: 40 },
    ]);
    expect(decided.winner_id).toBe('a');
    expect(decided.ranking[0]?.id).toBe('a');
  });
});
