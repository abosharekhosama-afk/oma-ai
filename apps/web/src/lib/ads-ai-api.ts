/**
 * Ads AI Intelligence API client (/api/v1/ads/ai/*, campaign AI analysis +
 * variants). The backend is built in parallel to the same contract, so every
 * response is normalised defensively: snake_case or camelCase keys, bare
 * arrays or { data } envelopes, optional/missing fields, and localised
 * ({ en, ar }) text objects are all accepted. Nothing here invents data —
 * absent fields stay absent and the UI shows honest empty states. Demo /
 * simulated sources keep their label (`sourceLabel` + `simulated`) so the UI
 * can badge them and never present them as real.
 *
 * No auto-spend: this client only reads, dismisses/snoozes/acknowledges, and
 * applies a recommended action when the caller explicitly confirms it.
 */
import { resolveLocale, t as translate } from '@oma/i18n';
import { api } from './api';
import type { AdsObjective, AdsPlatform } from './ads-api';

export type AiLocale = string;

export type AiKeyValue = { key: string; label: string; value: string };

export type AiRecommendedAction = {
  /** Stable key for React lists (id, else type/label + index). */
  key: string;
  type: string | null;
  label: string;
  description: string | null;
  /** The original action value, sent back verbatim as { action } on apply. */
  payload: unknown;
};

export type AiReason = { code: string | null; text: string };

export type AiSuggestedSetup = {
  platform: AdsPlatform | string | null;
  objective: AdsObjective | string | null;
  audienceText: string | null;
  locations: string[];
  interests: string[];
  genders: string[];
  languages: string[];
  ageMin: number | null;
  ageMax: number | null;
  budgetTotal: number | null;
  budgetDaily: number | null;
  currency: string | null;
  durationDays: number | null;
};

export type AiPostPreview = {
  title: string | null;
  caption: string | null;
  imageUrl: string | null;
  channel: string | null;
};

export type AiSuggestion = {
  id: string;
  postId: string | null;
  brandId: string | null;
  brandName: string | null;
  /** 0–100 display score, or null when the server sent none. */
  score: number | null;
  reasons: AiReason[];
  suggested: AiSuggestedSetup;
  sourceLabel: string | null;
  simulated: boolean;
  postPreview: AiPostPreview;
  status: string | null;
  createdAt: string | null;
};

export type AiSeverity = 'critical' | 'severe' | 'high' | 'warning' | 'medium' | 'low' | 'info';

export type AiWarning = {
  id: string;
  campaignId: string | null;
  campaignName: string | null;
  brandId: string | null;
  severity: AiSeverity;
  title: string | null;
  analysis: string | null;
  recommendedActions: AiRecommendedAction[];
  metrics: AiKeyValue[];
  sourceLabel: string | null;
  simulated: boolean;
  status: string | null;
  createdAt: string | null;
};

export type AiInsightItem = {
  key: string;
  title: string;
  description: string | null;
  value: string | null;
};

export type AiBudgetAllocation = {
  key: string;
  label: string;
  amount: number | null;
  percent: number | null;
  currency: string | null;
  rationale: string | null;
};

export type AiInsights = {
  summary: string | null;
  patterns: AiInsightItem[];
  forecast: {
    text: string | null;
    /** 0–100, or null. */
    confidence: number | null;
    confidenceLabel: string | null;
    basis: string | null;
    metrics: AiKeyValue[];
  } | null;
  anomalies: AiInsightItem[];
  budgetAllocation: AiBudgetAllocation[];
  sourceLabel: string | null;
  simulated: boolean;
  generatedAt: string | null;
};

export type AiListeningAlert = {
  id: string;
  brandId: string | null;
  brandName: string | null;
  /** Trend / moment headline. */
  title: string;
  description: string | null;
  sentiment: string | null;
  sentimentScore: number | null;
  volume: number | null;
  suggestedAction: string | null;
  postId: string | null;
  campaignId: string | null;
  sourceLabel: string | null;
  simulated: boolean;
  createdAt: string | null;
  expiresAt: string | null;
};

export type AiListeningContext = {
  sentiment: string | null;
  sentimentScore: number | null;
  summary: string | null;
  negativeWave: boolean;
  alerts: AiListeningAlert[];
};

export type AiCampaignAnalysis = {
  summary: string | null;
  healthScore: number | null;
  strengths: AiReason[];
  risks: AiReason[];
  recommendations: AiRecommendedAction[];
  metrics: AiKeyValue[];
  warnings: AiWarning[];
  listening: AiListeningContext | null;
  sourceLabel: string | null;
  simulated: boolean;
  generatedAt: string | null;
};

export type AiVariant = {
  id: string;
  name: string;
  headline: string | null;
  caption: string | null;
  imageUrl: string | null;
  platform: string | null;
  score: number | null;
  status: string | null;
  cta: string | null;
  recommended: boolean;
  rationale: string | null;
  metrics: AiKeyValue[];
  sourceLabel: string | null;
  simulated: boolean;
};

export type AiVariantsResult = {
  variants: AiVariant[];
  winnerId: string | null;
  recommendation: string | null;
  sourceLabel: string | null;
  simulated: boolean;
};

// ---------------------------------------------------------------------------
// Defensive normalisation helpers
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function pick(obj: Rec, keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key];
  }
  return undefined;
}

