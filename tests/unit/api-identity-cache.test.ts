import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearIdentityCache,
  createIdentityCache,
  identityCacheGuardForRequest,
} from '../../apps/api/src/common/auth/identity-cache';

describe('identity cache', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_CACHE_TTL_MS', '5000');
    clearIdentityCache();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('loads once per key while fresh and shares concurrent loads', async () => {
    const cache = createIdentityCache<number>();
    const load = vi.fn(async () => 42);
    const [a, b] = await Promise.all([cache.getOrLoad('k', load), cache.getOrLoad('k', load)]);
    expect([a, b]).toEqual([42, 42]);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('expires after the TTL', async () => {
    vi.useFakeTimers();
    try {
      const cache = createIdentityCache<number>();
      cache.set('k', 1);
      expect(cache.get('k')).toBe(1);
      vi.advanceTimersByTime(5_001);
      expect(cache.get('k')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('mutating requests clear it before and after they run; reads do not', () => {
    const cache = createIdentityCache<string>();
    cache.set('k', 'v');
    identityCacheGuardForRequest('GET', () => undefined);
    expect(cache.get('k')).toBe('v');
    let finish: (() => void) | undefined;
    identityCacheGuardForRequest('POST', (cb) => {
      finish = cb;
    });
    expect(cache.get('k')).toBeUndefined();
    cache.set('k', 'during');
    finish?.();
    expect(cache.get('k')).toBeUndefined();
  });

  it('is off under tests unless AUTH_CACHE_TTL_MS is set', async () => {
    vi.stubEnv('AUTH_CACHE_TTL_MS', '');
    const cache = createIdentityCache<number>();
    const load = vi.fn(async () => 1);
    await cache.getOrLoad('k', load);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
