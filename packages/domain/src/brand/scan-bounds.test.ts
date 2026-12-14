import { describe, expect, it } from 'vitest';
import {
  clampScanMaxDurationSeconds,
  clampScanMaxPages,
  scanMaxPagesCap,
  scanMaxSitemapDocuments,
  scanRequestsPerSecond,
} from './scan-bounds';

describe('scan-bounds', () => {
  it('defaults ceiling to 10000 (loop protection, not a sample)', () => {
    expect(scanMaxPagesCap({})).toBe(10000);
  });

  it('defaults to the full ceiling when nothing is requested', () => {
    expect(clampScanMaxPages(undefined, {})).toBe(10000);
  });

  it('honours explicit env/requested limits, clamped to cap', () => {
    expect(clampScanMaxPages(undefined, { BRAND_MAX_PAGES: '50' })).toBe(50);
    expect(clampScanMaxPages(500, { BRAND_SCAN_MAX_PAGES_CAP: '120' })).toBe(120);
  });

  it('duration defaults to 30 minutes with a 2h ceiling', () => {
    expect(clampScanMaxDurationSeconds(undefined, {})).toBe(1800);
    expect(clampScanMaxDurationSeconds(99999, {})).toBe(7200);
    expect(clampScanMaxDurationSeconds(300, {})).toBe(300);
  });

  it('politeness and sitemap bounds are env-tunable with safe defaults', () => {
    expect(scanRequestsPerSecond({})).toBe(2);
    expect(scanRequestsPerSecond({ BRAND_SCAN_REQUESTS_PER_SECOND: '100' })).toBe(10);
    expect(scanMaxSitemapDocuments({})).toBe(200);
  });
});
