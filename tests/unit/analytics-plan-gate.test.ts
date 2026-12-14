import { describe, expect, it } from 'vitest';
import { errorKindOf } from '../../apps/web/src/components/ui/error-state';
import { planHasFeature } from '../../packages/domain/src/billing/plans';

/**
 * OMA-001 live follow-up: the seeded workspace is on the Starter trial,
 * whose catalog entry has analytics:false, so GET /api/v1/analytics/content
 * is rejected by billing assertFeature with 402 PLAN_FEATURE_REQUIRED.
 * errorKindOf had no 402 branch, so the page showed the generic
 * "couldn't load" overlay and retry could never recover. The plan gate
 * must classify as its own kind (upgrade action, no retry).
 */
describe('analytics plan gate (OMA-001)', () => {
  it('starter plan does not include analytics; pro does', () => {
    expect(planHasFeature('starter', 'analytics')).toBe(false);
    expect(planHasFeature('pro', 'analytics')).toBe(true);
  });

  it('402 plan-feature rejection classifies as plan, not generic', () => {
    expect(errorKindOf({ status: 402, code: 'PLAN_FEATURE_REQUIRED' })).toBe('plan');
    expect(errorKindOf({ status: 402, code: 'PLAN_INACTIVE' })).toBe('plan');
    expect(errorKindOf({ status: 402 })).toBe('plan');
    expect(errorKindOf({ code: 'ADDON_REQUIRED' })).toBe('plan');
  });

  it('other statuses keep their kinds', () => {
    expect(errorKindOf({ status: 403 })).toBe('forbidden');
    expect(errorKindOf({ status: 404 })).toBe('notFound');
    expect(errorKindOf({ status: 500 })).toBe('server');
    expect(errorKindOf({ status: 400, code: 'VALIDATION_FAILED' })).toBe('generic');
    expect(errorKindOf(new Error('Malformed analytics response'))).toBe('generic');
  });
});
