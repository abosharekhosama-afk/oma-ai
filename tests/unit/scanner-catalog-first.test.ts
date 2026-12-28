import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchPlatformCatalog } from '../../apps/worker/src/brand/platform-catalog';

const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('catalog-first scanner (live stall 2026-12-23)', () => {
  it('force-probes the public Shopify catalog before any sitemap evidence', async () => {
    const requested: string[] = [];
    const connector = {
      evaluateRobots: async () => 'ALLOW' as const,
      fetchPublic: async (input: { url: string }) => {
        requested.push(input.url);
        const page = new URL(input.url).searchParams.get('page');
        const body =
          page === '1'
            ? JSON.stringify({
                products: [
                  {
                    id: 1,
                    title: 'Trail Runner',
                    handle: 'trail-runner',
                    variants: [{ id: 11, price: '120.00', available: true }],
                    images: [{ src: 'https://cdn.example.test/shoe.jpg' }],
                  },
                ],
              })
            : JSON.stringify({ products: [] });
        return {
          status: 200,
          finalUrl: input.url,
          contentType: 'application/json',
          body,
        };
      },
    };
    const result = await fetchPlatformCatalog({
      startUrl: 'https://store.example.test/',
      homeHtml: '<html><head><title>Store</title></head><body>Welcome</body></html>',
      connector: connector as never,
      deadline: Date.now() + 60_000,
      maxProducts: 100,
      mediaCap: 4,
      forceProbe: true,
      requestTimeoutMs: 5_000,
    });
    expect(result.detection?.platform).toBe('shopify');
    expect(result.products).toHaveLength(1);
    expect(result.products[0]?.name).toBe('Trail Runner');
    expect(result.products[0]?.priceAmount).toBe('120');
    expect(requested[0]).toContain('/products.json');
  });

  it('extraction runs catalog stage before sitemap inventory and publishes incrementally', () => {
    const source = read('apps/worker/src/brand/extraction.service.ts');
    const catalogFirst = source.indexOf('Stage A: catalog first');
    const sitemap = source.indexOf('seedTargets');
    expect(catalogFirst).toBeGreaterThan(-1);
    expect(sitemap).toBeGreaterThan(catalogFirst);
    expect(source).toContain('persistIncrementalCatalog');
    expect(source).toContain('onFastStageComplete');
    // Hard deadline anchored at original start, never re-granted on resume.
    expect(source).toContain('const deadline = stagePlan.hardDeadlineMs');
    expect(source).not.toContain('const deadline = Date.now() + durationSec');
  });

  it('resume/requeue never refreshes the stall heartbeat', () => {
    for (const path of [
      'apps/api/src/brand/requeue-scan-ingestion.ts',
      'apps/worker/src/brand/scan-ingestion-recovery.ts',
    ]) {
      expect(read(path), path).not.toContain('progressUpdatedAt: new Date()');
    }
  });

  it('watchdog terminalizes past the hard deadline in worker and API resume', () => {
    const recovery = read('apps/worker/src/brand/scan-ingestion-recovery.ts');
    expect(recovery).toContain('finalizeStalledScan');
    expect(recovery).toContain('decideScanWatchdog');
    expect(recovery).toContain("'SCAN_HARD_DEADLINE'");
    const api = read('apps/api/src/brand/scan.service.ts');
    expect(api).toContain('plan.hardDeadlineMs');
    expect(api).toContain("'SCAN_HARD_DEADLINE'");
  });

  it('progress patches are monotonic and merge failed pages instead of wiping them', () => {
    const processor = read('apps/worker/src/processors/ingestion.processor.ts');
    expect(processor).toContain('monotonicProgressPercent');
    expect(processor).toContain('mergeFailedPageSamples');
    expect(processor).toContain('scanStartedAtMs');
    expect(processor).toContain('onFastStageComplete');
    // A job waking after watchdog finalization must not overwrite PARTIAL.
    expect(processor).toContain("['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(scan.status)");
  });

  it('stage UI keys exist in both languages with no raw stage codes', () => {
    const ar = JSON.parse(read('packages/i18n/messages/ar.json')) as Record<string, string>;
    const en = JSON.parse(read('packages/i18n/messages/en.json')) as Record<string, string>;
    const stageKeys = Object.keys(ar).filter((k) => k.startsWith('brand.coverage.stage'));
    expect(stageKeys.length).toBeGreaterThan(20);
    for (const key of stageKeys) {
      expect(en[key], key).toBeTruthy();
      expect(ar[key], key).not.toMatch(/^[a-z_]+$/);
    }
    const ui = read('apps/web/src/components/brand/coverage-disclosure.tsx');
    expect(ui).toContain('coverage-scan-stages');
    expect(ui).toContain('brand.coverage.stageState.');
  });
});
