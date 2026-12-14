import { describe, expect, it } from 'vitest';
import {
  defaultAiModels,
  estimateReserveUsd,
  evaluateBudget,
  isAiAnalysisAvailable,
  isAiLiveEnabled,
  resolveAiAvailability,
  resolveAiEngineStatus,
  resolveAiPublicState,
  computeCostUsd,
} from '@oma/domain';

describe('AI availability and cost', () => {
  it('enables live only when the flag and key are both set', () => {
    expect(isAiLiveEnabled({ AI_LIVE_ENABLED: 'true' })).toBe(false);
    expect(isAiLiveEnabled({ AI_LIVE_ENABLED: 'true', OPENAI_API_KEY: 'sk-test' })).toBe(true);
    expect(
      isAiLiveEnabled({ AI_PROVIDER: 'grok', AI_LIVE_ENABLED: 'true', XAI_API_KEY: 'xai-test' }),
    ).toBe(true);
    expect(
      isAiLiveEnabled({ AI_PROVIDER: 'groq', AI_LIVE_ENABLED: 'true', GROQ_API_KEY: 'groq-test' }),
    ).toBe(true);
    expect(
      isAiLiveEnabled({
        AI_PROVIDER: 'gemini',
        AI_LIVE_ENABLED: 'true',
        GEMINI_API_KEY: 'google-test',
      }),
    ).toBe(true);
    expect(
      isAiLiveEnabled({ AI_PROVIDER: 'grok', AI_LIVE_ENABLED: 'true', OPENAI_API_KEY: 'sk-test' }),
    ).toBe(false);
    expect(
      isAiLiveEnabled({ AI_PROVIDER: 'groq', AI_LIVE_ENABLED: 'true', OPENAI_API_KEY: 'sk-test' }),
    ).toBe(false);
    expect(
      isAiAnalysisAvailable({
        NODE_ENV: 'production',
        AI_TEST_ADAPTER: '1',
        AI_LIVE_ENABLED: 'false',
      }),
    ).toBe(false);
    expect(resolveAiAvailability({ liveEnabled: true, providerConfigured: true })).toBe(
      'AVAILABLE',
    );
    expect(resolveAiAvailability({ liveEnabled: false, providerConfigured: true })).toBe(
      'NOT_CONFIGURED',
    );
    expect(
      resolveAiAvailability({
        liveEnabled: true,
        providerConfigured: true,
        budgetExhausted: true,
      }),
    ).toBe('BUDGET_EXHAUSTED');
  });

  it('reports billing_required when a key exists but live stays off', () => {
    expect(resolveAiPublicState({ providerConfigured: true, liveEnabled: false })).toBe(
      'billing_required',
    );
    expect(resolveAiPublicState({ providerConfigured: true, liveEnabled: true })).toBe('ready');
  });

  it('computes reserve cost and still enforces budgets before a call', () => {
    expect(defaultAiModels({}).defaultModel).toBe('gpt-4.1-mini');
    expect(defaultAiModels({ AI_PROVIDER: 'grok' })).toEqual({
      defaultModel: 'grok-4.7',
      reasoningModel: 'grok-4.7',
    });
    expect(defaultAiModels({ AI_PROVIDER: 'groq' })).toEqual({
      defaultModel: 'openai/gpt-oss-20b',
      reasoningModel: 'openai/gpt-oss-120b',
    });
    expect(defaultAiModels({ AI_PROVIDER: 'gemini' })).toEqual({
      defaultModel: 'gemini-3.8-flash',
      reasoningModel: 'gemini-3.8-flash',
    });
    expect(computeCostUsd('gpt-4.1-mini', 1_000_000, 1_000_000)).toBeCloseTo(2.0);
    const reserve = estimateReserveUsd({
      model: 'gpt-4.1',
      estimatedInputTokens: 1000,
      maxOutputTokens: 500,
    });
    expect(reserve).toBeGreaterThan(0);
    const denied = evaluateBudget({
      limits: { monthlyUsd: 25, dailyUsd: 2, maxInputTokens: 100, maxOutputTokens: 50 },
      snapshot: {
        monthlySpentUsd: 0,
        dailySpentUsd: 0,
        monthlyReservedUsd: 0,
        dailyReservedUsd: 0,
      },
      reserveUsd: 3,
      inputTokens: 10,
      outputTokens: 10,
    });
    expect(denied.ok).toBe(false);
  });
});

describe('single-source AI engine status (OMA-013)', () => {
  it('names the reason instead of contradicting surfaces', () => {
    // Groq key present but live flag off: configured, not available, reason named.
    expect(resolveAiEngineStatus({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-test' })).toMatchObject(
      {
        availability: 'NOT_CONFIGURED',
        reason: 'live_flag_off',
        provider: 'groq',
        providerConfigured: true,
        liveEnabled: false,
      },
    );
    expect(resolveAiEngineStatus({ AI_PROVIDER: 'groq', AI_LIVE_ENABLED: 'true' })).toMatchObject({
      availability: 'NOT_CONFIGURED',
      reason: 'provider_key_missing',
    });
    expect(
      resolveAiEngineStatus({
        AI_PROVIDER: 'groq',
        AI_LIVE_ENABLED: 'true',
        GROQ_API_KEY: 'groq-test',
      }),
    ).toMatchObject({ availability: 'AVAILABLE', reason: 'live', liveEnabled: true });
    expect(
      resolveAiEngineStatus(
        { AI_PROVIDER: 'groq', AI_LIVE_ENABLED: 'true', GROQ_API_KEY: 'groq-test' },
        { budgetExhausted: true },
      ),
    ).toMatchObject({ availability: 'BUDGET_EXHAUSTED', reason: 'budget_exhausted' });
  });
});
