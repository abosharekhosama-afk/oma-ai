'use client';

import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { PageSkeleton } from '../../../../../components/ui/page-skeleton';

const Client = dynamic(() => import('./ads-detail-client'), {
  ssr: false,
  loading: () => <PageSkeleton rows={6} />,
});

export default function Page() {
  const params = useParams<{ id: string }>();
  return <Client id={String(params.id ?? '')} />;
}
