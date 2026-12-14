import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planHasFeature } from '@oma/domain';
import { isPlanGateError } from '../../apps/web/src/lib/api';

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('SSO settings plan gate (Starter sees upgrade CTA, Agency sees the form)', () => {
  it('SSO is Agency-only in the plan catalog', () => {
    expect(planHasFeature('starter', 'sso')).toBe(false);
    expect(planHasFeature('pro', 'sso')).toBe(false);
    expect(planHasFeature('agency', 'sso')).toBe(true);
  });

  it('treats a 402 from GET/PUT /workspace/sso as the upgrade gate, not a generic error', () => {
    expect(isPlanGateError(Object.assign(new Error('x'), { status: 402 }))).toBe(true);
    expect(
      isPlanGateError(
        Object.assign(new Error('x'), {
          status: 402,
          code: 'PLAN_FEATURE_REQUIRED',
          data: { error: { code: 'PLAN_FEATURE_REQUIRED' } },
        }),
      ),
    ).toBe(true);
  });

  it('still recognises the gate when only the error code survived', () => {
    expect(isPlanGateError({ code: 'PLAN_FEATURE_REQUIRED' })).toBe(true);
    expect(isPlanGateError({ data: { error: { code: 'PLAN_INACTIVE' } } })).toBe(true);
  });

  it('does not swallow real server/permission failures into the gate', () => {
    expect(isPlanGateError(Object.assign(new Error('x'), { status: 500 }))).toBe(false);
    expect(isPlanGateError(Object.assign(new Error('x'), { status: 403 }))).toBe(false);
    expect(isPlanGateError(Object.assign(new Error('x'), { status: 404 }))).toBe(false);
    expect(isPlanGateError(null)).toBe(false);
    expect(isPlanGateError(undefined)).toBe(false);
    expect(isPlanGateError('402')).toBe(false);
  });

  it('registers the controller under api/v1 (empty global prefix) so the panel route exists', () => {
    const controller = read('apps/api/src/workspace/sso.controller.ts');
    expect(controller).toContain("@Controller('api/v1/workspace/sso')");
    // Plan gate is answered before any config/members/activity read, with a 200 payload.
    const get = controller.slice(controller.indexOf('async get('));
    expect(get.indexOf("featureAccess(tenantId, 'sso')")).toBeGreaterThan(-1);
    expect(get.indexOf("featureAccess(tenantId, 'sso')")).toBeLessThan(
      get.indexOf('getTenantSsoConfig(tenantId)'),
    );
    expect(get).toContain('plan_sso_enabled: false');
    // Mutations keep the hard 402 gate.
    expect(controller).toContain("assertFeature(tenantId, 'sso')");
  });

  it('answers the plan gate before any capability check (owner on Starter is never permission-blocked)', () => {
    const controller = read('apps/api/src/workspace/sso.controller.ts');
    // No class-level tenant.manage: it ran in the guard before the handler's
    // plan-first payload, so Starter owners saw errors.permission_denied.
    expect(controller).not.toContain(
      "@UseGuards(AuthGuard, CapabilitiesGuard)\n@RequireCapabilities('tenant.manage')",
    );
    // GET is any active member; the Agency form data still requires tenant.manage,
    // checked inside the handler only after the plan gate has answered.
    const get = controller.slice(
      controller.indexOf('async get('),
      controller.indexOf('async put('),
    );
    expect(controller).toContain('@RequireCapabilities()');
    expect(get.indexOf("featureAccess(tenantId, 'sso')")).toBeLessThan(
      get.indexOf("includes('tenant.manage')"),
    );
    expect(get.indexOf('plan_sso_enabled: false')).toBeLessThan(
      get.indexOf("includes('tenant.manage')"),
    );
    // Every mutation keeps tenant.manage per-method.
    expect(controller.match(/@RequireCapabilities\('tenant\.manage'\)/g)).toHaveLength(4);
  });

  it('maps SSO routes in the guard table with GET open to any active member', () => {
    // Source-level: importing the guard pulls the ungenerated Prisma client locally.
    const guard = read('apps/api/src/common/guards/capabilities.guard.ts');
    expect(guard).toContain("'GET /api/v1/workspace/sso': []");
    expect(guard).toContain("'PUT /api/v1/workspace/sso': ['tenant.manage']");
    expect(guard).toContain("'POST /api/v1/workspace/sso/test': ['tenant.manage']");
    expect(guard).toContain("'POST /api/v1/workspace/sso/domain/verify': ['tenant.manage']");
    expect(guard).toContain(
      "'POST /api/v1/workspace/sso/users/:userId/disable': ['tenant.manage']",
    );
  });

  it('SSO panel renders the gate on plan errors and keeps localized reasons otherwise', () => {
    const panel = read('apps/web/src/components/settings/sso-settings.tsx');
    expect(panel).toContain('isPlanGateError(e)');
    expect(panel).toContain('settings-sso-plan-gate');
    expect(panel).toContain('setLoadError(getApiError(e).message)');
  });
});
