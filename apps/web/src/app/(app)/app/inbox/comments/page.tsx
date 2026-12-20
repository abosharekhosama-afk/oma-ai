'use client';

import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { RouteShimmer } from '../../../../../components/ui/route-shimmer';

// Route client loads as its own chunk so the shell paints first and this
// screen's code is not in First Load JS (same pattern as /app/content).
const PageClient = dynamic(() => import('../inbox-client').then((m) => m.InboxClient), {
  ssr: false,
  loading: () => <RouteShimmer />,
});

export default function RoutePage() {
  return (
    <Suspense fallback={<RouteShimmer />}>
      <PageClient mode="comments" />
    </Suspense>
  );
}
