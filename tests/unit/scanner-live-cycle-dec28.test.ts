import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wakeWorkerService } from '../../apps/api/src/brand/worker-wake';

const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('scanner live cycle 2026-12-28 fixes', () => {
  afterEach(() => {
    delete process.env.WORKER_WAKE_URL;
    vi.restoreAllMocks();
  });

  it('worker binds $PORT first and handles SIGTERM (Render web service)', () => {
    const main = read('apps/worker/src/main.ts');
    expect(main).toContain('process.env.PORT ?? process.env.WORKER_HEALTH_PORT');
    expect(main).toContain("process.once('SIGTERM'");
    expect(main).toContain('bullWorkers');
  });

  it('wake ping only fires for a configured https worker URL', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok'));
    expect(wakeWorkerService(fetchImpl as never)).toBe(false);
    process.env.WORKER_WAKE_URL = 'http://evil.example.test/';
    expect(wakeWorkerService(fetchImpl as never)).toBe(false);
    process.env.WORKER_WAKE_URL = 'https://oma-worker.example.test/';
    expect(wakeWorkerService(fetchImpl as never)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('resume wakes the worker and counts dead-worker recovery attempts', () => {
    const scan = read('apps/api/src/brand/scan.service.ts');
    expect(scan).toContain('wakeWorkerService()');
    expect(scan).toContain('recovery_attempts: attempts');
    expect(scan).toContain('maybeFinalizeStalledScan');
    expect(scan).toContain('stall_recovery_exhausted');
  });

  it('media syncs incrementally, persist is changed-only, stale identities removed', () => {
    const extraction = read('apps/worker/src/brand/extraction.service.ts');
    expect(extraction).not.toContain('skipMedia: true');
    expect(extraction).toContain('persistedSignatures');
    expect(extraction).toContain(
      'dedupKey: { notIn: currentKeys }'.replace('dedupKey', 'dedupeKey'),
    );
    expect(extraction).toContain('Resume must restore the already-published catalog');
    expect(extraction).toContain('skippedPageSamples: [...skippedPageSamples]');
    expect(extraction).not.toContain('err.message.slice(0, 120)');
  });

  it('weekly picks evaluate an in-flight catalog-first scan with products', () => {
    const engine = read('packages/db/src/weekly-picks-engine.ts');
    expect(engine).toContain("status: { in: ['QUEUED', 'CRAWLING', 'EXTRACTING'] }");
    expect(engine).toContain('linked < published');
  });

  it('no invented Asia/Dubai defaults remain in schema or workspace guess', () => {
    const schema = read('packages/db/prisma/schema.prisma');
    expect(schema).not.toContain('@default("Asia/Dubai")');
    const dash = read('apps/web/src/app/(app)/app/select-company/planable-dashboard.tsx');
    expect(dash).not.toContain("return 'Asia/Dubai'");
    const migration = read(
      'packages/db/prisma/migrations/20261229010000_timezone_defaults_jerusalem/migration.sql',
    );
    expect(migration).toContain('ws."timezone" <> \'Asia/Dubai\'');
  });

  it('AI queued is not analyzing and analysis phase never inherits crawl green', () => {
    const banner = read('apps/web/src/components/brand/ai-unavailable-banner.tsx');
    expect(banner).toContain("analysisStatus === 'QUEUED'");
    expect(banner).toContain('brand.ai.queuedTitle');
    const page = read('apps/web/src/app/(app)/app/brands/[brandId]/scans/[scanId]/page-client.tsx');
    expect(page).toContain("scan.analysis_status === 'ANALYZED'");
    expect(page).toContain('analysisFailed');
  });

  it('raw profile status is localized', () => {
    const page = read(
      'apps/web/src/app/(app)/app/brands/[brandId]/profiles/[versionId]/page-client.tsx',
    );
    expect(page).toContain('statusLabel(t, profile.status)');
    expect(page).not.toContain('{profile.status}</span>');
  });
});

describe('poison-page and heartbeat bounds', () => {
  it('every fetch/render wait is bounded', () => {
    const connector = read('packages/domain/src/ports/live-website-connector.ts');
    expect(connector).toContain('host queue wait timed out');
    expect(connector).toContain('dns lookup timed out');
    const render = read('apps/worker/src/brand/rendered-page-fetch.ts');
    expect(render).toContain('withTimeout');
    expect(render).toContain('timeout: 30_000');
    const extraction = read('apps/worker/src/brand/extraction.service.ts');
    expect(extraction).toContain('withPageAttemptTimeout');
  });

  it('pickup and inventory pulses do not refresh the stall heartbeat', () => {
    const processor = read('apps/worker/src/processors/ingestion.processor.ts');
    expect(processor).toContain('Pickup is not progress');
    expect(processor).toContain('sitemapPulse');
    expect(processor).toContain('recovery_attempts');
  });
});