/** Text from a string, a localised { en, ar } object, or a labelled object. */
export function aiText(value: unknown, locale: AiLocale): string | null {
  if (typeof value === 'string') return value.trim() ? value.trim() : null;
  if (typeof value === 'number') return String(value);
  const obj = rec(value);
  const localised = pick(obj, locale === 'ar' ? ['ar', 'en'] : ['en', 'ar']);
  if (typeof localised === 'string' && localised.trim()) return localised.trim();
  // *_en / *_ar field pairs (message_en, label_ar, analysis_en, …).
  const suffixes = locale === 'ar' ? ['ar', 'en'] : ['en', 'ar'];
  for (const base of [
    'message',
    'label',
    'effect',
    'analysis',
    'rationale',
    'reason',
    'summary',
    'title',
    'name',
    'text',
    'description',
    'headline',
    'caption',
    'detail',
  ]) {
    for (const suffix of suffixes) {
      const value = obj[`${base}_${suffix}`];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  const labelled = pick(obj, [
    'label',
    'title',
    'name',
    'text',
    'summary',
    'description',
    'detail',
  ]);
  if (labelled !== undefined && labelled !== value) return aiText(labelled, locale);
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function strList(value: unknown, locale: AiLocale): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => aiText(item, locale))
      .filter((item): item is string => Boolean(item));
  }
  const single = aiText(value, locale);
  return single ? [single] : [];
}

/** Score/confidence as 0–100 (accepts 0–1 ratios and 0–100 percents). */
export function aiPercent(value: unknown): number | null {
  const parsed = num(value);
  if (parsed === null) return null;
  const pct = parsed <= 1 ? parsed * 100 : parsed;
  return Math.max(0, Math.min(100, pct));
}

function unwrap(value: unknown): unknown {
  const obj = rec(value);
  if ('data' in obj && obj.data !== undefined) return obj.data;
  return value;
}

/** Array from a bare array, { data: [] }, or { <key>: [] } envelope. */
function listOf(value: unknown, keys: string[]): unknown[] {
  const inner = unwrap(value);
  if (Array.isArray(inner)) return inner;
  const obj = rec(inner);
  for (const key of keys) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  return [];
}

function sourceOf(obj: Rec, locale: AiLocale): { sourceLabel: string | null; simulated: boolean } {
  const label = aiText(
    pick(obj, [
      'sourceLabel',
      'source_label',
      'source',
      'dataSource',
      'data_source',
      'mode',
      'origin',
    ]),
    locale,
  );
  const flag = pick(obj, ['simulated', 'isSimulated', 'is_simulated', 'demo', 'isDemo', 'is_demo']);
  const counts = rec(pick(obj, ['dataSources', 'data_sources', 'sources']));
  const demoCount = num(counts.demo) ?? 0;
  const platformCount = num(counts.platform) ?? 0;
  const simulated =
    flag === true ||
    (label !== null && /demo|simulat|fixture|sample|seed/i.test(label)) ||
    (demoCount > 0 && platformCount === 0);
  return {
    sourceLabel:
      label ??
      (demoCount > 0 || platformCount > 0
        ? `demo: ${demoCount} · platform: ${platformCount}`
        : null),
    simulated,
  };
}

function metricsOf(value: unknown, locale: AiLocale): AiKeyValue[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => {
      const obj = rec(item);
      const label = aiText(pick(obj, ['label', 'name', 'key', 'metric']), locale);
      const raw = pick(obj, ['value', 'amount', 'current']);
      const text = aiText(raw, locale);
      if (!label || text === null) return [];
      return [{ key: `${label}-${index}`, label, value: text }];
    });
  }
  const obj = rec(value);
  return Object.entries(obj).flatMap(([key, raw]) => {
    if (raw === null || raw === undefined || typeof raw === 'object') return [];
    return [{ key, label: key, value: String(raw) }];
  });
}

/**
 * Every AdsAiMessage code the domain engine can emit
 * (packages/domain/src/ads/intelligence.ts: promote reasons, campaign
 * warning signals, anomalies as `anomaly_<code>`, listening alerts), plus
 * legacy stored codes (`low_organic_signal` / `high_organic_signal`) from
 * suggestion rows written before the current reason set. Each code has an
 * `ads.ai.reason.<code>` label in both locales; a raw code must never reach
 * the UI (stored rows may carry only `{ code, params }`, no message text).
 */
export const ADS_AI_REASON_CODES = [
  // Promote-suggestion reasons (scorePromoteCandidate).
  'strong_organic_engagement',
  'solid_organic_engagement',
  'no_organic_metrics_yet',
  'recent_content',
  'brand_fit_keywords',
  'has_creative',
  'listening_trend_overlap',
  'already_promoted_before',
  // Legacy stored suggestion reasons.
  'low_organic_signal',
  'high_organic_signal',
  // Campaign warning signals + warning codes (evaluateCampaignWarnings).
  'underperformance',
  'no_delivery',
  'low_ctr',
  'high_cpc',
  'high_cpm',
  'low_conversion_rate',
  'low_roas',
  'spend_pace_fast',
  'spend_pace_slow',
  // Anomalies (detectAdAnomalies), bare and as warning codes.
  'early_budget_exhaustion',
  'spend_spike',
  'cpc_doubling',
  'ctr_drop',
  'zero_delivery_day',
  'anomaly_early_budget_exhaustion',
  'anomaly_spend_spike',
  'anomaly_cpc_doubling',
  'anomaly_ctr_drop',
  'anomaly_zero_delivery_day',
  // Listening alerts (buildListeningAlerts).
  'trend_rising',
  'topic_momentum',
  'complaint_wave',
  'negative_wave',
  'positive_sentiment_moment',
  'competitor_negative_sentiment',
] as const;

