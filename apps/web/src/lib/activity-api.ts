import { api, invalidateApiCache } from './api';

export type ActivityItem = {
  id: string;
  at: string;
  action: string;
  category: 'members' | 'approvals' | 'content' | 'settings' | 'other';
  title: string;
  summary: string;
  actor_name: string;
  actor_email?: string | null;
  actor_avatar_url?: string | null;
  target?: {
    type: 'content' | 'campaign' | 'request' | 'task' | 'deliverable' | 'brand';
    name: { en: string; ar: string };
    href: string;
    thumbnail_url?: string | null;
    snippet?: { en: string; ar: string } | null;
    snippet_kind?: 'caption' | 'comment' | null;
  } | null;
};

export type ActivityCategory = ActivityItem['category'];

/**
 * Coerce one wire row into a render-safe item. Legacy audit rows (null action /
 * date / actor, target without a name) previously crashed the feed item render
 * and took the whole page to the 500 error boundary; they now degrade to
 * neutral labels instead.
 */
export function normalizeActivityItem(raw: Partial<ActivityItem> | null | undefined): ActivityItem {
  const item = (raw ?? {}) as Partial<ActivityItem>;
  const at = typeof item.at === 'string' && !Number.isNaN(Date.parse(item.at)) ? item.at : '';
  const target =
    item.target && typeof item.target.href === 'string' && item.target.href
      ? {
          ...item.target,
          name: {
            en: item.target.name?.en || item.target.name?.ar || '',
            ar: item.target.name?.ar || item.target.name?.en || '',
          },
        }
      : null;
  return {
    id: String(item.id ?? ''),
    at,
    action: typeof item.action === 'string' ? item.action : '',
    category: item.category ?? 'other',
    title: typeof item.title === 'string' ? item.title : '',
    summary: typeof item.summary === 'string' ? item.summary : '',
    actor_name: item.actor_name?.trim() ? item.actor_name : 'Someone',
    actor_email: item.actor_email ?? null,
    actor_avatar_url: item.actor_avatar_url ?? null,
    target,
  };
}
export type ActivityPage = { items: ActivityItem[]; next_cursor: string | null };

/** Page size for the feed: small enough to render instantly, large enough to fill a tall screen. */
export const ACTIVITY_PAGE_SIZE = 30;

/** Drop the cached first pages (used by the refresh button so it never returns stale data). */
export function invalidateActivityCache() {
  invalidateApiCache('/api/v1/activity');
  invalidateApiCache('/api/v1/audit-events');
}

/**
 * One page of the feed. The category filter and the cursor are applied by the server (keyset
 * pagination), so the client never downloads rows it does not show. GET caching and in-flight
 * de-duplication come from `api()`.
 */
export async function listActivity(params?: {
  limit?: number;
  cursor?: string | null;
  category?: ActivityCategory | null;
}): Promise<ActivityPage> {
  const qs = new URLSearchParams();
  qs.set('limit', String(params?.limit ?? ACTIVITY_PAGE_SIZE));
  if (params?.cursor) qs.set('cursor', params.cursor);
  if (params?.category) qs.set('category', params.category);
  const q = `?${qs}`;

  try {
    const res = await api<ActivityPage>(`/api/v1/activity${q}`);
    return {
      items: (res.items || []).map(normalizeActivityItem),
      next_cursor: res.next_cursor ?? null,
    };
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    if (status === 429) throw err;
    // Fallback: raw audit feed with a minimal client mapping (still hides raw IDs).
    const res = await api<{
      items: Array<{
        id: string;
        occurredAt: string;
        action: string;
        actorUserId?: string | null;
        actorType?: string;
        targetType?: string | null;
        afterRef?: string | null;
      }>;
      next_cursor: string | null;
    }>(`/api/v1/audit-events/feed${q}`);
    return {
      items: (res.items || []).map((e) =>
        normalizeActivityItem({
          id: e.id,
          at: e.occurredAt,
          action: e.action,
          category: 'other' as const,
          title: (e.action ?? '').replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          summary: e.targetType ? `${e.action} · ${e.targetType}` : (e.action ?? ''),
          actor_name: e.actorType === 'SYSTEM' ? 'System' : 'A teammate',
          actor_email: null,
        }),
      ),
      next_cursor: res.next_cursor ?? null,
    };
  }
}
