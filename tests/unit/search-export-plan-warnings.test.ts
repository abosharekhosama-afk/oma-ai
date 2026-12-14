import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (relative: string) => readFileSync(path.resolve(__dirname, '../..', relative), 'utf8');

/**
 * OMA-025/028/030 wiring guards: the new routes must stay capability-mapped
 * (an unmapped route is a hard 403), tenant-scoped, and plan-gated where the
 * underlying screen is.
 */
describe('global search + exports + plan warnings wiring', () => {
  it('maps the new routes to read capabilities', () => {
    // Source assertion instead of importing the guard: importing it pulls the
    // generated Prisma client, which is absent in offline checkouts.
    const guard = read('apps/api/src/common/guards/capabilities.guard.ts');
    expect(guard).toContain("'GET /api/v1/search': ['brand.read']");
    expect(guard).toContain("'GET /api/v1/exports/calendar': ['content.read']");
    expect(guard).toContain("'GET /api/v1/exports/analytics': ['analytics.read']");
  });

  it('search queries are tenant-scoped and capability-filtered per group', () => {
    const service = read('apps/api/src/search/search.service.ts');
    expect(service).toContain('tenantWhere(tenantId');
    expect(service).toContain('GLOBAL_SEARCH_CAPABILITIES');
    expect(service).not.toContain('withoutBrandScope');
  });

  it('calendar export is tenant-scoped; analytics export keeps the plan gate', () => {
    const service = read('apps/api/src/export/export.service.ts');
    expect(service).toContain('tenantWhere(tenantId');
    expect(service).toContain("assertFeature(tenantId, 'analytics')");
    expect(service).not.toContain('withoutBrandScope');
  });

  it('billing subscription view exposes proactive usage warnings', () => {
    const service = read('apps/api/src/billing/billing.service.ts');
    expect(service).toContain('planUsageWarnings(usage, effectiveLimits)');
    expect(service).toContain('usage_warnings: usageWarnings');
  });
});