const ADS_AI_REASON_CODE_SET: ReadonlySet<string> = new Set(ADS_AI_REASON_CODES);

/** Localised label for a known reason/signal code, or null when unknown. */
export function aiReasonLabel(code: string | null | undefined, locale: AiLocale): string | null {
  if (!code || !ADS_AI_REASON_CODE_SET.has(code)) return null;
  const key = `ads.ai.reason.${code}`;
  const label = translate(resolveLocale(locale), key);
  return label === key ? null : label;
}

/**
 * Defence in depth for brand-scoped views: when a brand filter/scope is
 * selected, drop any row the API returned for another brand (or with no
 * brand) instead of rendering it under the selected brand. With no brand
 * selected every row passes (all-brands view).
 */
export function scopeAiRowsToBrand<T extends { brandId: string | null }>(
  rows: T[],
  brandId: string | undefined,
): T[] {
  if (!brandId) return rows;
  return rows.filter((row) => row.brandId === brandId);
}

function reasonsOf(value: unknown, locale: AiLocale): AiReason[] {
  if (!Array.isArray(value)) {
    const single = aiText(value, locale);
    if (!single) return [];
    // A bare stored code string is translated, never shown raw.
    const label = aiReasonLabel(single, locale);
    return [{ code: label ? single : null, text: label ?? single }];
  }
  return value.flatMap((item) => {
    if (typeof item === 'string') {
      const raw = item.trim();
      const label = aiReasonLabel(raw, locale);
      return raw ? [{ code: label ? raw : null, text: label ?? raw }] : [];
    }
    const obj = rec(item);
    const code = aiText(pick(obj, ['code', 'key', 'type']), locale);
    // AdsAiMessage rows carry message_en/message_ar; aiText(obj) reads that
    // pair in the active locale. Rows stored with only { code, params }
    // fall back to the localised code label — never the raw code.
    const text =
      aiText(
        pick(obj, [
          'label',
          'title',
          'text',
          'reason',
          'description',
          'detail',
          'message',
          ...(locale === 'ar' ? ['message_ar', 'message_en'] : ['message_en', 'message_ar']),
        ]),
        locale,
      ) ??
      aiText(obj, locale) ??
      aiReasonLabel(code, locale) ??
      (code ? translate(resolveLocale(locale), 'ads.ai.reason.unknown') : null);
    if (!text) return [];
    const detail = aiText(pick(obj, ['detail', 'description']), locale);
    return [{ code, text: detail && detail !== text ? `${text} — ${detail}` : text }];
  });
}

function actionsOf(value: unknown, locale: AiLocale): AiRecommendedAction[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    if (typeof item === 'string') {
      return item.trim()
        ? [{ key: `${item}-${index}`, type: item, label: item, description: null, payload: item }]
        : [];
    }
    const obj = rec(item);
    const type = aiText(pick(obj, ['type', 'action', 'kind', 'code']), locale);
    const label =
      aiText(pick(obj, ['label', 'title', 'name', 'text', 'summary']), locale) ??
      aiText(
        pick(obj, locale === 'ar' ? ['label_ar', 'label_en'] : ['label_en', 'label_ar']),
        locale,
      ) ??
      type;
    if (!label) return [];
    const description =
      aiText(
        pick(obj, [
          'description',
          'detail',
          'rationale',
          'reason',
          'impact',
          'expectedImpact',
          'expected_impact',
          ...(locale === 'ar' ? ['effect_ar', 'effect_en'] : ['effect_en', 'effect_ar']),
        ]),
        locale,
      ) ?? null;
    const id = aiText(pick(obj, ['id']), locale);
    return [{ key: id ?? `${type ?? label}-${index}`, type, label, description, payload: item }];
  });
}

function severityOf(value: unknown): AiSeverity {
  const raw = typeof value === 'string' ? value.toLowerCase() : '';
  if (/crit|urgent/.test(raw)) return 'critical';
  if (/severe/.test(raw)) return 'severe';
  if (/high/.test(raw)) return 'high';
  if (/warning|warn/.test(raw)) return 'warning';
  if (/medium|moderate|mid/.test(raw)) return 'medium';
  if (/low|minor/.test(raw)) return 'low';
  return 'info';
}

function idOf(obj: Rec, fallback: string): string {
  const id = pick(obj, ['id', 'uuid']);
  return id === undefined ? fallback : String(id);
}

// ---------------------------------------------------------------------------
// Normalisers (exported for tests / reuse)
// ---------------------------------------------------------------------------

