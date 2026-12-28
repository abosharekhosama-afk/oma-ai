import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import arMessages from '../../packages/i18n/messages/ar.json';
import enMessages from '../../packages/i18n/messages/en.json';
import {
  ADS_AI_REASON_CODES,
  aiReasonLabel,
  canUseAdsAi,
  normalizeAiCampaignAnalysis,
  normalizeAiInsights,
  normalizeAiSuggestion,
  normalizeAiVariants,
  normalizeAiWarning,
  scopeAiRowsToBrand,
} from '../../apps/web/src/lib/ads-ai-api';

describe('ads AI normalisation (defensive contract)', () => {
  it('normalises a camelCase suggestion with ratio score and object budget', () => {
    const suggestion = normalizeAiSuggestion(
      {
        id: 's1',
        postId: 'p1',
        brandId: 'b1',
        score: 0.87,
        reasons: ['High saves', { code: 'velocity', label: 'Fast growth', detail: '2x in a day' }],
        suggested: {
          platform: 'Meta',
          objective: 'engagement',
          audience: { locations: ['Ramallah'], age_min: 18, age_max: 34, interests: ['karate'] },
          budget: { total: 150, daily: 15, currency: 'USD' },
        },
        sourceLabel: 'platform metrics',
        postPreview: { title: { en: 'Hello', ar: 'مرحبا' }, image_url: 'https://x/y.jpg' },
      },
      'ar',
    );
    expect(suggestion.score).toBe(87);
    expect(suggestion.postId).toBe('p1');
    expect(suggestion.suggested.platform).toBe('meta');
    expect(suggestion.suggested.budgetTotal).toBe(150);
    expect(suggestion.suggested.ageMin).toBe(18);
    expect(suggestion.postPreview.title).toBe('مرحبا');
    expect(suggestion.simulated).toBe(false);
    expect(suggestion.reasons).toHaveLength(2);
  });

  it('keeps simulated source labelled and tolerates missing fields', () => {
    const suggestion = normalizeAiSuggestion({ id: 's2', source: 'demo-simulated' }, 'en');
    expect(suggestion.simulated).toBe(true);
    expect(suggestion.sourceLabel).toBe('demo-simulated');
    expect(suggestion.score).toBeNull();
    expect(suggestion.reasons).toEqual([]);
    expect(suggestion.suggested.budgetTotal).toBeNull();
  });

  it('normalises warnings, preserving the action payload verbatim for apply', () => {
    const action = { type: 'pause', campaign_id: 'c1' };
    const warning = normalizeAiWarning(
      {
        id: 'w1',
        campaign_id: 'c1',
        severity: 'urgent',
        analysis: 'Spend is pacing 3x plan.',
        recommended_actions: [action, 'reduce_budget'],
        metrics: { spend: 42, ctr: 0.01 },
      },
      'en',
    );
    expect(warning.severity).toBe('critical');
    expect(warning.campaignId).toBe('c1');
    expect(warning.recommendedActions[0].payload).toBe(action);
    expect(warning.recommendedActions[1].payload).toBe('reduce_budget');
    expect(warning.metrics).toHaveLength(2);
  });

  it('normalises insights forecast confidence/basis and allocation object form', () => {
    const insights = normalizeAiInsights(
      {
        data: {
          summary: 'Steady growth.',
          patterns: [{ title: 'Weekends win', description: 'CTR +20%' }],
          forecast: { summary: 'Reach up', confidence: 0.72, basis: 'last 28 days' },
          budget_allocation: { meta: { amount: 300, share: 60, rationale: 'Best ROAS' } },
          source_label: 'demo',
        },
      },
      'en',
    );
    expect(insights.forecast?.confidence).toBe(72);
    expect(insights.forecast?.basis).toBe('last 28 days');
    expect(insights.budgetAllocation[0]).toMatchObject({ label: 'meta', amount: 300, percent: 60 });
    expect(insights.simulated).toBe(true);
  });

  it('flags a negative listening wave in campaign analysis', () => {
    const analysis = normalizeAiCampaignAnalysis(
      {
        summary: 'Fatiguing.',
        health_score: 41,
        listening: { sentiment: 'negative', summary: 'Complaints rising' },
        warnings: [{ id: 'w9', severity: 'high', analysis: 'Frequency high' }],
      },
      'en',
    );
    expect(analysis.healthScore).toBe(41);
    expect(analysis.listening?.negativeWave).toBe(true);
    expect(analysis.warnings).toHaveLength(1);
  });

  it('marks the recommended variant winner from winner_id', () => {
    const result = normalizeAiVariants(
      {
        variants: [
          { id: 'v1', name: 'A', score: 55 },
          { id: 'v2', headline: 'B headline', caption: 'B copy', score: 0.81 },
        ],
        winner_id: 'v2',
        recommendation: 'B wins on predicted CTR.',
      },
      'en',
    );
    expect(result.winnerId).toBe('v2');
    expect(result.variants[1].recommended).toBe(true);
    expect(result.variants[1].score).toBe(81);
  });

  it('reads AdsAiMessage *_en/*_ar shapes, signals, forecast basis and allocation list', () => {
    const warning = normalizeAiWarning(
      {
        id: 'w2',
        campaign_id: 'c2',
        code: 'budget_pacing',
        severity: 'severe',
        analysis_en: 'Pacing too fast.',
        analysis_ar: 'الوتيرة سريعة جدًا.',
        signals: [
          {
            code: 'pace',
            severity: 'severe',
            area: 'budget',
            metric: 'spend_pct',
            value: 82,
            benchmark: 50,
            message_en: 'x',
            message_ar: 'y',
            params: {},
          },
        ],
        actions: [
          {
            action: 'reduce_daily_budget',
            params: { pct: 20 },
            label_en: 'Reduce daily budget by 20%',
            label_ar: 'خفض الميزانية اليومية ٢٠٪',
            effect_en: 'Slows spend pace.',
            effect_ar: 'يبطئ وتيرة الإنفاق.',
            requires_approval: true,
            safe: true,
          },
        ],
      },
      'ar',
    );
    expect(warning.severity).toBe('severe');
    expect(warning.analysis).toBe('الوتيرة سريعة جدًا.');
    expect(warning.recommendedActions[0].label).toContain('خفض');
    expect(warning.metrics[0].value).toContain('82');

    const insights = normalizeAiInsights(
      {
        summary: { en: 'Summary', ar: 'ملخص' },
        patterns: { best_platform: { platform: 'meta', score: 72, campaigns: 3 } },
        forecast: {
          predicted: { impressions: 1000, clicks: 40 },
          confidence: 'medium',
          confidence_score: 58,
          data_basis: { label_en: 'Based on 3 campaigns', label_ar: 'بناءً على ٣ حملات' },
        },
        budgetAllocation: {
          total_budget: 500,
          allocations: [
            {
              platform: 'meta',
              objective: 'traffic',
              share_pct: 60,
              amount: 300,
              rationale_en: 'Best',
              rationale_ar: 'الأفضل',
            },
          ],
        },
        data_sources: { demo: 2, platform: 0 },
      },
      'ar',
    );
    expect(insights.summary).toBe('ملخص');
    expect(insights.patterns[0].title).toContain('meta');
    expect(insights.forecast?.confidence).toBe(58);
    expect(insights.forecast?.confidenceLabel).toBe('medium');
    expect(insights.forecast?.basis).toContain('بناءً');
    expect(insights.budgetAllocation[0]).toMatchObject({
      amount: 300,
      percent: 60,
      rationale: 'الأفضل',
    });
    expect(insights.simulated).toBe(true);
  });

  it('gates AI UI on ads.manage (tenant.manage follows nav rule)', () => {
    expect(canUseAdsAi(['ads.manage'])).toBe(true);
    expect(canUseAdsAi(['tenant.manage'])).toBe(true);
    expect(canUseAdsAi(['content.create'])).toBe(false);
    expect(canUseAdsAi([])).toBe(false);
  });
});

