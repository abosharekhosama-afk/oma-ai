'use client';

import { Suspense } from 'react';
import dynamic from 'next/dynamic';
import { PageSkeleton } from '../../../../components/ui/page-skeleton';

const Client = dynamic(() => import('./ads-client'), {
  ssr: false,
  loading: () => <PageSkeleton rows={6} />,
});

export default function Page() {
  return (
    <Suspense fallback={<PageSkeleton rows={6} />}>
      <Client />
    </Suspense>
  );
}
