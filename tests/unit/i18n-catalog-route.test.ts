import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { i18nCatalogUrl } from '../../apps/web/src/lib/i18n-catalog-script';

/**
 * Regression (2026-12-19): the catalog script lived at /api/i18n/<locale>.js,
 * but next.config rewrites /api/:path* to the API server and afterFiles
 * rewrites win over dynamic route segments — the script was proxied away,
 * 404/500'd, and every translation key rendered raw in ar+en.
 */
describe('i18n catalog script route', () => {
  it('serves the catalog outside the /api rewrite shadow', () => {
    for (const locale of ['ar', 'en'] as const) {
      const url = i18nCatalogUrl(locale);
      expect(url.startsWith('/api/')).toBe(false);
      expect(url).toMatch(new RegExp(`^/oma-i18n/${locale}\\.js\\?v=[0-9a-f]+$`));
    }
  });

  it('has a route handler at the served path and none under /api', () => {
    const web = path.join(process.cwd(), 'apps/web/src/app');
    expect(existsSync(path.join(web, 'oma-i18n/[locale]/route.ts'))).toBe(true);
    expect(existsSync(path.join(web, 'api/i18n'))).toBe(false);
  });

  it('next.config still rewrites /api (the shadow this guards against)', () => {
    const config = readFileSync(path.join(process.cwd(), 'apps/web/next.config.ts'), 'utf8');
    expect(config).toContain("source: '/api/:path*'");
  });
});
