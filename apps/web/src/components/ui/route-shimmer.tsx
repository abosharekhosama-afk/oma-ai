'use client';

import { usePathname } from 'next/navigation';
import { Bone, screenShimmerFor } from './screen-shimmer';

/** Loading placeholder for dynamically imported route clients: the screen's own
 * shimmer when one exists, otherwise a neutral title + rows skeleton. */
export function RouteShimmer() {
  const pathname = usePathname();
  const specific = screenShimmerFor(pathname);
  if (specific) return <>{specific}</>;
  return (
    <div aria-hidden="true" style={{ padding: 24, display: 'grid', gap: 16 }}>
      <Bone w="38%" h={28} r={8} />
      <Bone w="100%" h={120} r={12} />
      <Bone w="100%" h={72} r={12} />
      <Bone w="72%" h={72} r={12} />
    </div>
  );
}
