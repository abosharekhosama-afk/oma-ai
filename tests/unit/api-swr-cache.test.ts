import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ApiModule = typeof import('../../apps/web/src/lib/api');

let calls: string[] = [];
let version = 0;
let status = 200;

function fakeFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const u = String(url);
  const method = (init?.method ?? 'GET').toUpperCase();
  calls.push(`${method} ${u}`);
  if (u.endsWith('/auth/csrf')) {
    return Promise.resolve(Response.json({ csrf_token: 't' }));
  }
  return Promise.resolve(
    new Response(JSON.stringify({ url: u, v: version }), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

const gets = (path: string) => calls.filter((c) => c === `GET ${path}`).length;
const flush = () => new Promise((r) => setTimeout(r, 0));

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

async function loadApi(withWindow = false): Promise<ApiModule> {
  vi.resetModules();
  if (withWindow) {
    vi.stubGlobal('window', {
      sessionStorage: storage,
      dispatchEvent: () => true,
    });
  }
  return import('../../apps/web/src/lib/api');
}

let storage = memoryStorage();

describe('api() shared stale-while-revalidate cache', () => {
  beforeEach(() => {
    calls = [];
    version = 1;
    status = 200;
    storage = memoryStorage();
    vi.useRealTimers();
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('serves stable data (brands) stale after the short TTL and refreshes it once in the background', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { api } = await loadApi();
    expect(await api('/api/v1/brands?limit=100')).toMatchObject({ v: 1 });
    version = 2;
    vi.setSystemTime(Date.now() + 60_000); // past the 12s TTL, inside the 30 min stale window
    expect(await api('/api/v1/brands?limit=100')).toMatchObject({ v: 1 }); // instant, stale
    await flush();
    expect(gets('/api/v1/brands?limit=100')).toBe(2); // one background refresh
    expect(await api('/api/v1/brands?limit=100')).toMatchObject({ v: 2 });
    expect(gets('/api/v1/brands?limit=100')).toBe(2);
  });

  it('does not serve short-lived (non-stable) data stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { api } = await loadApi();
    await api('/api/v1/content');
    version = 2;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await api('/api/v1/content')).toMatchObject({ v: 2 });
  });

  it('a brand write drops the brands group but keeps session data', async () => {
    const { api, peekApi } = await loadApi();
    await api('/api/v1/home/brands');
    await api('/api/v1/auth/me');
    await api('/api/v1/content');
    version = 2;
    await api('/api/v1/brands/b1', { method: 'PATCH', body: '{}' });
    expect(peekApi('/api/v1/home/brands')).toBeUndefined();
    expect(peekApi('/api/v1/content')).toBeUndefined();
    // A brand write cannot change the session: it stays cached and is not refetched.
    expect(await api('/api/v1/auth/me')).toMatchObject({ v: 1 });
    await flush();
    expect(gets('/api/v1/auth/me')).toBe(1);
    expect(await api('/api/v1/home/brands')).toMatchObject({ v: 2 });
  });

  it('an unrelated write (inbox sync) never refetches the watched sidebar brands', async () => {
    const { api, subscribeApi } = await loadApi();
    await api('/api/v1/home/brands');
    const off = subscribeApi('/api/v1/home/brands', () => undefined);
    await api('/api/v1/inbox/sync', { method: 'POST', body: '{}' });
    await flush();
    expect(gets('/api/v1/home/brands')).toBe(1);
    off();
  });

  it('switching workspace or logging out clears every cached key', async () => {
    const { api, peekApi } = await loadApi();
    await api('/api/v1/auth/me');
    await api('/api/v1/home/brands');
    await api('/api/v1/billing/subscription');
    await api('/api/v1/tenants/active', { method: 'POST', body: '{}' });
    expect(peekApi('/api/v1/auth/me')).toBeUndefined();
    expect(peekApi('/api/v1/home/brands')).toBeUndefined();
    expect(peekApi('/api/v1/billing/subscription')).toBeUndefined();

    await api('/api/v1/auth/me');
    await api('/api/v1/auth/logout', { method: 'POST', body: '{}' });
    expect(peekApi('/api/v1/auth/me')).toBeUndefined();
  });

  it('notifies subscribers when a watched key is refreshed', async () => {
    const { api, subscribeApi, peekApi } = await loadApi();
    await api('/api/v1/home/brands');
    const seen: unknown[] = [];
    const off = subscribeApi('/api/v1/home/brands', () =>
      seen.push(peekApi('/api/v1/home/brands')),
    );
    version = 2;
    await api('/api/v1/brands', { method: 'POST', body: '{}' });
    await flush();
    await flush();
    expect(seen.at(-1)).toMatchObject({ v: 2 });
    off();
  });

  it('persists stable keys to sessionStorage and restores them as stale on the next page load', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let mod = await loadApi(true);
    await mod.api('/api/v1/auth/me');
    await mod.api('/api/v1/content');
    vi.advanceTimersByTime(300);
    const saved = JSON.parse(storage.data.get('oma:swr:v1') ?? '[]') as Array<[string]>;
    expect(saved.map((r) => r[0])).toEqual(['/api/v1/auth/me']);

    // New page load: the persisted session answers instantly and revalidates.
    mod = await loadApi(true);
    version = 2;
    const before = gets('/api/v1/auth/me');
    expect(await mod.api('/api/v1/auth/me')).toMatchObject({ v: 1 });
    vi.useRealTimers();
    await flush();
    expect(gets('/api/v1/auth/me')).toBe(before + 1);
  });

  it('a 401 clears memory and sessionStorage so another session never sees cached data', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { api, peekApi } = await loadApi(true);
    await api('/api/v1/auth/me');
    vi.advanceTimersByTime(300);
    expect(storage.data.has('oma:swr:v1')).toBe(true);
    status = 401;
    await expect(api('/api/v1/content')).rejects.toMatchObject({ status: 401 });
    expect(peekApi('/api/v1/auth/me')).toBeUndefined();
    expect(storage.data.has('oma:swr:v1')).toBe(false);
  });
});