export function normalizeAiSuggestion(raw: unknown, locale: AiLocale, index = 0): AiSuggestion {
  const obj = rec(raw);
  const suggested = rec(pick(obj, ['suggested', 'suggestion', 'setup', 'recommended', 'plan']));
  const audienceRaw = pick(suggested, ['audience', 'targeting']);
  const audience = rec(audienceRaw);
  const budgetRaw = pick(suggested, ['budget', 'budgetTotal', 'budget_total', 'amount']);
  const budget = rec(budgetRaw);
  const preview = rec(
    pick(obj, [
      'postPreview',
      'post_preview',
      'post',
      'content',
      'contentItem',
      'content_item',
      'preview',
    ]),
  );
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  return {
    id: idOf(obj, `suggestion-${index}`),
    postId:
      aiText(
        pick(obj, [
          'postId',
          'post_id',
          'contentItemId',
          'content_item_id',
          'contentId',
          'content_id',
        ]),
        locale,
      ) ?? aiText(pick(preview, ['id', 'postId', 'post_id']), locale),
    brandId: aiText(pick(obj, ['brandId', 'brand_id']), locale),
    brandName:
      aiText(pick(obj, ['brandName', 'brand_name']), locale) ??
      aiText(pick(preview, ['brandName', 'brand_name']), locale),
    score: aiPercent(pick(obj, ['score', 'confidence', 'rankScore', 'rank_score'])),
    reasons: reasonsOf(pick(obj, ['reasons', 'reason', 'why', 'signals']), locale),
    suggested: {
      platform: aiText(pick(suggested, ['platform', 'channel']), locale)?.toLowerCase() ?? null,
      objective: aiText(pick(suggested, ['objective', 'goal']), locale)?.toLowerCase() ?? null,
      audienceText:
        typeof audienceRaw === 'string'
          ? audienceRaw
          : aiText(pick(audience, ['summary', 'label', 'description', 'name']), locale),
      locations: strList(pick(audience, ['locations', 'location', 'geo']), locale),
      interests: strList(pick(audience, ['interests', 'interest']), locale),
      genders: strList(pick(audience, ['genders', 'gender']), locale),
      languages: strList(pick(audience, ['languages', 'language']), locale),
      ageMin: num(pick(audience, ['ageMin', 'age_min'])),
      ageMax: num(pick(audience, ['ageMax', 'age_max'])),
      budgetTotal:
        num(
          typeof budgetRaw === 'object'
            ? pick(budget, ['total', 'amount', 'budgetTotal', 'budget_total'])
            : budgetRaw,
        ) ?? num(pick(suggested, ['budgetTotal', 'budget_total'])),
      budgetDaily:
        num(pick(budget, ['daily', 'budgetDaily', 'budget_daily'])) ??
        num(pick(suggested, ['budgetDaily', 'budget_daily', 'dailyBudget', 'daily_budget'])),
      currency:
        aiText(pick(budget, ['currency']), locale) ?? aiText(pick(suggested, ['currency']), locale),
      durationDays:
        num(pick(suggested, ['durationDays', 'duration_days', 'days', 'duration'])) ??
        num(pick(budget, ['durationDays', 'duration_days', 'days'])),
    },
    sourceLabel,
    simulated,
    postPreview: {
      title:
        aiText(pick(preview, ['title', 'headline', 'name']), locale) ?? aiText(preview, locale),
      caption: aiText(pick(preview, ['caption', 'body', 'text', 'excerpt']), locale),
      imageUrl: aiText(
        pick(preview, [
          'imageUrl',
          'image_url',
          'thumbnailUrl',
          'thumbnail_url',
          'mediaUrl',
          'media_url',
          'preview_asset_url',
          'previewAssetUrl',
          'image',
        ]),
        locale,
      ),
      channel: aiText(pick(preview, ['channel', 'platform', 'network']), locale),
    },
    status: aiText(pick(obj, ['status', 'state']), locale),
    createdAt: aiText(
      pick(obj, ['createdAt', 'created_at', 'generatedAt', 'generated_at']),
      locale,
    ),
  };
}

export function normalizeAiWarning(raw: unknown, locale: AiLocale, index = 0): AiWarning {
  const obj = rec(raw);
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  return {
    id: idOf(obj, `warning-${index}`),
    campaignId: aiText(pick(obj, ['campaignId', 'campaign_id']), locale),
    campaignName:
      aiText(pick(obj, ['campaignName', 'campaign_name']), locale) ??
      aiText(pick(rec(pick(obj, ['campaign'])), ['name', 'campaign_name']), locale),
    brandId: aiText(pick(obj, ['brandId', 'brand_id']), locale),
    severity: severityOf(pick(obj, ['severity', 'level', 'priority'])),
    title:
      aiText(pick(obj, ['title', 'headline', 'name']), locale) ??
      aiReasonLabel(aiText(pick(obj, ['code', 'type']), locale), locale) ??
      aiText(pick(obj, ['code', 'type']), locale)?.replace(/[_-]+/g, ' ') ??
      null,
    analysis:
      aiText(
        pick(obj, [
          'analysis',
          'description',
          'detail',
          'message',
          'summary',
          'explanation',
          'body',
        ]),
        locale,
      ) ??
      aiText(obj, locale) ??
      (Array.isArray(obj.signals)
        ? obj.signals
            .map((signal) => aiText(signal, locale))
            .filter(Boolean)
            .join(' ') || null
        : null),
    recommendedActions: actionsOf(
      pick(obj, ['recommendedActions', 'recommended_actions', 'actions', 'recommendations']),
      locale,
    ),
    metrics: (() => {
      const direct = metricsOf(
        pick(obj, ['metrics', 'metrics_summary', 'evidence', 'stats']),
        locale,
      );
      if (direct.length) return direct;
      const signals = pick(obj, ['signals']);
      if (!Array.isArray(signals)) return direct;
      return signals.flatMap((signal, i) => {
        const row = rec(signal);
        const label = aiText(pick(row, ['metric', 'area', 'code']), locale);
        const value = pick(row, ['value']);
        if (!label || value === undefined) return [];
        const benchmark = pick(row, ['benchmark']);
        return [
          {
            key: `${label}-${i}`,
            label,
            value:
              benchmark != null
                ? `${String(value)} (benchmark ${String(benchmark)})`
                : String(value),
          },
        ];
      });
    })(),
    sourceLabel,
    simulated,
    status: aiText(pick(obj, ['status', 'state']), locale),
    createdAt: aiText(pick(obj, ['createdAt', 'created_at', 'detectedAt', 'detected_at']), locale),
  };
}

