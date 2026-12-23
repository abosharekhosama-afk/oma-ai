import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('scanner v2 raw-value guard (live defects 2026-12-23)', () => {
  it('pipeline detail never renders the raw scan status (PARTIAL/CRAWLING)', () => {
    const source = read('apps/web/src/lib/brand-pipeline-outcome.ts');
    expect(source).not.toContain('status: scan.status');
    expect(source).toContain('brand.scan.outcome.crawl.');
  });

  it('scan fetched line never invents a limit from pages_fetched (حد 72)', () => {
    for (const path of [
      'apps/web/src/components/brand/scan-run-meta-card.tsx',
      'apps/web/src/app/(app)/app/brands/[brandId]/discovery/page-client.tsx',
    ]) {
      const source = read(path);
      expect(source, path).not.toMatch(/scan_max_pages\s*\?\?\s*[^)]*pages_fetched/);
      expect(source, path).toContain('NoLimit');
    }
  });

  it('dialog and drawer close buttons are translated, never raw Dismiss', () => {
    for (const path of [
      'apps/web/src/components/ui/dialog.tsx',
      'apps/web/src/components/ui/drawer.tsx',
    ]) {
      const source = read(path);
      expect(source, path).not.toContain("'Dismiss'");
      expect(source, path).toContain("t('common.dismiss')");
    }
  });

  it('AI banner never renders raw PROVIDER_ERROR / ENQUEUE_FAILED codes', () => {
    const source = read('apps/web/src/components/brand/ai-unavailable-banner.tsx');
    expect(source).not.toMatch(/\{unavailable\.code\}/);
    expect(source).toContain('brand.ai.providerErrorBody');
    expect(source).toContain('brand.ai.enqueueFailedBody');
  });

  it('strategy defaults never store the English paid-track sentence', () => {
    const service = read('apps/api/src/strategy/strategy.service.ts');
    expect(service).not.toContain('Paid track not enabled for this draft');
    const organic = read(
      'apps/web/src/app/(app)/app/brands/[brandId]/strategies/[strategyId]/organic/page-client.tsx',
    );
    expect(organic).not.toMatch(/^\s*CTA\s*$/m);
    expect(organic).toContain("t('strategy.organic.cta')");
  });

  it('scheduler renders localized platform labels, not raw platform ids', () => {
    const source = read('apps/web/src/components/strategy/scheduler-section.tsx');
    expect(source).toContain('platformLabel');
    const withoutKeys = source.replace(/key=\{[^}]*\}/g, '');
    expect(withoutKeys).not.toMatch(/\{\s*[a-z]+\.platform\s*\}/);
  });

  it('failed-pages list never claims none listed while the count is positive', () => {
    const source = read('apps/web/src/components/brand/coverage-disclosure.tsx');
    expect(source).toContain('brand.coverage.failedPagesPending');
  });

  it('ar/en catalogs carry every new scanner-v2 key (parity)', () => {
    const ar = JSON.parse(read('packages/i18n/messages/ar.json')) as Record<string, string>;
    const en = JSON.parse(read('packages/i18n/messages/en.json')) as Record<string, string>;
    for (const key of [
      'brand.pipeline.scanDetailNoLimit',
      'brand.discovery.statsScanFetchedNoLimit',
      'brand.scan.outcome.ai.PENDING',
      'brand.ai.providerErrorBody',
      'brand.ai.enqueueFailedBody',
      'brand.coverage.failedPagesPending',
      'common.dismiss',
      'strategy.organic.cta',
      'strategy.enablement.paidOffPlaceholder',
      'strategy.ai.kind.inference',
    ]) {
      expect(ar[key], `ar ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
    }
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  });
});
