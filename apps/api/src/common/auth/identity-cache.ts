/**
 * Short-lived, in-process cache for the identity lookups every authenticated request repeats
 * (session + user, active-tenant membership, brand access, membership grants). Without it each
 * API call made 4–6 sequential database round trips before the handler even started.
 *
 * Safety:
 * - Entries live for AUTH_CACHE_TTL_MS (default 5s), so a change made by another API instance
 *   is picked up within that window.
 * - Any mutating request (POST/PUT/PATCH/DELETE) on this instance clears the whole cache when
 *   it starts and again when it finishes, so logout, tenant switch, membership/grant/brand
 *   member changes take effect immediately here.
 * - Disabled under tests unless AUTH_CACHE_TTL_MS is set, so tests that write to the database
 *   directly always read fresh rows.
 */

type Entry<T> = { at: number; value: T };

const MAX_ENTRIES = 5_000;

function ttlMs(): number {
  const raw = process.env.AUTH_CACHE_TTL_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return 0;
  return 5_000;
}

const stores = new Set<Map<string, Entry<unknown>>>();

export function createIdentityCache<T>() {
  const store = new Map<string, Entry<T>>();
  const loading = new Map<string, Promise<T>>();
  stores.add(store as Map<string, Entry<unknown>>);
  loadingMaps.add(loading as Map<string, Promise<unknown>>);
  return {
    get(key: string): T | undefined {
      const ttl = ttlMs();
      if (ttl <= 0) return undefined;
      const hit = store.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.at >= ttl) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T): void {
      if (ttlMs() <= 0) return;
      if (store.size >= MAX_ENTRIES) store.clear();
      store.set(key, { at: Date.now(), value });
    },
    delete(key: string): void {
      store.delete(key);
    },
    /** Run `load` once per key per TTL window; concurrent callers share the same promise. */
    async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
      const hit = this.get(key);
      if (hit !== undefined) return hit;
      if (ttlMs() <= 0) return load();
      const pending = loading.get(key);
      if (pending) return pending;
      const run = load()
        .then((value) => {
          if (loading.get(key) === run) this.set(key, value);
          return value;
        })
        .finally(() => {
          if (loading.get(key) === run) loading.delete(key);
        });
      loading.set(key, run);
      return run;
    },
  };
}

const loadingMaps = new Set<Map<string, Promise<unknown>>>();

export function clearIdentityCache(): void {
  for (const store of stores) store.clear();
  // Loads that started before the clear must not repopulate the cache with old rows.
  for (const map of loadingMaps) map.clear();
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Express-style hook: mutating requests clear the cache before and after they run. */
export function identityCacheGuardForRequest(
  method: string | undefined,
  onFinish: (cb: () => void) => void,
): void {
  if (SAFE_METHODS.has((method ?? 'GET').toUpperCase())) return;
  clearIdentityCache();
  onFinish(clearIdentityCache);
}
