import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, invalidateApiCache, isAbortError } from '../../apps/web/src/lib/api';
import { getApiError } from '../../apps/web/src/lib/brand-api';

type Pending = { url: string; signal?: AbortSignal; resolve: (body: unknown) => void };

let pending: Pending[] = [];

function deferredFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const signal = init?.signal ?? undefined;
    signal?.addEventListener('abort', () =>
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
    pending.push({
      url: String(url),
      signal,
      resolve: (body) =>
        resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    });
  });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('api() request dedupe and cancellation', () => {
  beforeEach(() => {
    pending = [];
    invalidateApiCache();
    vi.stubGlobal('fetch', vi.fn(deferredFetch));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shares one network request between identical concurrent GETs', async () => {
    const a = api<{ n: number }>('/api/v1/x');
    const b = api<{ n: number }>('/api/v1/x');
    await flush();
    expect(pending).toHaveLength(1);
    pending[0]!.resolve({ n: 1 });
    expect(await a).toEqual({ n: 1 });
    expect(await b).toEqual({ n: 1 });
    // Served from the short cache afterwards.
    expect(await api('/api/v1/x')).toEqual({ n: 1 });
    expect(pending).toHaveLength(1);
  });

  it('cache: no-store skips the cache (polling)', async () => {
    const first = api('/api/v1/poll');
    await flush();
    pending[0]!.resolve({ v: 1 });
    await first;
    const second = api('/api/v1/poll', { cache: 'no-store' });
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]!.resolve({ v: 2 });
    expect(await second).toEqual({ v: 2 });
  });

  it('aborting one subscriber keeps the shared request alive for the others', async () => {
    const c1 = new AbortController();
    const a = api('/api/v1/shared', { signal: c1.signal });
    const b = api('/api/v1/shared', { signal: new AbortController().signal });
    await flush();
    c1.abort();
    await expect(a).rejects.toSatisfy(isAbortError);
    expect(pending[0]!.signal?.aborted).toBe(false);
    pending[0]!.resolve({ ok: true });
    expect(await b).toEqual({ ok: true });
  });

  it('cancels the network request once every subscriber aborted, without an error message', async () => {
    const offline = vi.fn();
    vi.stubGlobal('window', { dispatchEvent: offline });
    const c = new AbortController();
    const a = api('/api/v1/gone', { signal: c.signal });
    await flush();
    c.abort();
    const err = await a.catch((e: unknown) => e);
    expect(isAbortError(err)).toBe(true);
    expect(getApiError(err).message).toBe('');
    await flush();
    expect(pending[0]!.signal?.aborted).toBe(true);
    expect(offline).not.toHaveBeenCalled();
    // A later identical GET starts a fresh request instead of reusing the cancelled one.
    void api('/api/v1/gone');
    await flush();
    expect(pending).toHaveLength(2);
  });

  it('an already-aborted signal never hits the network', async () => {
    const c = new AbortController();
    c.abort();
    await expect(api('/api/v1/never', { signal: c.signal })).rejects.toSatisfy(isAbortError);
    expect(pending).toHaveLength(0);
  });

  it('does not re-cache a GET that was in flight when the cache was invalidated', async () => {
    const a = api('/api/v1/list');
    await flush();
    invalidateApiCache('/api/v1/list');
    pending[0]!.resolve({ stale: true });
    await a;
    void api('/api/v1/list');
    await flush();
    expect(pending).toHaveLength(2);
  });
});
