import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { resolveLocale, t } from '@oma/i18n';
import { absolutePublicUrl, publicSiteIndexable } from './public-site';

/** SEO metadata for public marketing/docs pages, same pattern as landing. */
export async function publicMetadata(
  page: 'solutions' | 'services' | 'about' | 'docs',
): Promise<Metadata> {
  const jar = await cookies();
  const hdrs = await headers();
  const locale = resolveLocale(jar.get('oma_locale')?.value ?? hdrs.get('accept-language'));
  const title = t(locale, `public.${page}.meta.title`);
  const description = t(locale, `public.${page}.meta.description`);
  const canonical = absolutePublicUrl(`/${page}`);
  return {
    title,
    description,
    ...(publicSiteIndexable()
      ? { alternates: { canonical, languages: { en: `/${page}`, ar: `/${page}` } } }
      : { robots: { index: false, follow: false } }),
    openGraph: {
      title,
      description,
      type: 'website',
      url: canonical,
      locale: locale === 'ar' ? 'ar_SA' : 'en_US',
      alternateLocale: locale === 'ar' ? ['en_US'] : ['ar_SA'],
      siteName: 'OMA',
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}
