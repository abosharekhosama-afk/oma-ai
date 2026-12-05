'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * One cancellable request slot per component.
 *
 * Call `next()` right before a fetch: it aborts whatever request this slot started before
 * (an old filter, page or brand) and returns a fresh `AbortSignal` for the new one. The
 * pending request is also aborted when the component unmounts (route change). Pass the
 * signal to `api(path, { signal })` and ignore `isAbortError(err)` in the catch.
 */
export function useRequestSignal(): () => AbortSignal {
  const ref = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      ref.current?.abort();
      ref.current = null;
    },
    [],
  );
  return useCallback(() => {
    ref.current?.abort();
    const controller = new AbortController();
    ref.current = controller;
    return controller.signal;
  }, []);
}

/**
 * Run `tick` every `ms` while the tab is visible. Hidden tabs make no requests; when the tab
 * becomes visible again `tick` runs once right away if a tick was skipped.
 */
export function setVisibleInterval(tick: () => void, ms: number): () => void {
  if (typeof document === 'undefined') return () => undefined;
  let missed = false;
  const id = window.setInterval(() => {
    if (document.visibilityState === 'hidden') {
      missed = true;
      return;
    }
    tick();
  }, ms);
  const onVisible = () => {
    if (document.visibilityState !== 'visible' || !missed) return;
    missed = false;
    tick();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.clearInterval(id);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
