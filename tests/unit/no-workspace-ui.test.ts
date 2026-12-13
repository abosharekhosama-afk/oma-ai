import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The web app owns react/react-dom; resolve them from there so components and the renderer share
// one React instance (same approach as product-media-carousel.test.ts).
import * as React from '../../apps/web/node_modules/react';
import { renderToStaticMarkup } from '../../apps/web/node_modules/react-dom/server';
import {
  createdTenantId,
  hasNoWorkspace,
  isTenantFreePath,
  isTenantRequiredError,
  isTenantScopedGet,
  noWorkspaceRedirectTarget,
} from '../../apps/web/src/lib/no-workspace';

(globalThis as { React?: typeof React }).React = React;

const WEB = join(__dirname, '..', '..', 'apps', 'web', 'src');
const read = (rel: string) => readFileSync(join(WEB, rel), 'utf8');

describe('no-workspace helpers', () => {
  it('detects an account without any workspace', () => {
    expect(hasNoWorkspace(null)).toBe(false); // /auth/me not loaded yet
    expect(hasNoWorkspace({ active_tenant_id: null, memberships: [] })).toBe(true);
    expect(hasNoWorkspace({ active_tenant_id: null })).toBe(true);
    // Several workspaces but none picked is a different state (pick one, do not create).
    expect(hasNoWorkspace({ active_tenant_id: null, memberships: [{ tenant_id: 't1' }] })).toBe(
      false,
    );
    expect(hasNoWorkspace({ active_tenant_id: 't1', memberships: [{ tenant_id: 't1' }] })).toBe(
      false,
    );
  });

  it('lists the tenant-scoped reads that must not be sent without a workspace', () => {
    for (const p of [
      '/api/v1/notifications',
      '/api/v1/notifications?limit=20',
      '/api/v1/home/brands',
      '/api/v1/brands?limit=100',
      '/api/v1/brands/b1',
      '/api/v1/billing/subscription',
      '/api/v1/billing/plans',
      '/api/v1/workspace/settings',
      '/api/v1/tenants/current',
    ]) {
      expect(isTenantScopedGet(p), p).toBe(true);
    }
    for (const p of [
      '/api/v1/auth/me',
      '/api/v1/me/profile',
      '/api/v1/me/preferences',
      '/api/v1/tenants',
      '/api/v1/health/ready',
      '/api/v1/admin/billing/orders',
    ]) {
      expect(isTenantScopedGet(p), p).toBe(false);
    }
  });

  it('recognises the TENANT_REQUIRED error shapes', () => {
    expect(isTenantRequiredError({ code: 'TENANT_REQUIRED', status: 409 })).toBe(true);
    expect(isTenantRequiredError({ data: { error: { code: 'TENANT_REQUIRED' } } })).toBe(true);
    expect(isTenantRequiredError({ code: 'NOT_FOUND' })).toBe(false);
    expect(isTenantRequiredError(null)).toBe(false);
  });

  it('keeps profile and help reachable, and sends workspaces/new to the create flow', () => {
    expect(isTenantFreePath('/app/account')).toBe(true);
    expect(isTenantFreePath('/app/help')).toBe(true);
    expect(isTenantFreePath('/app/billing')).toBe(false);
    expect(isTenantFreePath('/app/accounting')).toBe(false);
    expect(noWorkspaceRedirectTarget('/app/workspaces/new')).toBe('/app/select-company?create=1');
    expect(noWorkspaceRedirectTarget('/app/billing')).toBe('/app/select-company');
  });

  it('reads the tenant id from POST /tenants (answers { tenant: { id } })', () => {
    expect(createdTenantId({ tenant: { id: 't1', name: 'A' } })).toBe('t1');
    expect(createdTenantId({ data: { id: 't2' } })).toBe('t2');
    expect(createdTenantId({ id: 't3' })).toBe('t3');
    expect(createdTenantId({})).toBeNull();
    expect(createdTenantId(undefined)).toBeNull();
  });
});

type ApiModule = typeof import('../../apps/web/src/lib/api');