describe('ads AI suggestion reasons + brand scope (live defect 2026-12-23)', () => {
  it('renders message_ar/message_en instead of the raw reason code', () => {
    const raw = {
      id: 's-ar',
      brand_id: 'b-test',
      reasons: [
        {
          code: 'no_organic_metrics_yet',
          params: {},
          message_en: 'Approved content with no organic metrics yet.',
          message_ar: 'محتوى معتمد بلا مقاييس عضوية بعد.',
        },
      ],
    };
    expect(normalizeAiSuggestion(raw, 'ar').reasons[0].text).toBe(
      'محتوى معتمد بلا مقاييس عضوية بعد.',
    );
    expect(normalizeAiSuggestion(raw, 'en').reasons[0].text).toBe(
      'Approved content with no organic metrics yet.',
    );
  });

  it('translates code-only and legacy bare-code reasons, never showing raw codes', () => {
    const suggestion = normalizeAiSuggestion(
      {
        id: 's-legacy',
        brand_id: 'b-test',
        reasons: [
          { code: 'no_organic_metrics_yet', params: {} },
          'low_organic_signal',
          'high_organic_signal',
          { code: 'some_future_code', params: {} },
        ],
      },
      'ar',
    );
    const texts = suggestion.reasons.map((r) => r.text);
    expect(texts).toEqual([
      (arMessages as Record<string, string>)['ads.ai.reason.no_organic_metrics_yet'],
      (arMessages as Record<string, string>)['ads.ai.reason.low_organic_signal'],
      (arMessages as Record<string, string>)['ads.ai.reason.high_organic_signal'],
      (arMessages as Record<string, string>)['ads.ai.reason.unknown'],
    ]);
    for (const text of texts) expect(text).not.toMatch(/^[a-z]+(_[a-z]+)+$/);
  });

  it('covers every intelligence.ts message code with ar/en i18n parity', () => {
    const source = readFileSync(
      resolve(__dirname, '../../packages/domain/src/ads/intelligence.ts'),
      'utf8',
    );
    const emitted = [...source.matchAll(/msg\(\s*\n?\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(emitted.length).toBeGreaterThan(20);
    for (const code of emitted) {
      expect(ADS_AI_REASON_CODES, code).toContain(code);
    }
    // Anomaly codes also surface as anomaly_<code> warning codes.
    for (const code of [
      'early_budget_exhaustion',
      'spend_spike',
      'cpc_doubling',
      'ctr_drop',
      'zero_delivery_day',
    ]) {
      expect(ADS_AI_REASON_CODES, `anomaly_${code}`).toContain(`anomaly_${code}`);
    }
    const ar = arMessages as Record<string, string>;
    const en = enMessages as Record<string, string>;
    for (const code of [...ADS_AI_REASON_CODES, 'unknown']) {
      const key = `ads.ai.reason.${code}`;
      expect(ar[key], key).toBeTruthy();
      expect(en[key], key).toBeTruthy();
      expect(ar[key]).not.toBe(en[key]);
      expect(aiReasonLabel(code === 'unknown' ? null : code, 'ar')).toBe(
        code === 'unknown' ? null : ar[key],
      );
      expect(aiReasonLabel(code === 'unknown' ? null : code, 'en')).toBe(
        code === 'unknown' ? null : en[key],
      );
    }
  });

  it('brand scope drops other-brand rows; no selection keeps all brands', () => {
    const rows = [
      { id: 's1', brandId: 'b-test' },
      { id: 's2', brandId: 'b-darna' },
      { id: 's3', brandId: 'b-lina' },
      { id: 's4', brandId: null },
    ];
    expect(scopeAiRowsToBrand(rows, 'b-test').map((r) => r.id)).toEqual(['s1']);
    expect(scopeAiRowsToBrand(rows, undefined)).toEqual(rows);
  });
});
