import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateApiCache } from '../../apps/web/src/lib/api';
import {
  loadContentWorkspace,
  resetContentWorkspaceLoadCoalescing,
} from '../../apps/web/src/lib/content-api';

type Pending = { url: string; resolve: (body: unknown) => void };
let pending: Pending[] = [];
const flush = () => new Promise((r) => setTimeout(r, 0));

function deferredFetch(url: RequestInfo | URL): Promise<Response> {
  return new Promise<Response>((resolve) => {
    pending.push({
      url: String(url),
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

describe('loadContentWorkspace fetch parallelism (OMA-014)', () => {
  beforeEach(() => {
    pending = [];
    invalidateApiCache();
    resetContentWorkspaceLoadCoalescing();
    vi.stubGlobal('fetch', vi.fn(deferredFetch));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts content, campaigns and prefs together once brands are known', async () => {
    const done = loadContentWorkspace();
    await flush();
    expect(pending.map((p) => p.url)).toEqual(['/api/v1/brands?limit=100']);
    pending[0]!.resolve({ data: [{ id: 'b1', name: 'Darna', status: 'ACTIVE' }] });
    await flush();
    // All three dependent fetches are in flight at once; none waits for another.
    expect(
      pending
        .slice(1)
        .map((p) => p.url)
        .sort(),
    ).toEqual([
      '/api/v1/brands/b1/campaigns?limit=100',
      '/api/v1/brands/b1/content-preferences',
      '/api/v1/brands/b1/content?limit=200',
    ]);
    for (const p of pending.slice(1)) p.resolve({ data: p.url.endsWith('preferences') ? {} : [] });
    const ws = await done;
    expect(ws.brands.map((b) => b.id)).toEqual(['b1']);
    expect(ws.content).toEqual([]);
  });
});
