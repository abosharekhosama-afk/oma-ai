import { api } from './api';

export type GlobalSearchType = 'brand' | 'post' | 'campaign' | 'request' | 'task' | 'media';

export type GlobalSearchResult = {
  type: GlobalSearchType;
  id: string;
  title: string;
  brand_id: string | null;
  brand_name: string | null;
  href: string;
  subtitle: string | null;
};

export type GlobalSearchResponse = {
  query: string;
  groups: Record<GlobalSearchType, GlobalSearchResult[]>;
  total: number;
};

export const GLOBAL_SEARCH_TYPE_ORDER: GlobalSearchType[] = [
  'brand',
  'post',
  'campaign',
  'request',
  'task',
  'media',
];

/** Tenant-scoped global search (OMA-025). Not cached: results must reflect the latest edits. */
export function globalSearch(
  query: string,
  locale: string,
  signal?: AbortSignal,
): Promise<GlobalSearchResponse> {
  const qs = new URLSearchParams({ q: query, locale: locale === 'ar' ? 'ar' : 'en' });
  return api<{ data: GlobalSearchResponse }>(`/api/v1/search?${qs.toString()}`, {
    cache: 'no-store',
    signal,
  }).then((res) => res.data);
}
