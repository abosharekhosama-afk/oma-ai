'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { PageSkeleton } from '../ui/page-skeleton';
import { screenShimmerFor } from '../ui/screen-shimmer';
import { loginUrlFor, SESSION_OK_KEY } from '../../lib/session';
import { isTenantFreePath, noWorkspaceRedirectTarget } from '../../lib/no-workspace';

type Me = {
  email_verification_required?: boolean;
  active_tenant_id: string | null;
  memberships: Array<{ tenant_id: string }>;
  membership_route?: 'ONBOARDING' | 'AUTO_ACTIVATE' | 'SELECT_COMPANY' | 'PROCEED';
};

/**
 * Ready is always set after the check (or on timeout) so the dots loader never sticks.
 * Auth failures still open the workspace UI for the demo product.
 */
export function MembershipRouteGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  // Always start false so SSR HTML matches the first client render (reading
  // sessionStorage in useState caused React #418 across every /app page).
  // Soft navigations still skip the long skeleton via the effect short-circuit below.
  const [ready, setReady] = useState(false);
  // After hydration the page mounts hidden behind the skeleton, so its code and data requests
  // run in parallel with the session check instead of waiting for it (one round trip less on
  // every full page load). SSR output is unchanged: the server only renders the skeleton.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    let cancelled = false;
    const onOnboarding = pathname.startsWith('/app/onboarding');
    const onSelect = pathname.startsWith('/app/select-company');

    const finish = () => {
      if (!cancelled) setReady(true);
    };

    // Client-only: if this tab already confirmed a session, show UI immediately
    // after mount (post-hydration) while we re-validate in the background.
    try {
      if (window.sessionStorage.getItem(SESSION_OK_KEY) === '1') {
        finish();
      }
    } catch {
      /* ignore */
    }

    // Never reveal protected UI before the session is confirmed, except as a slow-network fallback.
    const timeoutId = window.setTimeout(finish, 6000);

    api<Me>('/api/v1/auth/me')
      .then((me) => {
        if (cancelled) return;
        try {
          window.sessionStorage.setItem(SESSION_OK_KEY, '1');
        } catch {
          /* ignore */
        }
        if (me.email_verification_required) {
          window.location.assign(
            `/verify-email?next=${encodeURIComponent(window.location.pathname)}`,
          );
          return;
        }
        const route = me.membership_route;

        if (onOnboarding) {
          finish();
          router.replace('/app/select-company');
          return;
        }

        if (
          (route === 'ONBOARDING' || route === 'SELECT_COMPANY') &&
          !onSelect &&
          !me.active_tenant_id &&
          // Profile and help work without a workspace; everything else needs one.
          !isTenantFreePath(pathname)
        ) {
          finish();
          router.replace(noWorkspaceRedirectTarget(pathname));
          return;
        }

        if ((route === 'PROCEED' || route === 'AUTO_ACTIVATE' || me.active_tenant_id) && onSelect) {
          finish();
          router.replace('/app');
          return;
        }
        finish();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number })?.status;
        if (status === 401) {
          try {
            window.sessionStorage.removeItem(SESSION_OK_KEY);
          } catch {
            /* ignore */
          }
          window.location.replace(loginUrlFor(window.location));
          return;
        }
        if (onOnboarding) {
          finish();
          router.replace('/app/select-company');
          return;
        }
        finish();
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [pathname, router]);

  // Screens with their own shimmer render it in the real page geometry (no extra inset), so
  // it continues seamlessly into the page's chunk/data shimmer — never two different skeletons.
  const screen = ready ? null : screenShimmerFor(pathname);
  return (
    <>
      {ready ? null : (
        <div
          className={
            screen ? 'oma-route-skeleton oma-route-skeleton--screen' : 'oma-route-skeleton'
          }
          data-testid="route-skeleton"
        >
          {screen ?? <PageSkeleton rows={6} />}
        </div>
      )}
      {mounted || ready ? (
        <div
          data-route-gate=""
          style={ready ? { display: 'contents' } : { display: 'none' }}
          aria-hidden={ready ? undefined : true}
        >
          {children}
        </div>
      ) : null}
    </>
  );
}
