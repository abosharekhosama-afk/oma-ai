'use client';
import { TableShimmer } from '../../../../components/ui/shimmer';

import { Button } from '@oma/ui/controls';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ACTIVITY_PAGE_SIZE,
  invalidateActivityCache,
  listActivity,
  type ActivityCategory,
  type ActivityItem,
} from '../../../../lib/activity-api';
import { useToast } from '../../../../components/ui/toast';
import { ActivityFeedItem } from '../../../../components/activity/activity-feed-item';
import { useLocale, useT } from '../../../../lib/use-locale';

type Filter = 'all' | 'members' | 'approvals' | 'content' | 'settings';

/** Nearest scrollable ancestor (the shell scrolls an inner container, not the window). */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

const categoryOf = (f: Filter): ActivityCategory | null => (f === 'all' ? null : f);

export default function ActivityPage() {
  const toast = useToast();
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const locale = useLocale();
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // Bumped on every filter change / refresh. A response that belongs to an older generation is
  // dropped, so a slow request can never overwrite (or append to) a newer list.
  const generationRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const cursorRef = useRef<string | null>(null);
  const filterRef = useRef<Filter>('all');
  filterRef.current = filter;
  cursorRef.current = cursor;

  /** First page for the current filter; replaces the list. */
  const loadFirst = useCallback(async (opts?: { fresh?: boolean }) => {
    const generation = ++generationRef.current;
    if (opts?.fresh) invalidateActivityCache();
    loadingMoreRef.current = false;
    if (!opts?.fresh) {
      // Filter change: drop the previous category's rows right away instead of showing them stale.
      setItems([]);
      setCursor(null);
    }
    setLoading(true);
    setLoadingMore(false);
    setMoreFailed(false);
    setError(null);
    try {
      const res = await listActivity({
        limit: ACTIVITY_PAGE_SIZE,
        category: categoryOf(filterRef.current),
      });
      if (generation !== generationRef.current) return;
      setItems(res.items);
      setCursor(res.next_cursor);
    } catch (err) {
      if (generation !== generationRef.current) return;
      setItems([]);
      setCursor(null);
      setError(err instanceof Error ? err.message : 'Failed to load activity');
      toast.push(tRef.current('activity.loadFailed'), 'danger');
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, []);

  /** Next page, appended with de-duplication. Never runs two requests at once. */
  const loadMore = useCallback(async () => {
    const next = cursorRef.current;
    if (!next || loadingMoreRef.current) return;
    const generation = generationRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const res = await listActivity({
        limit: ACTIVITY_PAGE_SIZE,
        cursor: next,
        category: categoryOf(filterRef.current),
      });
      if (generation !== generationRef.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        const fresh = res.items.filter((i) => !seen.has(i.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
      setCursor(res.next_cursor);
    } catch {
      if (generation !== generationRef.current) return;
      // Stop auto-loading (otherwise the observer would hammer a failing endpoint); the button retries.
      setMoreFailed(true);
    } finally {
      if (generation === generationRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, []);

  // Filter change (and first mount): reset pagination and fetch page one for that category.
  useEffect(() => {
    void loadFirst();
  }, [filter, loadFirst]);

  useEffect(() => {
    const onRefresh = () => void loadFirst({ fresh: true });
    window.addEventListener('oma:activity-refresh', onRefresh);
    return () => {
      window.removeEventListener('oma:activity-refresh', onRefresh);
      generationRef.current++;
    };
  }, [loadFirst]);

  // Infinite scroll: one observer on a sentinel under the list, rooted at the real scroll container.
  const hasMore = cursor !== null;
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loading || moreFailed || typeof IntersectionObserver === 'undefined')
      return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { root: scrollParent(node), rootMargin: '0px 0px 600px 0px' },
    );
    io.observe(node);
    return () => io.disconnect();
    // `items.length` re-arms the observer after each page so a still-visible sentinel loads again.
  }, [hasMore, loading, moreFailed, loadMore, items.length]);

  const filters = [
    ['all', t('activity.filter.all')],
    ['members', t('activity.filter.members')],
    ['approvals', t('activity.filter.approvals')],
    ['content', t('activity.filter.content')],
    ['settings', t('activity.filter.settings')],
  ] as const;

  return (
    <div
      className="oma-plx-listening oma-plx-activity oma-activity-page"
      data-testid="activity-page-planable"
    >
      <div className="oma-plx-listening__intro oma-plx-deliv__intro">
        <div>
          <h1 className="oma-plx-listening__title">{t('activity.title')}</h1>
          <p className="oma-plx-deliv__subtitle">{t('activity.subtitle')}</p>
        </div>
        {!loading && !error ? (
          <p className="oma-plx-listening__next-check" data-testid="activity-result-count">
            {items.length}
            {hasMore ? '+' : ''}
          </p>
        ) : null}
      </div>

      {error ? (
        <div className="oma-inbox-error" role="alert">
          <p style={{ margin: 0 }}>{error}</p>
          <div style={{ marginTop: 12 }}>
            <Button type="default" onClick={() => void loadFirst({ fresh: true })}>
              {t('activity.retry')}
            </Button>
          </div>
        </div>
      ) : (
        <section className="oma-plx-listening-panel oma-plx-activity-panel">
          <header className="oma-plx-deliv-panel__head">
            <div
              className="oma-plx-deliv-groups oma-plx-activity-tabs"
              role="tablist"
              aria-label={t('activity.title')}
              data-testid="activity-filter-tabs"
            >
              {filters.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filter === id}
                  className={`oma-plx-deliv-groups__btn${filter === id ? ' is-active' : ''}`}
                  data-active={filter === id ? 'true' : 'false'}
                  data-testid={`activity-tab-${id}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>
          <div className="oma-plx-deliv-panel__body oma-plx-activity-panel__body">
            {loading && items.length === 0 ? <TableShimmer rows={6} avatar /> : null}
            {!loading && items.length === 0 ? (
              <div className="oma-ws-empty-block oma-plx-activity-empty">
                <h3>{t('activity.empty')}</h3>
                <p>{t('activity.emptyBody')}</p>
              </div>
            ) : null}
            {items.length > 0 ? (
              <ul
                className="oma-plx-listening-feed oma-plx-activity-feed"
                data-testid="activity-feed"
              >
                {items.map((item) => (
                  <ActivityFeedItem key={item.id} item={item} locale={locale} t={t} />
                ))}
              </ul>
            ) : null}
            {hasMore && !loading ? (
              <div className="oma-plx-activity-load-more" ref={sentinelRef}>
                {loadingMore ? (
                  <span role="status" className="oma-plx-activity-load-more__hint">
                    {t('activity.loading')}
                  </span>
                ) : moreFailed ? (
                  <Button type="default" onClick={() => void loadMore()}>
                    {t('activity.retry')}
                  </Button>
                ) : (
                  <Button type="default" onClick={() => void loadMore()}>
                    {t('activity.loadMore')}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </section>
      )}
    </div>
  );
}
