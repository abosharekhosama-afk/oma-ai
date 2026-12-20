import type { Metadata } from 'next';
import { AboutPage } from '../../components/public/public-pages';
import { publicMetadata } from '../../lib/public-metadata';

export function generateMetadata(): Promise<Metadata> {
  return publicMetadata('about');
}

export default function Page() {
  return <AboutPage />;
}
