import { createHash } from 'node:crypto';
import { getCatalog, type Locale } from '@oma/i18n';

/**
 * Cacheable i18n catalog (perf): instead of serializing ~4,800 messages into
 * every HTML document, the root layout loads `/api/i18n/<locale>.js?v=<hash>`
 * before hydration. The hash changes only when messages change, so browsers
 * and CDNs cache it immutably across pages and visits.
 */
const cache = new Map<Locale, { hash: string; body: string }>();

export function i18nCatalogScript(locale: Locale): { hash: string; body: string } {
  const hit = cache.get(locale);
  if (hit) return hit;
  const messages = getCatalog(locale);
  const json = JSON.stringify(messages);
  const hash = createHash('sha256').update(json).digest('hex').slice(0, 16);
  const body = `window.__OMA_CATALOG__=${JSON.stringify({ locale, messages })};`;
  const entry = { hash, body };
  cache.set(locale, entry);
  return entry;
}

export function i18nCatalogUrl(locale: Locale): string {
  return `/api/i18n/${locale}.js?v=${i18nCatalogScript(locale).hash}`;
}
