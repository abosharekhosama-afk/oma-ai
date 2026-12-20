'use client';

import dynamic from 'next/dynamic';

import { RouteShimmer } from '../../../../../components/ui/route-shimmer';

// Route client loads as its own chunk so the shell paints first and this
// screen's code is not in First Load JS (same pattern as /app/content).
const PageClient = dynamic(
  () => import('../listening-competitors-view').then((m) => m.ListeningCompetitorsView),
  {
    ssr: false,
    loading: () => <RouteShimmer />,
  },
);

export default function RoutePage() {
  return <PageClient />;
}
