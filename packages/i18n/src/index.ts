import en from '../messages/en.json';
import ar from '../messages/ar.json';
import type { Catalog, Locale } from './core';

export { resolveDir, resolveLocale, type Catalog, type Locale } from './core';

const catalogs: Record<Locale, Catalog> = { en, ar };

export function t(locale: Locale, key: string): string {
  return catalogs[locale][key] ?? catalogs.en[key] ?? key;
}

/**
 * The full catalog for one locale (English filled in for missing keys). The web root layout
 * hands this to the browser so the client bundle never ships both locales.
 */
const merged: Partial<Record<Locale, Catalog>> = { en: catalogs.en };

export function getCatalog(locale: Locale): Catalog {
  return (merged[locale] ??= { ...catalogs.en, ...catalogs[locale] });
}

/** Server/Node build: catalogs are bundled, so registering is a no-op. See `./client.ts`. */
export function registerCatalog(_locale: Locale, _messages: Catalog): void {}
