'use client';

import { createContext, useContext } from 'react';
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
export function I18nCatalog({ locale, messages }: { locale: Locale; messages: Catalog }) {
  registerCatalog(locale, messages);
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
