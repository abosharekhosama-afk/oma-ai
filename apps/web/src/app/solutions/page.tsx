import type { Metadata } from 'next';
import { SolutionsPage } from '../../components/public/public-pages';
import { publicMetadata } from '../../lib/public-metadata';

export function generateMetadata(): Promise<Metadata> {
  return publicMetadata('solutions');
}

export default function Page() {
  return <SolutionsPage />;
}
