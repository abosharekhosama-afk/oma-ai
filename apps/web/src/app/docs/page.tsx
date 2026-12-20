import type { Metadata } from 'next';
import { DocsPage } from '../../components/public/public-pages';
import { publicMetadata } from '../../lib/public-metadata';

export function generateMetadata(): Promise<Metadata> {
  return publicMetadata('docs');
}

export default function Page() {
  return <DocsPage />;
}
