import type { Metadata } from 'next';
import { ServicesPage } from '../../components/public/public-pages';
import { publicMetadata } from '../../lib/public-metadata';

export function generateMetadata(): Promise<Metadata> {
  return publicMetadata('services');
}

export default function Page() {
  return <ServicesPage />;
}