function insightItemsOf(value: unknown, locale: AiLocale): AiInsightItem[] {
  if (!Array.isArray(value)) {
    const obj = rec(value);
    // Patterns object form: { best_platform: {platform, score, campaigns}, … }
    const bestEntries = Object.entries(obj).filter(
      ([key, entry]) => key.startsWith('best_') && entry && typeof entry === 'object',
    );
    if (bestEntries.length) {
      return bestEntries.map(([key, entry]) => {
        const row = rec(entry);
        const name =
          aiText(
            pick(row, ['platform', 'objective', 'interest', 'hook_type', 'hookType']),
            locale,
          ) ?? '';
        const score = num(pick(row, ['score']));
        const campaigns = num(pick(row, ['campaigns']));
        return {
          key,
          title: `${key.replace(/^best_/, '').replace(/[_-]+/g, ' ')}: ${name}`,
          description: campaigns !== null ? `${campaigns} campaigns` : null,
          value: score !== null ? String(score) : null,
        };
      });
    }
    const single = aiText(value, locale);
    return single ? [{ key: 'item-0', title: single, description: null, value: null }] : [];
  }
  return value.flatMap((item, index) => {
    if (typeof item === 'string') {
      const raw = item.trim();
      return raw
        ? [
            {
              key: `item-${index}`,
              title: aiReasonLabel(raw, locale) ?? raw,
              description: null,
              value: null,
            },
          ]
        : [];
    }
    const obj = rec(item);
    const title =
      aiText(pick(obj, ['title', 'label', 'name', 'pattern', 'headline']), locale) ??
      aiText(obj, locale) ??
      aiReasonLabel(aiText(pick(obj, ['code', 'key', 'type']), locale), locale);
    const description = aiText(
      pick(obj, ['description', 'detail', 'summary', 'explanation', 'rationale', 'body']),
      locale,
    );
    if (!title && !description) return [];
    const rawValue = pick(obj, ['value', 'amount', 'share', 'percent', 'percentage']);
    return [
      {
        key: idOf(obj, `item-${index}`),
        title: title ?? (description as string),
        description: title ? description : null,
        value: rawValue === undefined ? null : aiText(rawValue, locale),
      },
    ];
  });
}

export function normalizeAiInsights(raw: unknown, locale: AiLocale): AiInsights {
  const obj = rec(unwrap(raw));
  const forecastRaw = pick(obj, ['forecast', 'projection', 'outlook']);
  const forecastObj = rec(forecastRaw);
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  const allocationRaw = pick(obj, [
    'budgetAllocation',
    'budget_allocation',
    'allocation',
    'allocations',
  ]);
  const allocationList = Array.isArray(allocationRaw)
    ? allocationRaw
    : Array.isArray(rec(allocationRaw).allocations)
      ? (rec(allocationRaw).allocations as unknown[])
      : Object.entries(rec(allocationRaw)).map(([label, value]) =>
          value && typeof value === 'object'
            ? { label, ...(value as Rec) }
            : { label, amount: value },
        );
  const narrative = rec(pick(obj, ['narrative']));
  const bulletsRaw = locale === 'ar' ? narrative.bullets_ar : narrative.bullets_en;
  const bullets = (Array.isArray(bulletsRaw) ? bulletsRaw : [])
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((title, index) => ({ key: `bullet-${index}`, title, description: null, value: null }));
  return {
    summary:
      aiText(narrative, locale) ??
      aiText(pick(obj, ['summary', 'overview', 'analysis']), locale) ??
      aiText(obj, locale),
    patterns: [...bullets, ...insightItemsOf(pick(obj, ['patterns', 'pattern', 'trends']), locale)],
    forecast:
      forecastRaw === undefined
        ? null
        : {
            text:
              typeof forecastRaw === 'string'
                ? forecastRaw
                : aiText(
                    pick(forecastObj, ['summary', 'text', 'narrative', 'description', 'label']),
                    locale,
                  ),
            confidence: aiPercent(
              pick(forecastObj, ['confidenceScore', 'confidence_score', 'confidence']),
            ),
            confidenceLabel:
              typeof forecastObj.confidence === 'string' ? forecastObj.confidence : null,
            basis:
              aiText(
                pick(forecastObj, [
                  'basis',
                  'basedOn',
                  'based_on',
                  'rationale',
                  'method',
                  'sourceNote',
                  'source_note',
                ]),
                locale,
              ) ?? aiText(rec(pick(forecastObj, ['data_basis', 'dataBasis'])), locale),
            metrics: metricsOf(
              pick(forecastObj, ['metrics', 'values', 'estimates', 'predicted']),
              locale,
            ),
          },
    anomalies: insightItemsOf(pick(obj, ['anomalies', 'anomaly', 'outliers']), locale),
    budgetAllocation: allocationList.flatMap((item, index) => {
      const row = rec(item);
      const platformLabel = aiText(pick(row, ['platform', 'channel']), locale);
      const objectiveLabel = aiText(pick(row, ['objective']), locale);
      const label =
        aiText(pick(row, ['label', 'name', 'campaignName', 'campaign_name']), locale) ??
        ([platformLabel, objectiveLabel].filter(Boolean).join(' · ') || null);
      if (!label) return [];
      return [
        {
          key: idOf(row, `alloc-${index}`),
          label,
          amount: num(
            pick(row, ['amount', 'budget', 'budgetTotal', 'budget_total', 'value', 'spend']),
          ),
          percent: aiPercent(
            pick(row, ['percent', 'percentage', 'share', 'share_pct', 'sharePct']),
          ),
          currency: aiText(pick(row, ['currency']), locale),
          rationale: aiText(
            pick(row, ['rationale', 'reason', 'description', 'why']) ?? row,
            locale,
          ),
        },
      ];
    }),
    sourceLabel:
      aiText(
        pick(
          obj,
          locale === 'ar'
            ? ['data_basis_label_ar', 'data_basis_label_en']
            : ['data_basis_label_en', 'data_basis_label_ar'],
        ),
        locale,
      ) ?? sourceLabel,
    simulated,
    generatedAt: aiText(
      pick(obj, [
        'generatedAt',
        'generated_at',
        'computed_at',
        'computedAt',
        'updatedAt',
        'updated_at',
      ]),
      locale,
    ),
  };
}

