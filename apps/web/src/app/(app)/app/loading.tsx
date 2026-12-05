'use client';

import { usePathname } from 'next/navigation';
import { PageSkeleton } from '../../../components/ui/page-skeleton';
import { screenShimmerFor } from '../../../components/ui/screen-shimmer';

/**
 * Instant navigation feedback: the shell (sidebar, header) stays on screen and the page area
 * shows that screen's own skeleton while its code and data load. It also lets Next prefetch
 * every /app route up to this boundary, so a click paints immediately.
 */
export default function AppLoading() {
  const pathname = usePathname();
  const screen = screenShimmerFor(pathname);
  return (
    <div
      className={screen ? 'oma-route-skeleton oma-route-skeleton--screen' : 'oma-route-skeleton'}
      data-testid="route-loading"
    >
      {screen ?? <PageSkeleton rows={6} />}
    </div>
  );
}
