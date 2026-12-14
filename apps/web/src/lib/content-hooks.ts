import { CTA_LABELS, HOOK_LABELS, type CtaType, type HookType } from '@oma/domain/browser';
import { api } from './api';

export type HookStatApiRow = {
  key: string;
  posts: number;
  avg_score: number;
  vs_typical_pct: number;
  underperforming_posts: number;
  ab_wins: number;
  ab_tests: number;
};

export type HookStatScope = {
  platform?: string;
  posts: number;
  hooks: HookStatApiRow[];
  ctas: HookStatApiRow[];
  best_hook: HookStatApiRow | null;
  best_cta: HookStatApiRow | null;
};

export type HookStatsResponse = {
  window_days: number;
  tagged_posts: number;
  scored_posts: number;
  winner_rule: { min_posts: number; min_score: number };
  overall: HookStatScope;
  platforms: HookStatScope[];
};

export function fetchHookStats(brandId: string, days: number, signal?: AbortSignal) {
  return api<{ data: HookStatsResponse }>(
    '/api/v1/brands/' + encodeURIComponent(brandId) + '/analytics/hooks?days=' + days,
    { signal },
  );
}

export type AbVariantView = {
  label: 'A' | 'B';
  content_id: string;
  title: string;
  channel: string;
  hook_type: string | null;
  cta_type: string | null;
  status: string;
  scheduled_at: string | null;
  planned_at: string | null;
  published_at: string | null;
  score: number | null;
};

export type AbTestView = {
  id: string;
  status: 'RUNNING' | 'DECIDED' | 'TIE' | 'NO_DATA' | string;
  mode: 'WEEK_APART' | 'OTHER_CHANNEL' | string;
  created_at: string;
  decided_at: string | null;
  winner_content_id: string | null;
  winner_label: 'A' | 'B' | null;
  winner_hook: string | null;
  margin: number | null;
  variants: AbVariantView[];
};

export function fetchBrandAbTests(brandId: string, signal?: AbortSignal) {
  return api<{ data: AbTestView[] }>(
    '/api/v1/brands/' + encodeURIComponent(brandId) + '/ab-tests',
    { signal },
  );
}

export function fetchPostAbTest(contentId: string, signal?: AbortSignal) {
  return api<{ data: AbTestView | null }>(
    '/api/v1/content/' + encodeURIComponent(contentId) + '/ab-test',
    { signal },
  );
}

export type CreateAbTestResult = {
  group_id: string;
  mode: 'WEEK_APART' | 'OTHER_CHANNEL';
  status: string;
  a: { content_id: string; hook_type: string; channel: string };
  b: { content_id: string; hook_type: string; channel: string; planned_at: string | null };
  brand_budget: {
    used: number;
    limit: number;
    pct: number;
    status: 'ok' | 'warn' | 'exceeded';
    resets_at: string;
  } | null;
};

export function createAbTest(
  contentId: string,
  input: { otherChannel?: string; language?: string },
) {
  return api<{ data: CreateAbTestResult }>(
    '/api/v1/content/' + encodeURIComponent(contentId) + '/ab-test',
    {
      method: 'POST',
      body: JSON.stringify({
        ...(input.otherChannel ? { other_channel: input.otherChannel } : {}),
        ...(input.language ? { language: input.language } : {}),
      }),
    },
  );
}

const isAr = (locale: string) => locale.toLowerCase().startsWith('ar');

export function hookLabel(key: string | null | undefined, locale: string): string {
  const l = HOOK_LABELS[key as HookType];
  return l ? (isAr(locale) ? l.ar : l.en) : (key ?? '—');
}

export function ctaLabel(key: string | null | undefined, locale: string): string {
  const l = CTA_LABELS[key as CtaType];
  return l ? (isAr(locale) ? l.ar : l.en) : (key ?? '—');
}

/** "Brand-average 100" scale: 112 → +12%, 90 → −10%. */
export function scoreLift(score: number | null | undefined): number | null {
  return score == null || !Number.isFinite(score) ? null : Math.round(score - 100);
}

export type AiBrandBudget = {
  brand_id: string;
  brand_name?: string;
  enabled: boolean;
  weekly_calls: number;
  is_default: boolean;
  used: number;
  background_used: number;
  background_limit: number;
  tokens: number;
  remaining: number;
  pct: number;
  status: 'ok' | 'warn' | 'exceeded';
  warn_at_pct: number;
  week_start: string;
  resets_at: string;
};

export const aiBrandBudgetApi = {
  list: () => api<{ data: AiBrandBudget[] }>('/api/v1/ai/brand-budget'),
  set: (brandId: string, weeklyCalls: number | null) =>
    api<{ data: AiBrandBudget }>('/api/v1/ai/brand-budget/' + encodeURIComponent(brandId), {
      method: 'PUT',
      body: JSON.stringify({ weekly_calls: weeklyCalls }),
    }),
};