export function normalizeAiListeningAlert(
  raw: unknown,
  locale: AiLocale,
  index = 0,
): AiListeningAlert {
  const obj = rec(raw);
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  return {
    id: idOf(obj, `alert-${index}`),
    brandId: aiText(pick(obj, ['brandId', 'brand_id']), locale),
    brandName: aiText(pick(obj, ['brandName', 'brand_name']), locale),
    title:
      aiText(
        pick(obj, ['title', 'trend', 'moment', 'headline', 'topic', 'name', 'label', 'term']),
        locale,
      ) ??
      aiText(obj, locale) ??
      aiReasonLabel(aiText(pick(obj, ['code', 'key', 'type']), locale), locale) ??
      '',
    description:
      aiText(pick(obj, ['description', 'detail', 'summary', 'body', 'message']), locale) ??
      (pick(obj, ['term']) !== undefined ? aiText(obj, locale) : null),
    sentiment: aiText(
      pick(obj, ['sentiment', 'sentimentLabel', 'sentiment_label', 'tone']),
      locale,
    ),
    sentimentScore: num(pick(obj, ['sentimentScore', 'sentiment_score', 'score'])),
    volume: num(pick(obj, ['volume', 'mentions', 'mentionCount', 'mention_count', 'count'])),
    suggestedAction: aiText(
      pick(obj, ['suggestedAction', 'suggested_action', 'recommendation', 'action', 'cta']),
      locale,
    ),
    postId: aiText(pick(obj, ['postId', 'post_id', 'contentItemId', 'content_item_id']), locale),
    campaignId: aiText(pick(obj, ['campaignId', 'campaign_id']), locale),
    sourceLabel,
    simulated,
    createdAt: aiText(pick(obj, ['createdAt', 'created_at', 'detectedAt', 'detected_at']), locale),
    expiresAt: aiText(pick(obj, ['expiresAt', 'expires_at', 'endsAt', 'ends_at']), locale),
  };
}

function listeningContextOf(value: unknown, locale: AiLocale): AiListeningContext | null {
  if (value === undefined || value === null) return null;
  const obj = rec(value);
  const alertsRaw = pick(obj, ['alerts', 'listeningAlerts', 'listening_alerts']);
  const brandSentiment = rec(pick(obj, ['brand_sentiment', 'brandSentiment']));
  const positiveShare = num(brandSentiment.positive_share);
  const negativeShare = num(brandSentiment.negative_share);
  const sentiment =
    aiText(pick(obj, ['sentiment', 'sentimentLabel', 'sentiment_label', 'tone']), locale) ??
    (brandSentiment.negative_wave === true
      ? 'negative'
      : positiveShare !== null && negativeShare !== null
        ? positiveShare > negativeShare
          ? 'positive'
          : negativeShare > 0
            ? 'mixed'
            : 'neutral'
        : null);
  const summary =
    aiText(pick(obj, ['summary', 'description', 'detail', 'text']), locale) ??
    aiText(
      pick(
        obj,
        locale === 'ar'
          ? ['negative_wave_warning_ar', 'negative_wave_warning_en']
          : ['negative_wave_warning_en', 'negative_wave_warning_ar'],
      ),
      locale,
    );
  const negativeFlag =
    pick(obj, ['negativeWave', 'negative_wave', 'negative', 'warning']) ??
    brandSentiment.negative_wave;
  const sentimentScore = num(pick(obj, ['sentimentScore', 'sentiment_score', 'score']));
  const alerts = (Array.isArray(alertsRaw) ? alertsRaw : []).map((item, i) =>
    normalizeAiListeningAlert(item, locale, i),
  );
  const negativeWave =
    negativeFlag === true ||
    (sentiment !== null && /negativ|hostile|angry/i.test(sentiment)) ||
    (sentimentScore !== null && sentimentScore < 0) ||
    alerts.some(
      (alert) =>
        (alert.sentiment !== null && /negativ|hostile|angry/i.test(alert.sentiment)) ||
        (alert.sentimentScore !== null && alert.sentimentScore < 0),
    );
  if (!sentiment && !summary && sentimentScore === null && alerts.length === 0) return null;
  return { sentiment, sentimentScore, summary, negativeWave, alerts };
}

