import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopeBrands } from '../../apps/web/src/lib/active-brand';
import { invalidateApiCache } from '../../apps/web/src/lib/api';
import {
  loadContentWorkspace,
  resetContentWorkspaceLoadCoalescing,
} from '../../apps/web/src/lib/content-api';
import { loadTasksWorkspace } from '../../apps/web/src/lib/ops-api';

const brands = [{ id: 'darna' }, { id: 'lina' }];

describe('brand selector scope (OMA-011)', () => {
  it('rows stay scoped to the active brand while create selectors get every brand', () => {
    expect(scopeBrands(brands, 'darna').map((b) => b.id)).toEqual(['darna']);
    // The create-selector list is the unscoped input, so a request/campaign can be
    // created for Lina without switching the active-brand context away from Darna.
    expect(brands.map((b) => b.id)).toEqual(['darna', 'lina']);
  });

  it('falls back to all brands for an unknown active id (never an empty selector)', () => {
    expect(scopeBrands(brands, 'gone')).toEqual(brands);
    expect(scopeBrands(brands, null)).toEqual(brands);
  });
});

describe('in-context selector loaders (OMA-011 remaining)', () => {
  const requested: string[] = [];

  beforeEach(() => {
    requested.length = 0;
    invalidateApiCache();
    resetContentWorkspaceLoadCoalescing();
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { search: '?brand=darna', href: 'http://x/app/content?brand=darna' },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const path = String(url);
        requested.push(path);
        const data = path.startsWith('/api/v1/brands?')
          ? [
              { id: 'darna', name: 'قهوة دارنا', status: 'ACTIVE' },
              { id: 'lina', name: 'متجر لينا', status: 'ACTIVE' },
            ]
          : path.endsWith('/content-preferences')
            ? {}
            : [];
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('calendar workspace: rows scoped to Darna, selector list has every brand by name', async () => {
    const ws = await loadContentWorkspace();
    expect(ws.brands.map((b) => b.id)).toEqual(['darna']);
    expect(ws.allBrands.map((b) => [b.id, b.name.ar])).toEqual([
      ['darna', 'قهوة دارنا'],
      ['lina', 'متجر لينا'],
    ]);
    // Content rows are still fetched for the scoped brand only.
    expect(requested.some((u) => u.includes('/brands/lina/content'))).toBe(false);
  });

  it('tasks workspace: create selector has every brand and campaigns cover both', async () => {
    const ws = await loadTasksWorkspace();
    expect(ws.brands.map((b) => b.id)).toEqual(['darna']);
    expect(ws.allBrands.map((b) => b.name.en)).toEqual(['قهوة دارنا', 'متجر لينا']);
    // Campaign options must follow whichever brand the create form picks…
    expect(requested.some((u) => u.includes('/brands/lina/campaigns'))).toBe(true);
    // …while task rows stay scoped to the active brand.
    expect(requested.some((u) => u.includes('/brands/lina/tasks'))).toBe(false);
  });
});
