import { describe, expect, it } from 'vitest';
import {
  GLOBAL_SEARCH_CAPABILITIES,
  GLOBAL_SEARCH_TYPES,
  clampGlobalSearchLimit,
  globalSearchHref,
  normalizeGlobalSearchQuery,
  pickSearchTitle,
} from './global-search';

describe('global search helpers', () => {
  it('normalizes and caps the query', () => {
    expect(normalizeGlobalSearchQuery('  قهوة   دارنا ')).toBe('قهوة دارنا');
    expect(normalizeGlobalSearchQuery('')).toBe('');
    expect(normalizeGlobalSearchQuery(null)).toBe('');
    expect(normalizeGlobalSearchQuery('x'.repeat(200))).toHaveLength(120);
  });

  it('clamps the per-group limit', () => {
    expect(clampGlobalSearchLimit(undefined)).toBe(5);
    expect(clampGlobalSearchLimit('3')).toBe(3);
    expect(clampGlobalSearchLimit(50)).toBe(10);
    expect(clampGlobalSearchLimit('nope')).toBe(5);
  });

  it('builds entity hrefs, brand-scoped where the surface needs it', () => {
    expect(globalSearchHref('brand', 'b1')).toBe('/app/brands/b1');
    expect(globalSearchHref('post', 'p1', 'b1')).toBe('/app/content?item=p1&brand=b1');
    expect(globalSearchHref('campaign', 'c1', 'b1')).toBe('/app/campaigns/c1');
    expect(globalSearchHref('request', 'r1', 'b1')).toBe('/app/requests/r1');
    expect(globalSearchHref('task', 't1', 'b1')).toBe('/app/tasks?task=t1&brand=b1');
    expect(globalSearchHref('media', 'm1', 'b1')).toBe('/app/brands/b1/settings');
    expect(globalSearchHref('media', 'm1', null)).toBe('/app/brands');
  });

  it('requires a read capability per group', () => {
    for (const type of GLOBAL_SEARCH_TYPES) {
      expect(GLOBAL_SEARCH_CAPABILITIES[type]).toMatch(/\.read$/);
    }
  });

  it('picks the locale title with fallback', () => {
    expect(pickSearchTitle('ar', 'Coffee', 'قهوة')).toBe('قهوة');
    expect(pickSearchTitle('ar', 'Coffee', '')).toBe('Coffee');
    expect(pickSearchTitle('en', '', 'قهوة')).toBe('قهوة');
  });
});
