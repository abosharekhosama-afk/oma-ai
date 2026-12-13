import { api } from './api';

export type WeeklyPickReason = {
  code: string;
  weight: number;
  label: { en: string; ar: string };
  detail?: string;
};

export type WeeklyPickProduct = {
  discovered_product_id: string | null;
  name: string;
  category: string | null;
  price_amount: string | null;
  price_currency: string | null;
  compare_at_price: string | null;
  discount_pct: number | null;
  availability: string | null;
  stock: 'in_stock' | 'out_of_stock' | 'unknown';
  source_url: string | null;
  media_count: number;
  thumbnail_url: string | null;
};

export type WeeklyPick = {
  id: string;
  brand_product_id: string;
  week_start: string;
  score: number;
  rank: number;
  pinned: boolean;
  status: 'ACTIVE' | 'SWAPPED_OUT' | 'USED';
  reasons: WeeklyPickReason[];
  /** Best-performing format for this product (phase 3), e.g. REEL. */
  recommended_format?: string | null;
  last_featured_at: string | null;
  product: WeeklyPickProduct;
};

export type WeeklyPickAlternative = {
  brand_product_id: string;
  score: number;
  reasons: WeeklyPickReason[];
  recommended_format?: string | null;
  product: WeeklyPickProduct;
};

export type WeeklyPicksData = {
  week_start: string;
  generated: boolean;
  candidates_count: number;
  search_signal: boolean;
  /** Competitor / listening trend topics were available for scoring (phase 2). */
  market_trend_signal?: boolean;
  /** Rising listening topics / audience questions were available for scoring. */
  audience_signal?: boolean;
  /** Rising Google Trends categories were available for scoring. */
  category_trend_signal?: boolean;
  market_trend_topics?: string[];
  /** Products the store marks as bestseller / trending / featured. */
  store_trend_products?: number;
  /** Recent post performance fed the scoring (phase 3). */
  performance_signal?: boolean;
  performance_posts_measured?: number;
  brand_best_format?: string | null;
  picks: WeeklyPick[];
  dismissed: WeeklyPick[];
  alternatives: WeeklyPickAlternative[];
};

export type WeeklyPickAction = 'pin' | 'unpin' | 'swap' | 'dismiss' | 'restore';

const base = (brandId: string) => `/api/v1/brands/${encodeURIComponent(brandId)}/weekly-picks`;

export function fetchWeeklyPicks(brandId: string, signal?: AbortSignal) {
  return api<{ data: WeeklyPicksData }>(base(brandId), { signal, cache: 'no-store' });
}

export function generateWeeklyPicks(brandId: string, count?: number) {
  return api<{ data: WeeklyPicksData }>(`${base(brandId)}/generate`, {
    method: 'POST',
    body: JSON.stringify(count ? { count } : {}),
  });
}

export function updateWeeklyPick(
  brandId: string,
  pickId: string,
  action: WeeklyPickAction,
  brandProductId?: string,
) {
  return api<{ data: WeeklyPicksData }>(`${base(brandId)}/${encodeURIComponent(pickId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      action,
      ...(brandProductId ? { brand_product_id: brandProductId } : {}),
    }),
  });
}

/** Positive reasons first (pinned on top), penalties last; at most max. */
export function visibleReasons(reasons: WeeklyPickReason[], max = 4): WeeklyPickReason[] {
  const pinned = reasons.filter((r) => r.code === 'pinned');
  const positive = reasons
    .filter((r) => r.code !== 'pinned' && r.weight > 0)
    .sort((a, b) => b.weight - a.weight);
  const negative = reasons.filter((r) => r.weight < 0).sort((a, b) => a.weight - b.weight);
  return [...pinned, ...positive, ...negative].slice(0, max);
}
