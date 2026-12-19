'use client';

import { createContext, useContext, useEffect } from 'react';
import { registerCatalog, type Catalog, type Locale } from '@oma/i18n';

/**
 * The server resolves the locale from the cookie or Accept-Language header.
 * Client components must read that same value, otherwise the first client
 * render disagrees with the server markup and React discards it.
 */
export const LocaleContext = createContext<Locale>('en');

/**
 * Registers the active locale's messages for `t()` in the browser. Rendered by the root
 * layout before every other client component so the catalog is in place for their first
 * render (the browser bundle no longer ships the message JSON; see `@oma/i18n/client`).
 */
export function I18nCatalog({ locale }: { locale: Locale }) {
  // Catalog arrives via the immutable hashed script loaded before hydration
  // (see lib/i18n-catalog-script); registering here keeps t() ready for the
  // first client render without serializing messages into every HTML page.
  const payload = (globalThis as { __OMA_CATALOG__?: { locale: Locale; messages: Catalog } })
    .__OMA_CATALOG__;
  if (payload && payload.locale === locale) registerCatalog(locale, payload.messages);
  useEffect(() => {
    // Fallback: if the catalog script failed to load, the UI would render raw
    // keys. Fetch it once and reload so the first real render has messages;
    // sessionStorage guards against a reload loop if it keeps failing.
    const current = (globalThis as { __OMA_CATALOG__?: { locale: Locale } }).__OMA_CATALOG__;
    if (current && current.locale === locale) return;
    const guard = `oma.i18n-catalog-reload.${locale}`;
    try {
      if (window.sessionStorage.getItem(guard)) return;
      window.sessionStorage.setItem(guard, '1');
    } catch {
      return;
    }
    const script = document.createElement('script');
    script.src = `/oma-i18n/${locale}.js`;
    script.onload = () => window.location.reload();
    document.head.appendChild(script);
  }, [locale]);
  return null;
}

export function LocaleProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: React.ReactNode;
}) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale(): Locale {
  return useContext(LocaleContext);
}