export function normalizeAiCampaignAnalysis(raw: unknown, locale: AiLocale): AiCampaignAnalysis {
  const obj = rec(unwrap(raw));
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  const warningsRaw = pick(obj, ['warnings', 'alerts']);
  return {
    summary: aiText(
      pick(obj, ['summary', 'analysis', 'narrative', 'overview', 'description']),
      locale,
    ),
    healthScore: aiPercent(
      pick(obj, ['healthScore', 'health_score', 'efficiencyScore', 'efficiency_score', 'score']),
    ),
    strengths: reasonsOf(pick(obj, ['strengths', 'positives', 'whatWorks', 'what_works']), locale),
    risks: [
      ...reasonsOf(pick(obj, ['risks', 'weaknesses', 'issues', 'concerns']), locale),
      ...reasonsOf(pick(obj, ['anomalies']), locale),
    ],
    recommendations: actionsOf(
      pick(obj, ['recommendations', 'recommendedActions', 'recommended_actions', 'actions']),
      locale,
    ),
    metrics: [
      ...metricsOf(pick(obj, ['metrics', 'metrics_summary', 'evidence', 'stats']), locale),
      ...metricsOf(pick(obj, ['spend_pace', 'spendPace']), locale),
      ...metricsOf(pick(obj, ['vs_benchmark', 'vsBenchmark']), locale),
    ],
    warnings: (Array.isArray(warningsRaw) ? warningsRaw : []).map((item, i) =>
      normalizeAiWarning(item, locale, i),
    ),
    listening: listeningContextOf(
      pick(obj, [
        'listening',
        'listeningContext',
        'listening_context',
        'sentimentContext',
        'sentiment',
      ]),
      locale,
    ),
    sourceLabel,
    simulated,
    generatedAt: aiText(
      pick(obj, ['generatedAt', 'generated_at', 'updatedAt', 'updated_at']),
      locale,
    ),
  };
}

export function normalizeAiVariant(raw: unknown, locale: AiLocale, index = 0): AiVariant {
  const obj = rec(raw);
  const creative = rec(pick(obj, ['creative']));
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  const recommendedFlag = pick(obj, [
    'recommended',
    'isWinner',
    'is_winner',
    'winner',
    'isRecommended',
    'is_recommended',
  ]);
  return {
    id: idOf(obj, `variant-${index}`),
    name:
      aiText(pick(obj, ['name', 'label', 'title']), locale) ??
      aiText(pick(obj, ['angle']), locale)?.replace(/[_-]+/g, ' ') ??
      aiText(pick(obj, ['headline']), locale) ??
      `Variant ${index + 1}`,
    headline:
      aiText(pick(obj, ['headline']), locale) ??
      aiText(pick(creative, ['title', 'headline']), locale),
    caption:
      aiText(
        pick(obj, ['caption', 'body', 'text', 'copy', 'primaryText', 'primary_text']),
        locale,
      ) ?? aiText(pick(creative, ['caption', 'body', 'text']), locale),
    imageUrl:
      aiText(pick(obj, ['imageUrl', 'image_url', 'mediaUrl', 'media_url', 'image']), locale) ??
      aiText(pick(creative, ['imageUrl', 'image_url', 'image']), locale),
    platform: aiText(pick(obj, ['platform', 'channel']), locale),
    score: aiPercent(pick(obj, ['score', 'predictedScore', 'predicted_score', 'confidence'])),
    status: aiText(pick(obj, ['status', 'state']), locale),
    cta: aiText(pick(obj, ['cta', 'callToAction', 'call_to_action']), locale),
    recommended: recommendedFlag === true,
    rationale: aiText(pick(obj, ['rationale', 'reason', 'why', 'description']), locale),
    metrics: metricsOf(
      pick(obj, ['metrics', 'predictedMetrics', 'predicted_metrics', 'performance', 'estimates']),
      locale,
    ),
    sourceLabel,
    simulated,
  };
}

export function normalizeAiVariants(raw: unknown, locale: AiLocale): AiVariantsResult {
  const inner = unwrap(raw);
  const obj = rec(inner);
  const { sourceLabel, simulated } = sourceOf(obj, locale);
  const variants = listOf(raw, ['variants', 'items', 'results']).map((item, i) =>
    normalizeAiVariant(item, locale, i),
  );
  const rankingRaw =
    pick(obj, ['ranking']) ??
    pick(rec(pick(obj, ['winner', 'rankingResult', 'ranking_result'])), ['ranking']);
  if (Array.isArray(rankingRaw)) {
    for (const entry of rankingRaw) {
      const row = rec(entry);
      const variant = variants.find((item) => item.id === String(pick(row, ['id']) ?? ''));
      if (!variant) continue;
      if (variant.score === null) variant.score = aiPercent(pick(row, ['score']));
      if (!variant.metrics.length) {
        variant.metrics = metricsOf(
          Object.fromEntries(
            Object.entries(row).filter(([key]) => key !== 'id' && key !== 'score'),
          ),
          locale,
        );
      }
    }
  }
  const winnerId =
    aiText(
      pick(obj, ['winnerId', 'winner_id', 'recommendedVariantId', 'recommended_variant_id']),
      locale,
    ) ??
    aiText(pick(rec(pick(obj, ['winner'])), ['winner_id', 'winnerId', 'id']), locale) ??
    (typeof obj.winner === 'string' ? obj.winner : null);
  if (winnerId) {
    for (const variant of variants) {
      if (variant.id === winnerId) variant.recommended = true;
    }
  }
  return {
    variants,
    winnerId: winnerId ?? variants.find((variant) => variant.recommended)?.id ?? null,
    recommendation:
      aiText(
        pick(obj, [
          'recommendation',
          'winnerRationale',
          'winner_rationale',
          'rationale',
          'summary',
        ]),
        locale,
      ) ??
      aiText(obj, locale) ??
      aiText(rec(pick(obj, ['winner'])), locale),
    sourceLabel,
    simulated,
  };
}

// ---------------------------------------------------------------------------
// Endpoints (existing ads convention: /api/v1/ads/*, brand_id query; brandId
// is sent alongside so either contract spelling works)
// ---------------------------------------------------------------------------

