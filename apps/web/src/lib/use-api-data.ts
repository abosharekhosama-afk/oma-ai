'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api, isAbortError, peekApi, subscribeApi } from './api';

const noopSubscribe = () => () => undefined;

/**
 * Read a GET endpoint through the shared `api()` cache and stay subscribed to it.
 *
 * - Shows the cached value immediately (also after a full reload for the stable groups that
 *   `api()` keeps in sessionStorage) and refreshes in the background.
 * - Every component using the same path shares one value and one request.
 * - Re-renders when a write elsewhere refreshes or invalidates the path.
 *
 * The server render and the hydration pass see `undefined`, so cached data never causes a
 * hydration mismatch; it appears right after hydration.
 */
export function useApiData<T>(path: string | null): {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const subscribe = useCallback(
    (cb: () => void) => (path ? subscribeApi(path, cb) : () => undefined),
    [path],
  );
  const data = useSyncExternalStore(
    path ? subscribe : noopSubscribe,
    () => (path ? peekApi<T>(path) : undefined),
    () => undefined,
  );
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(Boolean(path));

  const load = useCallback(
    async (fresh: boolean, signal?: AbortSignal) => {
      if (!path) return;
      setPending(true);
      try {
        await api<T>(path, { signal, ...(fresh ? { cache: 'no-store' as const } : {}) });
        setError(null);
      } catch (err) {
        if (isAbortError(err)) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setPending(false);
      }
    },
    [path],
  );

  useEffect(() => {
    if (!path) {
      setPending(false);
      return;
    }
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [path, load]);

  const reload = useCallback(() => load(true), [load]);
  return { data, error, loading: pending && data === undefined, reload };
}
