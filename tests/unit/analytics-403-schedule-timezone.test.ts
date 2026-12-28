import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FALLBACK_SCHEDULE_TZ, matchRequirements, resolveEffectiveCapabilities } from '@oma/domain';
import { brandScheduleTimezone } from '../../apps/web/src/lib/brand-schedule-timezone';
import { contentToScheduleRow } from '../../apps/web/src/lib/schedule-production';
import { createErrorOverlayRegistry } from '../../apps/web/src/components/ui/error-overlay-registry';
import { toastDedupeKey } from '../../apps/web/src/lib/toast-dedupe';

/**
 * Live QA 2026-12-23:
 * 1. Analytics opened stacked 403 «ليست لديك صلاحية» overlays whose ✕ did
 *    not close, for the workspace owner. The section endpoints
 *    (brands/:id/analytics/performance|hooks, brands/:id/ab-tests) were
 *    declared only via @RequireCapabilities and missing from the guard's
 *    route table, so a guard without reflector metadata denies them by
 *    default; each section then rendered a standalone full-screen
 *    ErrorState, stacking identical overlays.
 * 2. Schedule showed Asia/Dubai instead of the brand/user timezone: the
 *    page clock fell back to a hard-coded Dubai default (and to an
 *    arbitrary first brand / a post's invented timezone) instead of
 *    selected brand → user/workspace setting → fallback.
 */
describe('analytics section routes are mapped in the guard route table', () => {
  it('maps brand analytics sections to analytics.read', () => {
    for (const path of [
      '/api/v1/brands/brand1/analytics/performance',
      '/api/v1/brands/brand1/analytics/hooks',
      '/api/v1/brands/brand1/analytics/evidence-pack',
    ]) {
      expect(matchRequirements('GET', path), path).toEqual(['analytics.read']);
    }
  });

  it('maps A/B test reads/writes used by the analytics page', () => {
    expect(matchRequirements('GET', '/api/v1/brands/brand1/ab-tests')).toEqual(['content.read']);
    expect(matchRequirements('GET', '/api/v1/content/post1/ab-test')).toEqual(['content.read']);
    expect(matchRequirements('POST', '/api/v1/content/post1/ab-test')).toEqual(['content.create']);
  });

  it('owner membership expands to analytics.read (no widening for guests)', () => {
    const owner = resolveEffectiveCapabilities([
      {
        displayRole: null,
        grants: [{ capabilityCode: 'tenant.manage', sourceProfileCode: 'COMPANY_OWNER' }],
      },
    ]);
    expect(owner).toContain('analytics.read');
    const guest = resolveEffectiveCapabilities([
      {
        displayRole: 'Guest',
        grants: [{ capabilityCode: 'content.read', sourceProfileCode: 'GUEST' }],
      },
    ]);
    expect(guest).not.toContain('analytics.read');
  });

  it('guard injects Reflector by explicit token, not emitted type metadata', () => {
    const guard = readFileSync(resolve('apps/api/src/common/guards/capabilities.guard.ts'), 'utf8');
    expect(guard).toContain('@Inject(Reflector)');
  });

  it('analytics sections render inline errors, not standalone overlays', () => {
    for (const file of [
      'apps/web/src/components/analytics/content-performance-section.tsx',
      'apps/web/src/components/analytics/hook-performance-section.tsx',
      'apps/web/src/app/(app)/app/analytics/optimal-times/optimal-times-client.tsx',
    ]) {
      const src = readFileSync(resolve(file), 'utf8');
      expect(src, file).toMatch(/<ErrorState[^>]*standalone=\{false\}/);
    }
  });
});

