/**
 * Browser build of `@oma/i18n` (the web app aliases `@oma/i18n` to this file for client
 * bundles only). It ships no message JSON: the root layout passes the active locale's catalog
 * from the server and registers it before any client component renders. Before this the
 * client bundle carried both catalogs (~550 KB raw / ~134 KB gzip) on every page.
 */
import type { Catalog, Locale } from './core';

export { resolveDir, resolveLocale, type Catalog, type Locale } from './core';

const catalogs: Partial<Record<Locale, Catalog>> = {};

export function registerCatalog(locale: Locale, messages: Catalog): void {
  catalogs[locale] = messages;
}

export function t(locale: Locale, key: string): string {
  return catalogs[locale]?.[key] ?? catalogs.en?.[key] ?? key;
}

/** Only available on the server; the browser receives the catalog from the root layout. */
export function getCatalog(locale: Locale): Catalog {
  return catalogs[locale] ?? {};
}
