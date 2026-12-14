/**
 * Global search contract (OMA-025): entity types, the read capability each
 * group requires, and the web href a result navigates to. Pure helpers shared
 * by the API service (and unit-tested without a database).
 */

export const GLOBAL_SEARCH_TYPES = [
  'brand',
  'post',
  'campaign',
  'request',
  'task',
  'media',
] as const;
export type GlobalSearchType = (typeof GLOBAL_SEARCH_TYPES)[number];

/** Read capability a user must hold for a group to be searched at all. */
export const GLOBAL_SEARCH_CAPABILITIES: Record<GlobalSearchType, string> = {
  brand: 'brand.read',
  post: 'content.read',
  campaign: 'campaign.read',
  request: 'request.read',
  task: 'task.read',
  // Media reads are gated on brand.read in the capability guard route map.
  media: 'brand.read',
};

export const GLOBAL_SEARCH_DEFAULT_LIMIT = 5;
export const GLOBAL_SEARCH_MAX_LIMIT = 10;
export const GLOBAL_SEARCH_MAX_QUERY_LENGTH = 120;

/** Trim, collapse whitespace and cap the query; empty means "do not search". */
export function normalizeGlobalSearchQuery(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, GLOBAL_SEARCH_MAX_QUERY_LENGTH);
}

export function clampGlobalSearchLimit(raw: string | number | null | undefined): number {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return GLOBAL_SEARCH_DEFAULT_LIMIT;
  return Math.min(GLOBAL_SEARCH_MAX_LIMIT, Math.floor(parsed));
}

export type GlobalSearchResult = {
  type: GlobalSearchType;
  id: string;
  title: string;
  brand_id: string | null;
  brand_name: string | null;
  href: string;
  /** Short secondary line (status / channel / kind), when known. */
  subtitle: string | null;
};

/** Web path a result opens. Brand-scoped surfaces carry ?brand= so the right brand loads. */
export function globalSearchHref(
  type: GlobalSearchType,
  id: string,
  brandId?: string | null,
): string {
  const enc = encodeURIComponent(id);
  const brand = brandId ? `brand=${encodeURIComponent(brandId)}` : '';
  switch (type) {
    case 'brand':
      return `/app/brands/${enc}`;
    case 'post':
      return `/app/content?item=${enc}${brand ? `&${brand}` : ''}`;
    case 'campaign':
      return `/app/campaigns/${enc}`;
    case 'request':
      return `/app/requests/${enc}`;
    case 'task':
      return `/app/tasks?task=${enc}${brand ? `&${brand}` : ''}`;
    case 'media':
      // Files live under the brand's Work Drive settings; brand-less assets
      // fall back to the brands list.
      return brandId ? `/app/brands/${encodeURIComponent(brandId)}/settings` : '/app/brands';
  }
}

/** Pick the display title for the viewer's locale, falling back to the other language. */
export function pickSearchTitle(
  locale: 'en' | 'ar' | string | null | undefined,
  en: string | null | undefined,
  ar: string | null | undefined,
): string {
  const first = locale === 'ar' ? ar : en;
  const second = locale === 'ar' ? en : ar;
  return (first?.trim() || second?.trim() || '').trim();
}
