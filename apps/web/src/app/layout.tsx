import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import { Cairo } from 'next/font/google';
import { MOBILE_OPS_ATTR, MOBILE_OPS_VALUE } from '../lib/mobile-ops-flag';
import { cookies, headers } from 'next/headers';
import { getCatalog, resolveDir, resolveLocale, t, type Locale } from '@oma/i18n';
import { publicSiteIndexable, resolvePublicSiteUrl } from '../lib/public-site';
import { OmaAntdProvider } from '../components/ui/oma-antd-provider';
import { I18nCatalog, LocaleProvider } from '../lib/locale-context';
import './globals.css';
import '../styles/oma-fonts.css';
import '../styles/ui-polish.css';
import '../styles/oma-mobile-cascade-final.css';
import '../styles/oma-typography-unified.css';
import '../styles/oma-responsive-density.css';
import '../styles/oma-brand-responsive.css';
import '../styles/oma-workspace-surfaces.css';
import '../styles/oma-shimmer-mobile.css';
import '../styles/oma-mobile-feed-surfaces.css';
import '../styles/oma-content-calendar-mobile.css';
import '../styles/oma-list-virtualization.css';
import '../styles/theme-dark.css';
import '../styles/settings-panel.css';

const cairo = Cairo({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
  variable: '--font-cairo',
  preload: false,
});

const siteUrl = resolvePublicSiteUrl();

/**
 * Run server rendering in Frankfurt (Vercel defaulted to iad1 / Washington): closer to the
 * users and to the API, so every full page load saves a transatlantic round trip.
 */
export const preferredRegion = ['fra1'];

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: {
    default: 'OMA AI',
    template: '%s · OMA AI',
  },
  description: 'OMA AI by IMKAN — content planning and collaboration for agencies and brands.',
  applicationName: 'OMA',
  ...(publicSiteIndexable()
    ? {
        robots: { index: true, follow: true },
        alternates: { canonical: '/' },
      }
    : {
        robots: { index: false, follow: false },
      }),
};

/** Native device-width viewport; mobile uses responsive CSS (no document zoom). */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const hdrs = await headers();
  const cookieStore = await cookies();
  const localeCookie = cookieStore.get('oma_locale')?.value;
  const locale: Locale = resolveLocale(localeCookie ?? hdrs.get('accept-language'));
  const dir = resolveDir(locale);
  // Theme (OMA-026): cookie mirrors localStorage so SSR can paint the right
  // theme; `system` is resolved by the beforeInteractive script below.
  const themeCookie = cookieStore.get('oma_theme')?.value;
  const themePref =
    themeCookie === 'light' || themeCookie === 'dark' || themeCookie === 'system'
      ? themeCookie
      : 'system';
  const serverTheme = themePref === 'system' ? undefined : themePref;
  return (
    <html
      lang={locale}
      dir={dir}
      data-oma-typeface="oma-system-ui"
      data-theme={serverTheme}
      data-theme-preference={themePref}
      suppressHydrationWarning
      className={cairo.variable}
    >
      <body data-oma-font="oma-system-ui">
        <Script id="oma-theme-bootstrap" strategy="beforeInteractive">
          {`(function(){try{var p=null;try{p=window.localStorage.getItem('oma.theme');}catch(e){}if(p!=='light'&&p!=='dark'&&p!=='system'){var m=document.cookie.match(/(?:^|; )oma_theme=([^;]*)/);p=m?decodeURIComponent(m[1]):'system';}if(p!=='light'&&p!=='dark'&&p!=='system')p='system';var dark=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.setAttribute('data-theme',dark?'dark':'light');r.setAttribute('data-theme-preference',p);r.style.colorScheme=dark?'dark':'light';}catch(e){}})();`}
        </Script>
        <Script id="oma-mobile-ops-bootstrap" strategy="beforeInteractive">
          {`(function(){try{var m=window.matchMedia('(max-width: 767px)');var k='${MOBILE_OPS_ATTR}';var v='${MOBILE_OPS_VALUE}';var r=document.documentElement;var s=function(){if(m.matches)r.setAttribute(k,v);else r.removeAttribute(k);};s();if(m.addEventListener)m.addEventListener('change',s);else if(m.addListener)m.addListener(s);}catch(e){}})();`}
        </Script>
        <a href="#main" className="oma-skip-link">
          {t(locale, 'shell.skip')}
        </a>
        {/* Must stay before every client component: registers the browser's messages. */}
        <I18nCatalog locale={locale} messages={getCatalog(locale)} />
        <OmaAntdProvider locale={locale}>
          <LocaleProvider locale={locale}>{children}</LocaleProvider>
        </OmaAntdProvider>
      </body>
    </html>
  );
}