describe('api() without an active workspace', () => {
  let calls: string[] = [];
  let meBody: Record<string, unknown> = {};

  beforeEach(() => {
    calls = [];
    meBody = { active_tenant_id: null, memberships: [] };
    vi.resetModules();
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      dispatchEvent: () => true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        calls.push(`${(init?.method ?? 'GET').toUpperCase()} ${u}`);
        if (u.endsWith('/auth/csrf')) return Response.json({ csrf_token: 't' });
        if (u === '/api/v1/auth/me') return Response.json(meBody);
        if (u === '/api/v1/tenants')
          return Response.json({ tenant: { id: 't1' } }, { status: 201 });
        return Response.json({ data: [] });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const load = (): Promise<ApiModule> => import('../../apps/web/src/lib/api');

  it('answers tenant-scoped reads locally with TENANT_REQUIRED once /auth/me says no tenant', async () => {
    const { api } = await load();
    await api('/api/v1/auth/me');
    for (const path of [
      '/api/v1/notifications',
      '/api/v1/home/brands',
      '/api/v1/brands?limit=100',
    ]) {
      const err = await api(path).then(
        () => null,
        (e: unknown) => e,
      );
      expect(isTenantRequiredError(err), path).toBe(true);
      expect((err as { status: number }).status).toBe(409);
    }
    expect(calls.filter((c) => /notifications|home\/brands|\/brands/.test(c))).toEqual([]);
    // Requests that do not need a workspace still go out.
    await api('/api/v1/me/profile');
    expect(calls).toContain('GET /api/v1/me/profile');
  });

  it('sends tenant-scoped reads normally while a workspace is active', async () => {
    meBody = { active_tenant_id: 't1', memberships: [{ tenant_id: 't1' }] };
    const { api } = await load();
    await api('/api/v1/auth/me');
    await api('/api/v1/notifications');
    expect(calls).toContain('GET /api/v1/notifications');
  });

  it('stops short-circuiting as soon as a workspace is created', async () => {
    const { api, hasNoActiveTenant } = await load();
    await api('/api/v1/auth/me');
    expect(hasNoActiveTenant()).toBe(true);
    await api('/api/v1/tenants', { method: 'POST', body: JSON.stringify({ name: 'Acme' }) });
    expect(hasNoActiveTenant()).toBe(false);
    await api('/api/v1/home/brands');
    expect(calls).toContain('GET /api/v1/home/brands');
  });
});

describe('workspace picker layout (Billing from the picker crashed the app)', () => {
  afterEach(() => {
    vi.doUnmock('../../apps/web/node_modules/next/navigation');
    vi.resetModules();
  });

  it('renders pages opened from /app/select-company inside a ToastProvider', async () => {
    vi.resetModules();
    vi.doMock('../../apps/web/node_modules/next/navigation', () => ({
      usePathname: () => '/app/select-company',
    }));
    vi.doMock('../../apps/web/src/components/shell/app-shell', () => ({
      AppShell: ({ children }: { children: React.ReactNode }) => children,
    }));
    const { default: AppLayout } = await import('../../apps/web/src/app/(app)/layout');
    const { useToast } = await import('../../apps/web/src/components/ui/toast');
    function BillingLikePage() {
      useToast(); // billing-client and subscription-client call this on first render
      return React.createElement('p', null, 'billing page');
    }
    const html = renderToStaticMarkup(
      React.createElement(AppLayout, null, React.createElement(BillingLikePage)),
    );
    expect(html).toContain('billing page');
  });

  it('still throws when a page has no provider at all (guards the fixture above)', async () => {
    const { useToast } = await import('../../apps/web/src/components/ui/toast');
    function Bare() {
      useToast();
      return null;
    }
    expect(() => renderToStaticMarkup(React.createElement(Bare))).toThrow(/ToastProvider/);
  });
});

describe('workspace picker wiring', () => {
  const dashboard = read('app/(app)/app/select-company/planable-dashboard.tsx');

  it('opens the create flow in place instead of navigating to a gated route', () => {
    const openCreate = dashboard.slice(
      dashboard.indexOf('function openCreate()'),
      dashboard.indexOf('async function saveRenamedWorkspace'),
    );
    expect(openCreate).toContain('setCreateOpen(true)');
    expect(openCreate).not.toContain("router.push('/app/workspaces/new')");
  });

  it('reads the created tenant id with the shared helper and reuses it on retry', () => {
    expect(dashboard).toContain('createdTenantId(created)');
    expect(dashboard).toContain('createdTenantRef.current');
    expect(dashboard).not.toContain('created.data?.id ?? created.id');
  });

  it('turns billing, subscription, settings, invite and upgrade into a visible notice', () => {
    expect(dashboard).toContain('data-testid="need-workspace-modal"');
    expect(dashboard).toContain('onBillingBlocked={noWorkspace ? needWorkspace : undefined}');
    expect((dashboard.match(/if \(noWorkspace\) return needWorkspace\(\)/g) ?? []).length).toBe(3);
    expect(dashboard).toContain('onClick={openInvite}');
    expect(dashboard).not.toContain("openSettings('workspace')");
  });

  it('does not mount the notifications bell (a tenant-scoped feed) without a workspace', () => {
    expect(dashboard).toContain('{me?.active_tenant_id ? <NotificationsBell /> : null}');
  });

  it('lets the route gate keep profile/help open and route /workspaces/new to the picker', () => {
    const gate = read('components/shell/membership-route-gate.tsx');
    expect(gate).toContain('isTenantFreePath(pathname)');
    expect(gate).toContain('noWorkspaceRedirectTarget(pathname)');
  });

  it('ships the notice copy in both languages', () => {
    const en = JSON.parse(
      readFileSync(join(WEB, '..', '..', '..', 'packages/i18n/messages/en.json'), 'utf8'),
    ) as Record<string, string>;
    const ar = JSON.parse(
      readFileSync(join(WEB, '..', '..', '..', 'packages/i18n/messages/ar.json'), 'utf8'),
    ) as Record<string, string>;
    for (const key of ['noWorkspace.title', 'noWorkspace.body', 'noWorkspace.create']) {
      expect(en[key], key).toBeTruthy();
      expect(ar[key], key).toBeTruthy();
      expect(ar[key]).not.toBe(en[key]);
    }
  });
});
