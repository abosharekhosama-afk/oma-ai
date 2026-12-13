import { api } from './api';

export type PerformanceGroupBy = 'product' | 'format' | 'platform' | 'pillar';
export type PerformanceDays = 7 | 30 | 90;

export type PerformanceGroupRow = {
  key: string;
  label: string;
  label_ar: string | null;
  label_en: string | null;
  posts_count: number;
  total_reach: number;
  total_impressions: number;
  total_engagements: number;
  total_views: number;
  avg_reach: number;
  /** Fraction (0.05 = 5%). */
  avg_engagement_rate: number | null;
  vs_brand_avg_pct: number | null;
  best_format: string | null;
  best_channel: string | null;
};

export type ProductFormatComboRow = {
  product_id: string;
  product_name: string;
  content_type: string;
  posts_count: number;
  avg_engagement_rate: number | null;
  total_reach: number;
  vs_brand_avg_pct: number | null;
};

export type ContentPerformance = {
  brand_id: string;
  group_by: PerformanceGroupBy;
  days: number;
  from: string;
  to: string;
  baseline: {
    total_posts: number;
    total_reach: number;
    total_impressions: number;
    total_engagements: number;
    total_views: number;
    avg_reach: number;
    avg_engagement_rate: number | null;
  };
  groups: PerformanceGroupRow[];
  top_combos: ProductFormatComboRow[];
  unattributed_posts: number;
  /** Is every published post in the window still getting engagement metrics? */
  metrics_coverage?: MetricsCoverage;
};

export type MetricsCoverage = {
  published_posts: number;
  tracked: number;
  pending: number;
  failing: number;
  needs_reconnect: number;
  unsupported: number;
  no_external_id: number;
  overdue: number;
  last_fetched_at: string | null;
};

export function fetchContentPerformance(
  brandId: string,
  params: { groupBy: PerformanceGroupBy; days: PerformanceDays },
  signal?: AbortSignal,
) {
  const qs = new URLSearchParams({ groupBy: params.groupBy, days: String(params.days) });
  return api<{ data: ContentPerformance }>(
    '/api/v1/brands/' + encodeURIComponent(brandId) + '/analytics/performance?' + qs.toString(),
    { signal },
  );
}

/** "+38%" / "−12%" / "0%"; null when unknown. */
export function formatLift(pct: number | null | undefined): string | null {
  if (pct == null || !Number.isFinite(pct)) return null;
  if (pct > 0) return '+' + pct + '%';
  if (pct < 0) return '−' + Math.abs(pct) + '%';
  return '0%';
}

export function liftTone(pct: number | null | undefined): 'up' | 'down' | 'flat' {
  if (pct == null || Math.abs(pct) < 5) return 'flat';
  return pct > 0 ? 'up' : 'down';
}

/** Engagement-rate fraction → "4.2%". */
export function formatEngagementRate(rate: number | null | undefined, locale: string): string {
  if (rate == null || !Number.isFinite(rate)) return '—';
  return new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en', {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(rate);
}

export const CONTENT_FORMAT_KEYS = ['REEL', 'CAROUSEL', 'POST', 'STORY', 'STATIC'] as const;

export function isContentFormatKey(
  v: string | null | undefined,
): v is (typeof CONTENT_FORMAT_KEYS)[number] {
  return Boolean(v) && (CONTENT_FORMAT_KEYS as readonly string[]).includes(v as string);
}
