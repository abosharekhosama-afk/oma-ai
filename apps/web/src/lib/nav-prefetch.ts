'use client';

import { api } from './api';

/**
 * GETs each main nav page makes first. Warming them on hover/focus means the page paints from
 * the shared `api()` cache on click. Only fixed, cheap paths are listed (no per-filter lists).
 */
const ROUTE_DATA: Array<[prefix: string, paths: string[]]> = [
  [
    '/app/content',
    ['/api/v1/brands?limit=100', '/api/v1/billing/subscription', '/api/v1/workspace/settings'],
  ],
  ['/app/approvals', ['/api/v1/brands?limit=100']],
  [
    '/app/inbox',
    ['/api/v1/brands?limit=100', '/api/v1/tenants/current/members', '/api/v1/inbox/stats'],
  ],
  ['/app/campaigns', ['/api/v1/brands?limit=100', '/api/v1/tenants/current/members']],
  ['/app/analytics/competitors', []],
  ['/app/analytics/optimal-times', ['/api/v1/analytics/optimal-times']],
  ['/app/analytics', ['/api/v1/analytics?period=30', '/api/v1/analytics/content?period=30']],
  ['/app/listening', ['/api/v1/brands?limit=100', '/api/v1/listening/rules']],
  ['/app/brands', ['/api/v1/brands']],
  ['/app/requests', ['/api/v1/brands?limit=100', '/api/v1/tenants/current/members']],
  ['/app/tasks', ['/api/v1/brands?limit=100', '/api/v1/tenants/current/members']],
  ['/app/deliverables', ['/api/v1/brands?limit=100']],
  ['/app/reviews', ['/api/v1/brands?limit=100']],
  ['/app/schedule', ['/api/v1/brands?limit=100']],
  ['/app/team', ['/api/v1/tenants/current/members']],
];

const REPEAT_MS = 30_000;
const recent = new Map<string, number>();

type Prefetcher = { prefetch: (href: string, options?: never) => void };

function dataFor(href: string): string[] {
  const path = href.split('?')[0];
  for (const [prefix, paths] of ROUTE_DATA) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return paths;
  }
  return [];
}

function saveData(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return Boolean(conn?.saveData);
}

/**
 * Prefetch a route's code (full RSC prefetch) and its first data, at most once per href every
 * 30s. Every data request goes through `api()`, so it is deduped with in-flight and cached
 * GETs; nothing is fetched twice.
 */
export function prefetchNav(router: Prefetcher, href: string): void {
  if (typeof window === 'undefined' || !href.startsWith('/app')) return;
  if (window.location.pathname === href.split('?')[0]) return;
  const now = Date.now();
  if (now - (recent.get(href) ?? 0) < REPEAT_MS) return;
  recent.set(href, now);
  try {
    router.prefetch(href, { kind: 'full' } as never);
  } catch {
    /* prefetch is best effort */
  }
  if (saveData()) return;
  for (const path of dataFor(href)) void api(path).catch(() => undefined);
}

/** Hover intent: prefetch only if the pointer rests on the link for a moment. */
export function hoverPrefetchHandlers(router: Prefetcher, href: string) {
  let timer: number | undefined;
  return {
    onMouseEnter: () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => prefetchNav(router, href), 120);
    },
    onMouseLeave: () => window.clearTimeout(timer),
    onFocus: () => prefetchNav(router, href),
    onTouchStart: () => prefetchNav(router, href),
  };
}
