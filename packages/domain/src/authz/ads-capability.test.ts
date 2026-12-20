import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = (rel: string) =>
  resolve(process.cwd().endsWith('packages/domain') ? '../..' : '.', rel);
import { describe, expect, it } from 'vitest';
import {
  ADS_CAPABILITIES,
  brandRoleAllows,
  capabilitiesForBrandRole,
  hasCapability,
  SYSTEM_PROFILES,
} from '@oma/domain';

/**
 * Ads & Promotion permission (ads.manage) is a separate grant.
 * Owner/admin profiles include it; approver/reviewer/editor/viewer/member/
 * client/guest/billing must NOT have it unless explicitly granted per member.
 */
describe('ads.manage capability matrix', () => {
  it('is a single separate capability', () => {
    expect(ADS_CAPABILITIES).toEqual(['ads.manage']);
  });

  it('owner and admin profiles include ads.manage by default', () => {
    for (const profile of ['PLATFORM_OWNER', 'COMPANY_OWNER', 'ADMIN']) {
      expect(hasCapability(SYSTEM_PROFILES[profile] ?? [], 'ads.manage'), profile).toBe(true);
    }
  });

  it('approver/reviewer/editor and other roles do NOT include ads.manage by default', () => {
    // APPROVER = approver/reviewer; WRITER/MEMBER = editor/contributor.
    for (const profile of [
      'APPROVER',
      'WRITER',
      'MEMBER',
      'CLIENT',
      'GUEST',
      'VIEWER',
      'BILLING',
    ]) {
      expect(hasCapability(SYSTEM_PROFILES[profile] ?? [], 'ads.manage'), profile).toBe(false);
    }
  });

  it('explicitly granted member is allowed; ungranted approver/editor stays denied', () => {
    const grantedApprover = [...(SYSTEM_PROFILES.APPROVER ?? []), 'ads.manage'];
    expect(hasCapability(grantedApprover, 'ads.manage')).toBe(true);
    expect(hasCapability(SYSTEM_PROFILES.APPROVER ?? [], 'ads.manage')).toBe(false);
    expect(hasCapability(SYSTEM_PROFILES.WRITER ?? [], 'ads.manage')).toBe(false);
  });

  it('brand role narrowing never invents ads.manage, but keeps an explicit grant', () => {
    for (const role of ['MANAGER', 'EDITOR', 'APPROVER', 'VIEWER'] as const) {
      expect(capabilitiesForBrandRole(SYSTEM_PROFILES.APPROVER ?? [], role)).not.toContain(
        'ads.manage',
      );
      expect(capabilitiesForBrandRole(['ads.manage'], role)).toContain('ads.manage');
      expect(brandRoleAllows(role, 'ads.manage')).toBe(true);
    }
  });

  it('legacy meta-ads connection routes require ads.manage', () => {
    const guard = readFileSync(repo('apps/api/src/common/guards/capabilities.guard.ts'), 'utf8');
    const metaAds = guard.split('\n').filter((l) => l.includes('meta-ads'));
    expect(metaAds.length).toBeGreaterThanOrEqual(6);
    for (const line of metaAds) expect(line).toContain("['ads.manage']");
  });

  it('every ads controller endpoint requires ads.manage, none tenant.manage', () => {
    const src = readFileSync(repo('apps/api/src/ads/ads.controller.ts'), 'utf8');
    const decorators = src.match(/@RequireCapabilities\('([^']+)'\)/g) ?? [];
    expect(decorators.length).toBeGreaterThan(10);
    for (const d of decorators) expect(d).toBe("@RequireCapabilities('ads.manage')");
  });

  it('backfill migration grants only owner/admin memberships', () => {
    const sql = readFileSync(
      repo('packages/db/prisma/migrations/20261220050000_ads_manage_capability/migration.sql'),
      'utf8',
    );
    expect(sql).toContain("'ads.manage'");
    expect(sql).toContain('g."capabilityCode" = \'tenant.manage\'');
    expect(sql).toContain("'PLATFORM_OWNER', 'COMPANY_OWNER', 'ADMIN'");
    expect(sql).not.toContain("'APPROVER'");
    expect(sql).not.toContain("'WRITER'");
  });
});