describe('error overlays dedupe and close', () => {
  it('only the first identical overlay shows; closing it hides duplicates too', () => {
    const registry = createErrorOverlayRegistry();
    expect(registry.claim('forbidden|403', 'a')).toBe(true);
    expect(registry.claim('forbidden|403', 'b')).toBe(false);
    registry.dismiss('forbidden|403', 'a');
    expect(registry.claim('forbidden|403', 'a')).toBe(false);
    expect(registry.claim('forbidden|403', 'b')).toBe(false);
    // A different error is unaffected.
    expect(registry.claim('server|500', 'c')).toBe(true);
  });

  it('a fresh occurrence shows again after every copy unmounts', () => {
    const registry = createErrorOverlayRegistry();
    expect(registry.claim('forbidden|403', 'a')).toBe(true);
    registry.dismiss('forbidden|403', 'a');
    registry.release('forbidden|403', 'a');
    expect(registry.claim('forbidden|403', 'b')).toBe(true);
  });

  it('waiting duplicate takes over when the owner unmounts undismissed', () => {
    const registry = createErrorOverlayRegistry();
    expect(registry.claim('forbidden|403', 'a')).toBe(true);
    expect(registry.claim('forbidden|403', 'b')).toBe(false);
    registry.release('forbidden|403', 'a');
    expect(registry.claim('forbidden|403', 'b')).toBe(true);
  });

  it('identical toasts share one dedupe key', () => {
    expect(toastDedupeKey('ليست لديك صلاحية', 'danger')).toBe(
      toastDedupeKey('ليست لديك صلاحية', 'danger'),
    );
    expect(toastDedupeKey('ليست لديك صلاحية', 'danger')).not.toBe(
      toastDedupeKey('ليست لديك صلاحية', 'success'),
    );
  });
});

describe('schedule timezone precedence: brand → user/workspace → fallback', () => {
  const brands = [
    { id: 'b1', timezone: 'Asia/Gaza' },
    { id: 'b2', timezone: 'Europe/London' },
  ];

  it('selected brand wins over user and workspace settings', () => {
    expect(brandScheduleTimezone('b2', brands, null, ['Asia/Jerusalem', 'Asia/Riyadh'])).toBe(
      'Europe/London',
    );
  });

  it('brand without a timezone falls to the user setting, then workspace', () => {
    const noTz = [{ id: 'b1', timezone: null }, ...brands.slice(1)];
    expect(brandScheduleTimezone('b1', noTz, null, ['Asia/Jerusalem', 'Asia/Riyadh'])).toBe(
      'Asia/Jerusalem',
    );
    expect(brandScheduleTimezone('b1', noTz, null, [null, 'Asia/Riyadh'])).toBe('Asia/Riyadh');
    expect(brandScheduleTimezone('b1', noTz, null, ['not/a-zone', 'Asia/Riyadh'])).toBe(
      'Asia/Riyadh',
    );
  });

  it('no selected brand does not borrow an arbitrary first brand', () => {
    expect(brandScheduleTimezone(null, brands, null, ['Asia/Jerusalem'])).toBe('Asia/Jerusalem');
    expect(brandScheduleTimezone('missing', brands, null, ['Asia/Jerusalem'])).toBe(
      'Asia/Jerusalem',
    );
  });

  it('single brand still applies when nothing is selected', () => {
    expect(brandScheduleTimezone(null, [brands[0]!], null, ['Asia/Jerusalem'])).toBe('Asia/Gaza');
  });

  it('fallback aligns with the workspace/user default, not Asia/Dubai', () => {
    expect(FALLBACK_SCHEDULE_TZ).toBe('Asia/Jerusalem');
    expect(brandScheduleTimezone(null, [], null, [])).toBe('Asia/Jerusalem');
  });

  it('a post without a timezone does not invent Asia/Dubai', () => {
    const row = contentToScheduleRow(
      {
        id: 'c1',
        campaignId: 'camp',
        brandId: 'b1',
        title: { en: 'Launch', ar: 'إطلاق' },
        track: 'ORGANIC',
        channel: 'Instagram',
        contentType: 'POST',
        status: 'DRAFT',
        scheduledAt: null,
        plannedAt: null,
        scheduleState: 'UNSCHEDULED',
        approvalState: 'NOT_REQUESTED',
        assignee: 'Owner',
        previewAsset: '',
        deliverableId: null,
      },
      'OPTIONAL',
    );
    expect(row.timezone).toBe('');
  });
});