function brandQuery(brandId?: string): string {
  if (!brandId) return '';
  const params = new URLSearchParams({ brand_id: brandId, brandId });
  return `?${params.toString()}`;
}

function aiPost<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

export async function listAiSuggestions(
  brandId: string | undefined,
  locale: AiLocale,
): Promise<AiSuggestion[]> {
  const res = await api<unknown>(`/api/v1/ads/ai/suggestions${brandQuery(brandId)}`, {
    cache: 'no-store',
  });
  return scopeAiRowsToBrand(
    listOf(res, ['suggestions', 'items', 'results']).map((item, i) =>
      normalizeAiSuggestion(item, locale, i),
    ),
    brandId,
  ).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

export async function dismissAiSuggestion(id: string): Promise<void> {
  await aiPost(`/api/v1/ads/ai/suggestions/${encodeURIComponent(id)}/dismiss`);
}

export async function snoozeAiSuggestion(id: string): Promise<void> {
  await aiPost(`/api/v1/ads/ai/suggestions/${encodeURIComponent(id)}/snooze`);
}

export async function listAiWarnings(
  brandId: string | undefined,
  locale: AiLocale,
): Promise<AiWarning[]> {
  const res = await api<unknown>(`/api/v1/ads/ai/warnings${brandQuery(brandId)}`, {
    cache: 'no-store',
  });
  const order: Record<AiSeverity, number> = {
    critical: 0,
    severe: 1,
    high: 2,
    warning: 3,
    medium: 4,
    low: 5,
    info: 6,
  };
  return scopeAiRowsToBrand(
    listOf(res, ['warnings', 'items', 'results']).map((item, i) =>
      normalizeAiWarning(item, locale, i),
    ),
    brandId,
  ).sort((a, b) => order[a.severity] - order[b.severity]);
}

export async function acknowledgeAiWarning(id: string): Promise<void> {
  await aiPost(`/api/v1/ads/ai/warnings/${encodeURIComponent(id)}/acknowledge`);
}

/**
 * Apply one recommended action. Only ever called after an explicit
 * approve-to-apply confirmation in the UI — never automatically.
 */
export async function applyAiWarningAction(id: string, action: unknown): Promise<void> {
  const obj = rec(action);
  const body: Record<string, unknown> =
    typeof obj.action === 'string'
      ? { action: obj.action, ...(obj.params !== undefined ? { params: obj.params } : {}) }
      : { action };
  await aiPost(`/api/v1/ads/ai/warnings/${encodeURIComponent(id)}/apply`, body);
}

export async function getAiInsights(
  brandId: string | undefined,
  locale: AiLocale,
): Promise<AiInsights> {
  const res = await api<unknown>(`/api/v1/ads/ai/insights${brandQuery(brandId)}`, {
    cache: 'no-store',
  });
  return normalizeAiInsights(res, locale);
}

export async function listAiListeningAlerts(
  brandId: string | undefined,
  locale: AiLocale,
): Promise<AiListeningAlert[]> {
  const res = await api<unknown>(`/api/v1/ads/ai/listening-alerts${brandQuery(brandId)}`, {
    cache: 'no-store',
  });
  return scopeAiRowsToBrand(
    listOf(res, ['alerts', 'listeningAlerts', 'listening_alerts', 'items', 'results']).map(
      (item, i) => normalizeAiListeningAlert(item, locale, i),
    ),
    brandId,
  );
}

export type AiRecomputeResult = { message: string | null; counts: AiKeyValue[] };

export async function recomputeAi(locale: AiLocale, brandId?: string): Promise<AiRecomputeResult> {
  const res = await aiPost<unknown>(
    '/api/v1/ads/ai/recompute',
    brandId ? { brand_id: brandId, brandId } : {},
  );
  const obj = rec(unwrap(res));
  return {
    message: aiText(pick(obj, ['message', 'summary', 'status']), locale),
    counts: metricsOf(pick(obj, ['counts', 'results', 'summary_counts']), locale),
  };
}

export async function getCampaignAiAnalysis(
  campaignId: string,
  locale: AiLocale,
): Promise<AiCampaignAnalysis> {
  const res = await api<unknown>(
    `/api/v1/ads/campaigns/${encodeURIComponent(campaignId)}/ai-analysis`,
    { cache: 'no-store' },
  );
  return normalizeAiCampaignAnalysis(res, locale);
}

export async function listCampaignVariants(
  campaignId: string,
  locale: AiLocale,
): Promise<AiVariantsResult> {
  const res = await api<unknown>(
    `/api/v1/ads/campaigns/${encodeURIComponent(campaignId)}/variants`,
    { cache: 'no-store' },
  );
  return normalizeAiVariants(res, locale);
}

export async function generateCampaignVariants(
  campaignId: string,
  locale: AiLocale,
): Promise<AiVariantsResult> {
  const res = await aiPost<unknown>(
    `/api/v1/ads/campaigns/${encodeURIComponent(campaignId)}/variants/generate`,
    { language: locale === 'ar' ? 'ar' : 'en' },
  );
  const result = normalizeAiVariants(res, locale);
  // Some backends answer with a job/ack only; fall back to the list endpoint.
  if (result.variants.length === 0) return listCampaignVariants(campaignId, locale);
  return result;
}

/** True when the member may see ads AI UI (same rule as the ads nav item). */
export function canUseAdsAi(capabilities: readonly string[]): boolean {
  return capabilities.includes('ads.manage') || capabilities.includes('tenant.manage');
}
