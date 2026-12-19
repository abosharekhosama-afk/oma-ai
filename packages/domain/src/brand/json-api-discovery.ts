import { parse as parseHtml } from 'node-html-parser';
import { extractProductsFromJsonDocument } from './hydration-json-extract';
import type { ExtractedProduct } from './product-values';

/**
 * Browserless JSON-API discovery: catalog/menu endpoints the site itself
 * references in its HTML or JS bundles, fetched same-origin as plain JSON.
 * No auth, no cookies, no bot-wall bypass — public endpoints only, bounded.
 */

export const JSON_API_MAX_ENDPOINTS_PER_SCAN = 8;
export const JSON_API_MAX_BUNDLES_PER_SCAN = 3;
export const JSON_API_MAX_BYTES = 2_000_000;

const CATALOG_WORDS =
  /(menu|product|catalog|categories|category|items|dishes|drinks|food|offerings|services|storefront|shop)/i;
const AUTH_PARAM =
  /^(token|access_token|api_key|apikey|key|secret|auth|signature|session|password)$/i;
// Quoted strings that look like paths/URLs inside HTML or bundle text.
const QUOTED_PATH =
  /["'`](\/(?:[A-Za-z0-9\-._~!$&'()*+,;=:@%/]+)(?:\?[A-Za-z0-9\-._~!$&()*+,;=:@%/?]*)?)["'`]/g;
const ABSOLUTE_URL = /["'`](https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)["'`]/g;

function isCandidatePath(pathname: string): boolean {
  if (/\.(js|css|png|jpe?g|gif|svg|webp|ico|woff2?|map|xml|html?)$/i.test(pathname)) return false;
  const isApi = /\/api(\/|$)/i.test(pathname) || /\.json$/i.test(pathname);
  if (!isApi) return false;
  return CATALOG_WORDS.test(pathname);
}

function toCandidate(raw: string, pageUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(raw, pageUrl);
  } catch {
    return null;
  }
  const page = new URL(pageUrl);
  // Same origin only — never chase third-party APIs found in bundles.
  if (url.origin !== page.origin) return null;
  if (!isCandidatePath(url.pathname)) return null;
  for (const param of url.searchParams.keys()) {
    if (AUTH_PARAM.test(param)) return null;
  }
  url.hash = '';
  return url.toString();
}

export type JsonApiDiscoveryStats = {
  endpoints: string[];
  /** fetch/axios/url-like string patterns examined in the text. */
  patternsSeen: number;
  rejectedCrossOrigin: number;
  rejectedNonCatalog: number;
};

const FETCH_CALL = /\b(?:fetch|axios(?:\.\w+)?|\$\.getJSON|\.get|\.request)\s*\(/g;
const RELATIVE_PATH = /["'`](\.?\/?(?:api|v\d+)\/[A-Za-z0-9\-._~!$&()*+,;=:@%/?]+)["'`]/g;
const TEMPLATE_LITERAL = /`([^`]{1,300})`/g;
const CONCAT_PAIR = /["'`]([^"'`]{1,200})["'`]\s*\+\s*["'`]([^"'`]{1,200})["'`]/g;

/** Normalise a template literal: drop ${...} segments, keep static path. */
function templateToPath(raw: string): string | null {
  if (!raw.includes('${')) return raw;
  const parts = raw.split(/\$\{[^}]*\}/);
  // `${base}/api/menu/items` -> /api/menu/items (same-origin fetch only).
  const joined = parts.join('/');
  const apiAt = joined.search(/\/api\//i);
  if (apiAt > 0) return joined.slice(apiAt);
  // `/api/menu/${id}/items` -> /api/menu (static prefix before placeholder).
  const prefix = parts[0] ?? '';
  return prefix.startsWith('/') ? prefix.replace(/\/+$/, '') || null : null;
}

/**
 * Same-origin catalog/menu JSON endpoints referenced in text (HTML or bundle
 * JS), including template literals, relative api/ paths and string
 * concatenation joins. Cross-origin candidates are counted, never chased.
 */
export function discoverJsonApiEndpointsWithStats(
  pageUrl: string,
  text: string,
  cap = 24,
): JsonApiDiscoveryStats {
  const found = new Map<string, number>();
  let patternsSeen = 0;
  let rejectedCrossOrigin = 0;
  let rejectedNonCatalog = 0;
  const page = new URL(pageUrl);
  const consider = (raw: string) => {
    patternsSeen += 1;
    let url: URL;
    try {
      url = new URL(raw, pageUrl);
    } catch {
      rejectedNonCatalog += 1;
      return;
    }
    if (url.origin !== page.origin) {
      rejectedCrossOrigin += 1;
      return;
    }
    const candidate = toCandidate(raw, pageUrl);
    if (!candidate) {
      rejectedNonCatalog += 1;
      return;
    }
    const score = /menu|product|catalog/i.test(candidate) ? 2 : 1;
    found.set(candidate, Math.max(found.get(candidate) ?? 0, score));
  };
  for (const _m of text.matchAll(FETCH_CALL)) patternsSeen += 1;
  for (const match of text.matchAll(QUOTED_PATH)) consider(match[1]!);
  for (const match of text.matchAll(ABSOLUTE_URL)) consider(match[1]!);
  for (const match of text.matchAll(RELATIVE_PATH)) {
    const raw = match[1]!;
    consider(raw.startsWith('/') || raw.startsWith('.') ? raw : `/${raw}`);
  }
  for (const match of text.matchAll(TEMPLATE_LITERAL)) {
    const path = templateToPath(match[1]!);
    if (path && (path.includes('/api') || path.endsWith('.json'))) consider(path);
  }
  for (const match of text.matchAll(CONCAT_PAIR)) {
    const joined = `${match[1]}${match[2]}`;
    if (joined.includes('/api') || joined.endsWith('.json')) consider(joined);
  }
  const endpoints = [...found.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, cap)
    .map(([url]) => url);
  return { endpoints, patternsSeen, rejectedCrossOrigin, rejectedNonCatalog };
}

export function discoverJsonApiEndpoints(pageUrl: string, text: string, cap = 24): string[] {
  return discoverJsonApiEndpointsWithStats(pageUrl, text, cap).endpoints;
}

/** Same-origin script bundle URLs referenced by a page (for endpoint mining). */
export function discoverScriptBundleUrls(pageUrl: string, html: string, cap = 12): string[] {
  const root = parseHtml(html, { lowerCaseTagName: true });
  const page = new URL(pageUrl);
  const urls: string[] = [];
  for (const script of root.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src');
    if (!src) continue;
    try {
      const url = new URL(src, pageUrl);
      if (url.origin !== page.origin) continue;
      if (!/\.m?js($|\?)/i.test(url.pathname + url.search)) continue;
      const text = url.toString();
      if (!urls.includes(text)) urls.push(text);
    } catch {
      // skip malformed src
    }
    if (urls.length >= cap) break;
  }
  return urls;
}

export type JsonApiFetchResult = {
  status: number;
  contentType: string | null;
  body: string;
  finalUrl: string;
};

export type JsonApiStats = {
  endpointsDiscovered: number;
  endpointsTried: number;
  endpointsFailed: number;
  bundlesFetched: number;
  products: ExtractedProduct[];
  failures: { url: string; reason: string }[];
};

/**
 * Fetch discovered endpoints (bounded, caller supplies politeness/robots/SSRF
 * via the injected fetch + robots check) and extract products from JSON.
 */
export async function fetchJsonApiProducts(input: {
  pageUrl: string;
  endpoints: string[];
  fetchJson: (url: string) => Promise<JsonApiFetchResult>;
  robotsAllows?: (url: string) => Promise<boolean>;
  maxEndpoints?: number;
  deadlineMs?: number;
}): Promise<JsonApiStats> {
  const stats: JsonApiStats = {
    endpointsDiscovered: input.endpoints.length,
    endpointsTried: 0,
    endpointsFailed: 0,
    bundlesFetched: 0,
    products: [],
    failures: [],
  };
  const cap = input.maxEndpoints ?? JSON_API_MAX_ENDPOINTS_PER_SCAN;
  for (const endpoint of input.endpoints.slice(0, cap)) {
    if (input.deadlineMs && Date.now() >= input.deadlineMs) break;
    if (input.robotsAllows && !(await input.robotsAllows(endpoint))) {
      stats.failures.push({ url: endpoint, reason: 'ROBOTS_DISALLOW' });
      continue;
    }
    stats.endpointsTried += 1;
    try {
      const fetched = await input.fetchJson(endpoint);
      const mime = fetched.contentType?.split(';')[0]?.trim().toLowerCase();
      if (fetched.status >= 400) {
        stats.endpointsFailed += 1;
        stats.failures.push({ url: endpoint, reason: `HTTP_${fetched.status}` });
        continue;
      }
      if (mime && !/json/.test(mime)) {
        stats.endpointsFailed += 1;
        stats.failures.push({ url: endpoint, reason: `CONTENT_TYPE_${mime}` });
        continue;
      }
      if (fetched.body.length > JSON_API_MAX_BYTES) {
        stats.endpointsFailed += 1;
        stats.failures.push({ url: endpoint, reason: 'RESPONSE_TOO_LARGE' });
        continue;
      }
      let document: unknown;
      try {
        document = JSON.parse(fetched.body) as unknown;
      } catch {
        stats.endpointsFailed += 1;
        stats.failures.push({ url: endpoint, reason: 'INVALID_JSON' });
        continue;
      }
      stats.products.push(
        ...extractProductsFromJsonDocument(fetched.finalUrl || endpoint, document, 'JSON_API'),
      );
    } catch (err) {
      stats.endpointsFailed += 1;
      stats.failures.push({
        url: endpoint,
        reason: err instanceof Error ? err.message.slice(0, 80) : 'FETCH_ERROR',
      });
    }
  }
  return stats;
}
