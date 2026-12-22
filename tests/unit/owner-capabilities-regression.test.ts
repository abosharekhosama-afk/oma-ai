import { describe, expect, it } from 'vitest';
import { matchRequirements, resolveEffectiveCapabilities, SYSTEM_PROFILES } from '@oma/domain';

/**
 * Live regression (2026-12-22): workspace owner saw the adaptive-strategy
 * section and the Ads section, but every data call answered 403
 * «ليست لديك صلاحية». Root cause: ads/adaptive/automation routes relied
 * only on @RequireCapabilities metadata and were missing from the guard's
 * route table, which denies unmapped routes by default — even for owners.
 */
describe('guard route table covers decorator-only controllers', () => {
  it('maps ads routes to the separate ads.manage grant', () => {
    for (const [method, path] of [
      ['GET', '/api/v1/ads/campaigns'],
      ['GET', '/api/v1/ads/summary'],
      ['GET', '/api/v1/ads/campaigns/abc123'],
      ['POST', '/api/v1/ads/ai/recompute'],
      ['GET', '/api/v1/ads/ai/suggestions'],
      ['POST', '/api/v1/ads/connections/meta/connect'],
      ['GET', '/api/v1/ads/campaigns/abc123/export.csv'],
    ] as const) {
      expect(matchRequirements(method, path), `${method} ${path}`).toEqual(['ads.manage']);
    }
  });

  it('maps adaptive-strategy routes to strategy capabilities', () => {
    expect(matchRequirements('GET', '/api/v1/brands/brand1/adaptive-strategy')).toEqual([
      'strategy.read',
    ]);
    expect(matchRequirements('POST', '/api/v1/brands/brand1/adaptive-strategy/recompute')).toEqual([
      'strategy.edit',
    ]);
    expect(
      matchRequirements('POST', '/api/v1/brands/brand1/adaptive-strategy/proposals/p1/decide'),
    ).toEqual(['strategy.approve']);
    expect(matchRequirements('POST', '/api/v1/brands/brand1/adaptive-strategy/predict/c1')).toEqual(
      ['strategy.edit'],
    );
  });

  it('maps automation routes to tenant.manage and still denies unknown routes', () => {
    expect(matchRequirements('GET', '/api/v1/automation/rules')).toEqual(['tenant.manage']);
    expect(matchRequirements('PATCH', '/api/v1/automation/rules/r1')).toEqual(['tenant.manage']);
    expect(matchRequirements('GET', '/api/v1/not-a-mapped-route')).toBeNull();
  });
});

describe('effective capabilities by membership shape', () => {
  const grant = (capabilityCode: string, sourceProfileCode: string | null) => ({
    capabilityCode,
    sourceProfileCode,
  });

  it('owner with a pre-ads grant snapshot still gets strategy.read + ads.manage', () => {
    // Workspace created before ads.manage existed: snapshot has tenant.manage
    // + COMPANY_OWNER source, no displayRole (creation path sets none).
    const caps = resolveEffectiveCapabilities([
      {
        displayRole: null,
        grants: [grant('tenant.manage', 'COMPANY_OWNER'), grant('brand.read', 'COMPANY_OWNER')],
      },
    ]);
    expect(caps).toContain('strategy.read');
    expect(caps).toContain('ads.manage');
  });

  it('owner by displayRole variants expands even with no grants', () => {
    for (const displayRole of ['Owner', ' owner ', 'COMPANY_OWNER']) {
      const caps = resolveEffectiveCapabilities([{ displayRole, grants: [] }]);
      expect(caps, displayRole).toContain('ads.manage');
      expect(caps, displayRole).toContain('strategy.read');
    }
  });

  it('administrator expands to owner profile incl. ads.manage', () => {
    const caps = resolveEffectiveCapabilities([
      { displayRole: 'Administrator', grants: [grant('tenant.manage', 'ADMIN')] },
    ]);
    expect(caps).toContain('ads.manage');
    expect(caps).toContain('strategy.read');
  });

  it('approver/editor without explicit grant are denied ads.manage', () => {
    for (const profile of ['APPROVER', 'WRITER'] as const) {
      const caps = resolveEffectiveCapabilities([
        {
          displayRole: profile === 'APPROVER' ? 'Approver' : 'Writer',
          grants: (SYSTEM_PROFILES[profile] ?? []).map((c) => grant(c, profile)),
        },
      ]);
      expect(caps, profile).not.toContain('ads.manage');
      expect(caps, profile).toContain('strategy.read');
    }
  });

  it('approver with explicit ads.manage grant passes, without owner expansion', () => {
    const caps = resolveEffectiveCapabilities([
      {
        displayRole: 'Approver',
        grants: [
          ...(SYSTEM_PROFILES.APPROVER ?? []).map((c) => grant(c, 'APPROVER')),
          grant('ads.manage', null),
        ],
      },
    ]);
    expect(caps).toContain('ads.manage');
    expect(caps).not.toContain('tenant.manage');
  });

  it('tenant isolation: only the memberships handed in contribute grants', () => {
    // The guard loads memberships scoped by tenantId; a member of tenant A
    // with no admin shape gains nothing from tenant B owner grants because
    // they are never in this list.
    const caps = resolveEffectiveCapabilities([
      { displayRole: 'Writer', grants: [grant('content.create', 'WRITER')] },
    ]);
    expect(caps).toEqual(['content.create']);
  });
});
