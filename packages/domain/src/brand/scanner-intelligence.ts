import { parse as parseHtml, type HTMLElement } from 'node-html-parser';
import {
  SOURCE_CONFIDENCE,
  normalizeAvailability,
  normalizeCurrency,
  normalizePriceAmount,
  productNameKey,
  type ExtractedProduct,
  type ProductExtractionSource,
} from './product-values';

/**
 * Scanner intelligence, written in-house for OMA.
 *
 * Design references only (see docs/THIRD_PARTY_NOTICES.md): Crawl4AI and
 * Trafilatura (Apache-2.0), Crawlee, Scrapy (BSD), Cheerio (MIT).
 * Firecrawl is AGPL-3.0 — product/idea reference only, no code copied.
 *
 * Boundaries that never change here: no browser rendering by default, no
 * bot-wall/CAPTCHA bypass, no stealth/fingerprint evasion, robots and
 * politeness are honoured by callers, same-origin public data only, and
 * every network fetch stays behind the SSRF-guarded connector.
 */

export type ExtractionStrategy =
  | 'STRUCTURED_DATA'
  | 'EMBEDDED_STATE'
  | 'JSON_API'
  | 'GRAPHQL'
  | 'FEED'
  | 'SEMANTIC_DOM'
  | 'CLEAN_TEXT'
  | 'AI_SUGGESTION';

export const STRATEGY_CONFIDENCE: Record<ExtractionStrategy, number> = {
  STRUCTURED_DATA: 0.92,
  EMBEDDED_STATE: 0.84,
  JSON_API: 0.88,
  GRAPHQL: 0.88,
  FEED: 0.82,
  SEMANTIC_DOM: 0.7,
  CLEAN_TEXT: 0.55,
  AI_SUGGESTION: 0.45,
};

export function strategyForProductSource(
  source: ProductExtractionSource | undefined,
): ExtractionStrategy {
  switch (source) {
    case 'PLATFORM_API':
    case 'JSON_API':
      return 'JSON_API';
    case 'JSON_LD':
    case 'MICRODATA':
      return 'STRUCTURED_DATA';
    case 'HYDRATION_JSON':
    case 'EMBEDDED_STATE':
      return 'EMBEDDED_STATE';
    case 'OPEN_GRAPH':
      return 'STRUCTURED_DATA';
    default:
      return 'SEMANTIC_DOM';
  }
}

// ---------------------------------------------------------------------------
// 1. Multi-strategy field merge: best evidence wins, nothing is discarded.
// ---------------------------------------------------------------------------

export type FieldCandidate = {
  field: string;
  value: unknown;
  strategy: ExtractionStrategy;
  confidence: number;
  evidence?: string;
};

export type MergedField = {
  field: string;
  value: unknown;
  strategy: ExtractionStrategy;
  confidence: number;
  /** Every candidate that supported or contested the winner. */
  evidence: Array<{ strategy: ExtractionStrategy; confidence: number; value: unknown }>;
  conflict: boolean;
};

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export function mergeFieldCandidates(candidates: FieldCandidate[]): MergedField[] {
  const byField = new Map<string, FieldCandidate[]>();
  for (const candidate of candidates) {
    if (candidate.value == null || candidate.value === '') continue;
    const list = byField.get(candidate.field) ?? [];
    list.push({
      ...candidate,
      confidence: Math.max(0, Math.min(1, candidate.confidence)),
    });
    byField.set(candidate.field, list);
  }
  const merged: MergedField[] = [];
  for (const [field, list] of byField) {
    const ranked = [...list].sort(
      (a, b) =>
        b.confidence - a.confidence ||
        STRATEGY_CONFIDENCE[b.strategy] - STRATEGY_CONFIDENCE[a.strategy],
    );
    const winner = ranked[0]!;
    const agreeing = ranked.filter((c) => sameValue(c.value, winner.value));
    const conflict = ranked.some((c) => !sameValue(c.value, winner.value));
    // Independent agreement raises confidence a little; conflict lowers it.
    const bonus = Math.min(0.05, 0.02 * Math.max(0, agreeing.length - 1));
    merged.push({
      field,
      value: winner.value,
      strategy: winner.strategy,
      confidence: Math.max(0, Math.min(1, winner.confidence + bonus - (conflict ? 0.05 : 0))),
      evidence: ranked.map((c) => ({
        strategy: c.strategy,
        confidence: c.confidence,
        value: c.value,
      })),
      conflict,
    });
  }
  return merged.sort((a, b) => a.field.localeCompare(b.field));
}

const PRODUCT_FIELDS = [
  'name',
  'description',
  'category',
  'skuPublic',
  'priceAmount',
  'priceCurrency',
  'compareAtPrice',
  'availability',
  'sourceUrl',
  'platformId',
  'variantCount',
] as const;

export type ProductFieldEvidence = Record<
  string,
  { strategy: ExtractionStrategy; confidence: number; conflict: boolean }
>;

function productIdentity(product: ExtractedProduct): string {
  if (product.platformId) return `pid:${product.platformId.toLowerCase()}`;
  if (product.skuPublic) return `sku:${product.skuPublic.trim().toLowerCase()}`;
  return `name:${product.kind}:${productNameKey(product.name)}`;
}

/**
 * Merge the same product seen by several strategies field by field.
 * The highest-confidence value wins per field; media/attributes union;
 * per-field evidence is returned alongside so the UI can show source and
 * confidence instead of a single opaque number.
 */
export function mergeProductStrategies(products: ExtractedProduct[]): Array<{
  product: ExtractedProduct;
  fieldEvidence: ProductFieldEvidence;
}> {
  const groups = new Map<string, ExtractedProduct[]>();
  for (const product of products) {
    const key = productIdentity(product);
    const list = groups.get(key) ?? [];
    list.push(product);
    groups.set(key, list);
  }
  const results: Array<{ product: ExtractedProduct; fieldEvidence: ProductFieldEvidence }> = [];
  for (const group of groups.values()) {
    const candidates: FieldCandidate[] = [];
    for (const product of group) {
      const strategy = strategyForProductSource(product.extractionSource);
      const base =
        product.confidence ??
        (product.extractionSource ? SOURCE_CONFIDENCE[product.extractionSource] : 0.6);
      for (const field of PRODUCT_FIELDS) {
        const value = product[field];
        if (value == null || value === '') continue;
        candidates.push({ field, value, strategy, confidence: base });
      }
    }
    const mergedFields = mergeFieldCandidates(candidates);
    const fieldEvidence: ProductFieldEvidence = {};
    const product: ExtractedProduct = { kind: group[0]!.kind, name: group[0]!.name };
    for (const merged of mergedFields) {
      (product as Record<string, unknown>)[merged.field] = merged.value;
      fieldEvidence[merged.field] = {
        strategy: merged.strategy,
        confidence: merged.confidence,
        conflict: merged.conflict,
      };
    }
    const mediaByUrl = new Map<string, NonNullable<ExtractedProduct['media']>[number]>();
    for (const item of group) {
      for (const media of item.media ?? []) mediaByUrl.set(media.url, media);
    }
    if (mediaByUrl.size) product.media = [...mediaByUrl.values()];
    const attributes = new Map<string, { label: string; value: string }>();
    for (const item of group) {
      for (const attr of item.attributes ?? []) {
        attributes.set(attr.label.toLowerCase(), attr);
      }
    }
    if (attributes.size) product.attributes = [...attributes.values()].slice(0, 20);
    const labels = [...new Set(group.flatMap((p) => p.merchandisingLabels ?? []))];
    if (labels.length) product.merchandisingLabels = labels.slice(0, 12);
    const best = [...group].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]!;
    product.extractionSource = best.extractionSource;
    const confidences = Object.values(fieldEvidence).map((e) => e.confidence);
    product.confidence = confidences.length
      ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 100) / 100
      : best.confidence;
    results.push({ product, fieldEvidence });
  }
  return results;
}

// ---------------------------------------------------------------------------
// 2. Clean main-content Markdown (Trafilatura/Readability pattern, in-house).
// ---------------------------------------------------------------------------

const CHROME_SELECTOR =
  'script,style,noscript,template,nav,header,footer,aside,form,button,iframe,svg';
const CHROME_CLASS =
  /(^|[\s_-])(nav|menu|header|footer|sidebar|breadcrumb|cookie|popup|modal|newsletter|social-share|share-buttons|advert|ads|promo-banner|related-posts)([\s_-]|$)/i;

function cleanInline(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function inlineMarkdown(el: HTMLElement, base: string): string {
  let out = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) {
      out += node.text;
      continue;
    }
    const child = node as HTMLElement;
    const tag = child.tagName?.toLowerCase() ?? '';
    if (tag === 'br') out += '\n';
    else if (tag === 'a') {
      const href = absolute(child.getAttribute('href'), base);
      const label = cleanInline(child.text);
      out += href && label ? `[${label}](${href})` : label;
    } else if (tag === 'img') {
      const src = absolute(child.getAttribute('src'), base);
      if (src) out += `![${cleanInline(child.getAttribute('alt') ?? '')}](${src})`;
    } else if (tag === 'strong' || tag === 'b') out += `**${inlineMarkdown(child, base)}**`;
    else if (tag === 'em' || tag === 'i') out += `*${inlineMarkdown(child, base)}*`;
    else if (tag === 'code') out += `\`${cleanInline(child.text)}\``;
    else out += inlineMarkdown(child, base);
  }
  return out.replace(/[ \t]+/g, ' ');
}

function blockMarkdown(el: HTMLElement, base: string, depth: number): string[] {
  const lines: string[] = [];
  for (const child of el.childNodes) {
    if (child.nodeType === 3) {
      const text = cleanInline(child.text);
      if (text) lines.push(text);
      continue;
    }
    const node = child as HTMLElement;
    const tag = node.tagName?.toLowerCase() ?? '';
    if (/^h[1-6]$/.test(tag)) {
      const text = cleanInline(node.text);
      if (text) lines.push(`${'#'.repeat(Number(tag[1]))} ${text}`);
    } else if (tag === 'p' || tag === 'blockquote') {
      const text = cleanInline(inlineMarkdown(node, base));
      if (text) lines.push(tag === 'blockquote' ? `> ${text}` : text);
    } else if (tag === 'ul' || tag === 'ol') {
      const items = node.querySelectorAll(':scope > li');
      items.forEach((li, index) => {
        const text = cleanInline(inlineMarkdown(li, base));
        if (text) lines.push(`${tag === 'ol' ? `${index + 1}.` : '-'} ${text}`);
      });
    } else if (tag === 'table') {
      const rows = node
        .querySelectorAll('tr')
        .map((row) =>
          row.querySelectorAll('th,td').map((cell) => cleanInline(cell.text).replace(/\|/g, '\\|')),
        );
      const usable = rows.filter((row) => row.some(Boolean));
      if (usable.length) {
        const width = Math.max(...usable.map((r) => r.length));
        const pad = (row: string[]) =>
          `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
        lines.push(pad(usable[0]!));
        lines.push(`| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
        for (const row of usable.slice(1)) lines.push(pad(row));
      }
    } else if (tag === 'img') {
      const src = absolute(node.getAttribute('src'), base);
      if (src) lines.push(`![${cleanInline(node.getAttribute('alt') ?? '')}](${src})`);
    } else if (tag === 'pre') {
      const text = node.text.trim();
      if (text) lines.push('```\n' + text.slice(0, 4000) + '\n```');
    } else if (depth < 8) {
      lines.push(...blockMarkdown(node, base, depth + 1));
    }
  }
  return lines;
}

export type CleanMarkdown = {
  markdown: string;
  text: string;
  wordCount: number;
  /** Share of page text kept after chrome removal (0..1). */
  keptRatio: number;
};

export function htmlToCleanMarkdown(
  pageUrl: string,
  html: string,
  maxChars = 20_000,
): CleanMarkdown {
  const root = parseHtml(html, { lowerCaseTagName: true });
  const totalText = cleanInline(root.text).length;
  for (const el of root.querySelectorAll(CHROME_SELECTOR)) el.remove();
  for (const el of root.querySelectorAll('[class],[id]')) {
    const tokens = `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`;
    if (CHROME_CLASS.test(tokens) && cleanInline(el.text).length < 1200) el.remove();
  }
  // Pick the densest main/article candidate; fall back to body.
  const candidates = root.querySelectorAll('main,article,[role="main"]');
  let main: HTMLElement | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const text = cleanInline(candidate.text);
    const linkText = candidate
      .querySelectorAll('a')
      .reduce((n, a) => n + cleanInline(a.text).length, 0);
    const score = text.length - linkText * 1.5;
    if (score > bestScore) {
      bestScore = score;
      main = candidate;
    }
  }
  const scope = main ?? root.querySelector('body') ?? root;
  const title = cleanInline(root.querySelector('title')?.text ?? '');
  const lines = blockMarkdown(scope, pageUrl, 0).filter(Boolean);
  if (title && !lines[0]?.startsWith('# ')) lines.unshift(`# ${title}`);
  let markdown = lines
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (markdown.length > maxChars) markdown = markdown.slice(0, maxChars).trimEnd();
  const text = cleanInline(
    markdown
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[#>*`|-]/g, ' '),
  );
  return {
    markdown,
    text,
    wordCount: text ? text.split(/\s+/).length : 0,
    keptRatio: totalText ? Math.min(1, text.length / totalText) : 0,
  };
}

// ---------------------------------------------------------------------------
// 3. Respectful request queue policy (Crawlee pattern, in-house).
// ---------------------------------------------------------------------------

export type QueueCheckpoint = {
  pending: Array<{ url: string; depth: number; attempts: number }>;
  done: string[];
  concurrency: number;
  politenessMs: number;
  // Cookie values are deliberately excluded: checkpoints must not persist
  // session material.
};

export class ScannerRequestQueue {
  private pending: Array<{ url: string; depth: number; attempts: number }> = [];
  private seen = new Set<string>();
  private doneSet = new Set<string>();
  concurrency: number;
  politenessMs: number;
  private readonly minPolitenessMs: number;
  private readonly maxConcurrency: number;
  private cookies = new Map<string, Map<string, string>>();

  constructor(options: { politenessMs?: number; maxConcurrency?: number } = {}) {
    this.minPolitenessMs = Math.max(0, options.politenessMs ?? 500);
    this.politenessMs = this.minPolitenessMs;
    this.maxConcurrency = Math.max(1, Math.min(4, options.maxConcurrency ?? 2));
    this.concurrency = 1;
  }

  enqueue(url: string, depth = 0): boolean {
    if (this.seen.has(url) || this.doneSet.has(url)) return false;
    this.seen.add(url);
    this.pending.push({ url, depth, attempts: 0 });
    return true;
  }

  next(): { url: string; depth: number; attempts: number } | null {
    return this.pending.shift() ?? null;
  }

  get size(): number {
    return this.pending.length;
  }

  /**
   * Retry decision with respectful exponential backoff. Retry-After always
   * wins; 403/401 (bot wall / auth) are never retried — no bypass attempts.
   */
  retryDelayMs(input: {
    status: number;
    attempt: number;
    retryAfterSeconds?: number | null;
  }): number | null {
    if (input.status === 401 || input.status === 403 || input.status === 404) return null;
    if (input.attempt >= 3) return null;
    if (input.status !== 429 && input.status !== 503 && input.status < 500) return null;
    const backoff = Math.min(30_000, 1000 * 2 ** input.attempt);
    const retryAfter = (input.retryAfterSeconds ?? 0) * 1000;
    return Math.max(backoff, Math.min(retryAfter, 120_000), this.politenessMs);
  }

  requeue(item: { url: string; depth: number; attempts: number }): void {
    this.pending.push({ ...item, attempts: item.attempts + 1 });
  }

  /** Adapt to server pressure: slow down on 429/503/5xx, recover slowly. */
  observeResponse(status: number, latencyMs: number): void {
    if (status === 429 || status === 503) {
      this.concurrency = 1;
      this.politenessMs = Math.min(30_000, Math.max(this.politenessMs * 2, 2000));
      return;
    }
    if (status >= 500) {
      this.concurrency = 1;
      this.politenessMs = Math.min(15_000, this.politenessMs * 1.5);
      return;
    }
    if (status < 400 && latencyMs < 1500) {
      this.concurrency = Math.min(this.maxConcurrency, this.concurrency + 0.25);
      this.politenessMs = Math.max(this.minPolitenessMs, this.politenessMs * 0.9);
    }
  }

  /** Same-origin session cookies only; never sent cross-origin, no stealth. */
  storeCookies(url: string, setCookieHeaders: string[]): void {
    const origin = new URL(url).origin;
    const jar = this.cookies.get(origin) ?? new Map<string, string>();
    for (const header of setCookieHeaders) {
      const [pair] = header.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      // Never keep credential-like cookies from a public scan.
      if (/auth|token|session|password/i.test(name)) continue;
      jar.set(name, pair.slice(eq + 1).trim());
    }
    this.cookies.set(origin, jar);
  }

  cookieHeader(url: string): string | null {
    const jar = this.cookies.get(new URL(url).origin);
    if (!jar?.size) return null;
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  markDone(url: string): void {
    this.doneSet.add(url);
  }

  checkpoint(): QueueCheckpoint {
    return {
      pending: [...this.pending],
      done: [...this.doneSet],
      concurrency: this.concurrency,
      politenessMs: this.politenessMs,
    };
  }

  static restore(checkpoint: QueueCheckpoint): ScannerRequestQueue {
    const queue = new ScannerRequestQueue({ politenessMs: checkpoint.politenessMs });
    queue.pending = [...checkpoint.pending];
    queue.doneSet = new Set(checkpoint.done);
    queue.seen = new Set([...checkpoint.done, ...checkpoint.pending.map((item) => item.url)]);
    queue.concurrency = checkpoint.concurrency;
    queue.politenessMs = checkpoint.politenessMs;
    return queue;
  }
}

// ---------------------------------------------------------------------------
// 4. Deeper browserless discovery: feeds, hreflang, GraphQL, sitemap media.
// ---------------------------------------------------------------------------

export type PageAlternates = {
  canonical: string | null;
  feeds: Array<{ url: string; type: 'rss' | 'atom' | 'json' }>;
  hreflang: Array<{ lang: string; url: string }>;
  alternates: Array<{ rel: string; url: string; media?: string }>;
};

export function discoverPageAlternates(pageUrl: string, html: string): PageAlternates {
  const root = parseHtml(html, { lowerCaseTagName: true });
  const page = new URL(pageUrl);
  const result: PageAlternates = { canonical: null, feeds: [], hreflang: [], alternates: [] };
  for (const link of root.querySelectorAll('link[href]')) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase();
    const href = absolute(link.getAttribute('href'), pageUrl);
    if (!href) continue;
    const type = (link.getAttribute('type') ?? '').toLowerCase();
    if (rel.includes('canonical')) result.canonical = href;
    if (rel.includes('alternate')) {
      const hreflang = link.getAttribute('hreflang');
      if (hreflang) result.hreflang.push({ lang: hreflang, url: href });
      else if (type.includes('rss')) result.feeds.push({ url: href, type: 'rss' });
      else if (type.includes('atom')) result.feeds.push({ url: href, type: 'atom' });
      else if (type.includes('json')) result.feeds.push({ url: href, type: 'json' });
      else {
        result.alternates.push({
          rel,
          url: href,
          media: link.getAttribute('media') ?? undefined,
        });
      }
    }
  }
  // Conventional same-origin feed paths linked from anchors.
  for (const anchor of root.querySelectorAll('a[href]')) {
    const href = absolute(anchor.getAttribute('href'), pageUrl);
    if (!href || new URL(href).origin !== page.origin) continue;
    if (/\/(feed|rss|atom)(\.xml)?\/?$/i.test(new URL(href).pathname)) {
      if (!result.feeds.some((f) => f.url === href)) {
        result.feeds.push({ url: href, type: /atom/i.test(href) ? 'atom' : 'rss' });
      }
    }
  }
  return result;
}

export type FeedEntry = {
  title: string;
  url: string | null;
  publishedAt: string | null;
  summary: string | null;
};

function xmlText(block: string, tags: string[]): string | null {
  for (const tag of tags) {
    const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
    if (match) {
      const text = match[1]!
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) return text;
    }
  }
  return null;
}

export function parseFeedXml(xml: string, baseUrl: string, cap = 100): FeedEntry[] {
  const entries: FeedEntry[] = [];
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  for (const block of blocks.slice(0, cap)) {
    const title = xmlText(block, ['title']) ?? '';
    if (!title) continue;
    const linkText = xmlText(block, ['link']);
    const linkHref = /<link[^>]+href=["']([^"']+)["']/i.exec(block)?.[1];
    entries.push({
      title,
      url: absolute(linkText ?? linkHref, baseUrl),
      publishedAt: xmlText(block, ['pubDate', 'published', 'updated', 'dc:date']),
      summary: xmlText(block, ['description', 'summary', 'content:encoded'])?.slice(0, 500) ?? null,
    });
  }
  return entries;
}

export type SitemapExtensions = {
  images: number;
  videos: number;
  alternates: Array<{ lang: string; url: string }>;
};

export function parseSitemapExtensions(xml: string): SitemapExtensions {
  const alternates: Array<{ lang: string; url: string }> = [];
  for (const match of xml.matchAll(
    /<xhtml:link[^>]+hreflang=["']([^"']+)["'][^>]+href=["']([^"']+)["']/gi,
  )) {
    alternates.push({ lang: match[1]!, url: match[2]!.replace(/&amp;/g, '&') });
  }
  return {
    images: (xml.match(/<image:image[\s>]/gi) ?? []).length,
    videos: (xml.match(/<video:video[\s>]/gi) ?? []).length,
    alternates: alternates.slice(0, 200),
  };
}

/** Read-only GraphQL only: mutations/subscriptions are refused outright. */
export function isReadOnlyGraphqlQuery(query: string): boolean {
  const stripped = query.replace(/#[^\n]*/g, '').trim();
  if (!stripped) return false;
  if (/\b(mutation|subscription)\b/i.test(stripped)) return false;
  return stripped.startsWith('{') || /^query\b/i.test(stripped);
}

export type GraphqlDiscovery = {
  endpoints: string[];
  /** Public GET URLs already carrying a read-only query (safe to fetch). */
  readableGetUrls: string[];
  rejectedCrossOrigin: number;
  rejectedMutations: number;
};

export function discoverGraphql(pageUrl: string, text: string): GraphqlDiscovery {
  const page = new URL(pageUrl);
  const endpoints = new Set<string>();
  const readableGetUrls = new Set<string>();
  let rejectedCrossOrigin = 0;
  let rejectedMutations = 0;
  for (const match of text.matchAll(
    /["'`](https?:\/\/[^"'`\s]+|\/[^"'`\s]*graphql[^"'`\s]*)["'`]/gi,
  )) {
    const raw = match[1]!;
    let url: URL;
    try {
      url = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (!/graphql/i.test(url.pathname)) continue;
    if (url.origin !== page.origin) {
      rejectedCrossOrigin += 1;
      continue;
    }
    const query = url.searchParams.get('query');
    if (query) {
      if (isReadOnlyGraphqlQuery(query) && query.length <= 4000) {
        readableGetUrls.add(url.toString());
      } else {
        rejectedMutations += 1;
      }
    } else {
      url.search = '';
      endpoints.add(url.toString());
    }
  }
  return {
    endpoints: [...endpoints].slice(0, 8),
    readableGetUrls: [...readableGetUrls].slice(0, 8),
    rejectedCrossOrigin,
    rejectedMutations,
  };
}

// ---------------------------------------------------------------------------
// 5. Schema-guided extraction with strict validation.
// ---------------------------------------------------------------------------

export type SchemaKind = 'PRODUCT' | 'SERVICE' | 'MENU_ITEM' | 'ARTICLE' | 'EVENT';

export type SchemaItem = {
  kind: SchemaKind;
  name: string;
  description?: string;
  url?: string;
  priceAmount?: string;
  priceCurrency?: string;
  availability?: string;
  startDate?: string;
  author?: string;
  strategy: ExtractionStrategy;
  confidence: number;
  missingFields: string[];
};

const SCHEMA_REQUIRED: Record<SchemaKind, string[]> = {
  PRODUCT: ['name', 'priceAmount', 'priceCurrency'],
  SERVICE: ['name', 'description'],
  MENU_ITEM: ['name', 'priceAmount'],
  ARTICLE: ['name', 'url'],
  EVENT: ['name', 'startDate'],
};

function schemaKind(type: string): SchemaKind | null {
  const t = type.toLowerCase();
  if (t.includes('product')) return 'PRODUCT';
  if (t.includes('menuitem')) return 'MENU_ITEM';
  if (t.includes('service')) return 'SERVICE';
  if (t.includes('article') || t.includes('blogposting') || t.includes('newsarticle'))
    return 'ARTICLE';
  if (t.includes('event')) return 'EVENT';
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) return firstString(value[0]);
  const record = asRecord(value);
  return record ? firstString(record.name ?? record.url) : undefined;
}

function validateSchemaItem(item: Omit<SchemaItem, 'missingFields' | 'confidence'>): SchemaItem {
  const missingFields = SCHEMA_REQUIRED[item.kind].filter(
    (field) => !(item as Record<string, unknown>)[field],
  );
  const completeness = 1 - missingFields.length / Math.max(1, SCHEMA_REQUIRED[item.kind].length);
  return {
    ...item,
    missingFields,
    confidence:
      Math.round(STRATEGY_CONFIDENCE[item.strategy] * (0.6 + 0.4 * completeness) * 100) / 100,
  };
}

export function extractSchemaItems(pageUrl: string, html: string): SchemaItem[] {
  const root = parseHtml(html, { lowerCaseTagName: true });
  const items: SchemaItem[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    const node = asRecord(value);
    if (!node) return;
    if (node['@graph']) visit(node['@graph']);
    const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
    for (const rawType of types) {
      const kind = typeof rawType === 'string' ? schemaKind(rawType) : null;
      if (!kind) continue;
      const name = firstString(node.name ?? node.headline);
      if (!name) continue;
      const offers = asRecord(Array.isArray(node.offers) ? node.offers[0] : node.offers);
      items.push(
        validateSchemaItem({
          kind,
          name,
          description: firstString(node.description)?.slice(0, 1000),
          url: absolute(firstString(node.url), pageUrl) ?? undefined,
          priceAmount: normalizePriceAmount(offers?.price ?? node.price),
          priceCurrency: normalizeCurrency(
            typeof offers?.priceCurrency === 'string' ? offers.priceCurrency : undefined,
          ),
          availability: normalizeAvailability(
            typeof offers?.availability === 'string' ? offers.availability : undefined,
          ),
          startDate: firstString(node.startDate),
          author: firstString(node.author),
          strategy: 'STRUCTURED_DATA',
        }),
      );
    }
    for (const key of ['hasMenuItem', 'itemListElement', 'hasOfferCatalog']) {
      if (node[key]) visit(node[key]);
    }
  };
  for (const script of root.querySelectorAll('script')) {
    if (!(script.getAttribute('type') ?? '').toLowerCase().includes('ld+json')) continue;
    try {
      visit(JSON.parse(script.text || script.innerHTML || ''));
    } catch {
      // invalid JSON-LD is reported via missing schema, never guessed
    }
  }
  // Microdata fallback (itemscope/itemprop), same validation.
  for (const scope of root.querySelectorAll('[itemscope]')) {
    const type = scope.getAttribute('itemtype') ?? '';
    const kind = schemaKind(type.split('/').pop() ?? '');
    if (!kind) continue;
    const prop = (name: string) =>
      scope.querySelector(`[itemprop="${name}"]`)?.getAttribute('content') ??
      scope.querySelector(`[itemprop="${name}"]`)?.text?.trim() ??
      undefined;
    const name = prop('name');
    if (!name || items.some((i) => i.name === name && i.kind === kind)) continue;
    items.push(
      validateSchemaItem({
        kind,
        name,
        description: prop('description')?.slice(0, 1000),
        url: absolute(prop('url'), pageUrl) ?? undefined,
        priceAmount: normalizePriceAmount(prop('price')),
        priceCurrency: normalizeCurrency(prop('priceCurrency')),
        availability: normalizeAvailability(prop('availability')),
        startDate: prop('startDate'),
        strategy: 'STRUCTURED_DATA',
      }),
    );
  }
  return items.slice(0, 500);
}

export type AiSchemaResult = {
  items: SchemaItem[];
  aiUsed: boolean;
  aiErrorCode: 'NOT_CONFIGURED' | 'PROVIDER_ERROR' | null;
  rejectedInvented: number;
};

/**
 * Optional AI enrichment: suggestions are accepted only when every value is
 * literally present in the source text (no invention), at low confidence,
 * and provider failure returns the deterministic result untouched.
 */
export async function enrichSchemaWithAi(input: {
  deterministic: SchemaItem[];
  sourceText: string;
  provider?: (sourceText: string) => Promise<Array<Partial<SchemaItem> & { name: string }>>;
}): Promise<AiSchemaResult> {
  if (!input.provider) {
    return {
      items: input.deterministic,
      aiUsed: false,
      aiErrorCode: 'NOT_CONFIGURED',
      rejectedInvented: 0,
    };
  }
  let suggestions: Array<Partial<SchemaItem> & { name: string }>;
  try {
    suggestions = await input.provider(input.sourceText.slice(0, 12_000));
  } catch {
    return {
      items: input.deterministic,
      aiUsed: false,
      aiErrorCode: 'PROVIDER_ERROR',
      rejectedInvented: 0,
    };
  }
  const haystack = input.sourceText.toLowerCase().replace(/\s+/g, ' ');
  const present = (value: unknown) =>
    value == null ||
    (typeof value === 'string' &&
      haystack.includes(value.toLowerCase().replace(/\s+/g, ' ').trim()));
  let rejectedInvented = 0;
  const accepted: SchemaItem[] = [];
  for (const suggestion of suggestions.slice(0, 50)) {
    const values = [suggestion.name, suggestion.description, suggestion.priceAmount];
    if (!suggestion.kind || !values.every(present)) {
      rejectedInvented += 1;
      continue;
    }
    if (input.deterministic.some((i) => i.name === suggestion.name)) continue;
    accepted.push(
      validateSchemaItem({
        kind: suggestion.kind,
        name: suggestion.name,
        description: suggestion.description,
        priceAmount: normalizePriceAmount(suggestion.priceAmount),
        priceCurrency: normalizeCurrency(suggestion.priceCurrency),
        availability: normalizeAvailability(suggestion.availability),
        strategy: 'AI_SUGGESTION',
      }),
    );
  }
  return {
    items: [...input.deterministic, ...accepted],
    aiUsed: true,
    aiErrorCode: null,
    rejectedInvented,
  };
}

// ---------------------------------------------------------------------------
// 6. Quality: semantic dedupe, change events, not-extracted report.
// ---------------------------------------------------------------------------

function tokenSet(name: string): Set<string> {
  return new Set(
    productNameKey(name)
      .split(' ')
      .filter((t) => t.length > 1),
  );
}

export function semanticDuplicateGroups(
  products: ExtractedProduct[],
  threshold = 0.85,
): Array<{ names: string[]; similarity: number }> {
  const groups: Array<{ names: string[]; similarity: number }> = [];
  const used = new Set<number>();
  for (let i = 0; i < products.length; i += 1) {
    if (used.has(i)) continue;
    const a = tokenSet(products[i]!.name);
    const names = [products[i]!.name];
    let best = 0;
    for (let j = i + 1; j < products.length; j += 1) {
      if (products[i]!.kind !== products[j]!.kind) continue;
      if (
        products[i]!.skuPublic &&
        products[j]!.skuPublic &&
        products[i]!.skuPublic !== products[j]!.skuPublic
      ) {
        continue;
      }
      const b = tokenSet(products[j]!.name);
      const intersection = [...a].filter((t) => b.has(t)).length;
      const union = new Set([...a, ...b]).size;
      const similarity = union ? intersection / union : 0;
      if (
        similarity >= threshold &&
        productNameKey(products[i]!.name) !== productNameKey(products[j]!.name)
      ) {
        names.push(products[j]!.name);
        used.add(j);
        best = Math.max(best, similarity);
      }
    }
    if (names.length > 1) groups.push({ names, similarity: Math.round(best * 100) / 100 });
  }
  return groups;
}

export type ProductChangeEvent = {
  identity: string;
  name: string;
  type: 'PRICE_CHANGED' | 'AVAILABILITY_CHANGED' | 'ADDED' | 'REMOVED';
  before?: string | null;
  after?: string | null;
};

export function productChangeEvents(
  previous: ExtractedProduct[],
  current: ExtractedProduct[],
): ProductChangeEvent[] {
  const prev = new Map(previous.map((p) => [productIdentity(p), p]));
  const curr = new Map(current.map((p) => [productIdentity(p), p]));
  const events: ProductChangeEvent[] = [];
  for (const [identity, product] of curr) {
    const before = prev.get(identity);
    if (!before) {
      events.push({ identity, name: product.name, type: 'ADDED' });
      continue;
    }
    const beforePrice = before.priceAmount
      ? `${before.priceAmount} ${before.priceCurrency ?? ''}`.trim()
      : null;
    const afterPrice = product.priceAmount
      ? `${product.priceAmount} ${product.priceCurrency ?? ''}`.trim()
      : null;
    if (beforePrice !== afterPrice) {
      events.push({
        identity,
        name: product.name,
        type: 'PRICE_CHANGED',
        before: beforePrice,
        after: afterPrice,
      });
    }
    if ((before.availability ?? null) !== (product.availability ?? null)) {
      events.push({
        identity,
        name: product.name,
        type: 'AVAILABILITY_CHANGED',
        before: before.availability ?? null,
        after: product.availability ?? null,
      });
    }
  }
  for (const [identity, product] of prev) {
    if (!curr.has(identity)) events.push({ identity, name: product.name, type: 'REMOVED' });
  }
  return events.slice(0, 500);
}

export type ExtractionQualityReport = {
  products: number;
  averageConfidence: number;
  strategyCounts: Record<string, number>;
  /** Why fields were not extracted, counted — nothing vanishes silently. */
  notExtractedReasons: Record<string, number>;
  semanticDuplicateGroups: number;
};

/**
 * Confidence weighted by every strategy actually used (products, schema
 * items and clean-text pages), so a scan with 76 clean-text pages and no
 * products reports the clean-text confidence instead of a misleading 0.
 */
export function strategyConfidenceAverage(strategyCounts: Record<string, number>): number {
  let weighted = 0;
  let total = 0;
  for (const [strategy, count] of Object.entries(strategyCounts)) {
    const confidence = STRATEGY_CONFIDENCE[strategy as ExtractionStrategy];
    if (confidence == null || !Number.isFinite(count) || count <= 0) continue;
    weighted += confidence * count;
    total += count;
  }
  return total ? Math.round((weighted / total) * 100) / 100 : 0;
}

export function extractionQualityReport(
  products: ExtractedProduct[],
  pageStrategyCounts?: Record<string, number>,
): ExtractionQualityReport {
  const strategyCounts: Record<string, number> = {};
  const notExtractedReasons: Record<string, number> = {};
  let confidenceSum = 0;
  for (const product of products) {
    const strategy = strategyForProductSource(product.extractionSource);
    strategyCounts[strategy] = (strategyCounts[strategy] ?? 0) + 1;
    confidenceSum += product.confidence ?? STRATEGY_CONFIDENCE[strategy];
    if (!product.priceAmount)
      notExtractedReasons.price_missing = (notExtractedReasons.price_missing ?? 0) + 1;
    if (product.priceAmount && !product.priceCurrency)
      notExtractedReasons.currency_missing = (notExtractedReasons.currency_missing ?? 0) + 1;
    if (!product.description)
      notExtractedReasons.description_missing = (notExtractedReasons.description_missing ?? 0) + 1;
    if (!product.category)
      notExtractedReasons.category_missing = (notExtractedReasons.category_missing ?? 0) + 1;
    if (!product.media?.length)
      notExtractedReasons.media_missing = (notExtractedReasons.media_missing ?? 0) + 1;
    if (!product.availability)
      notExtractedReasons.availability_missing =
        (notExtractedReasons.availability_missing ?? 0) + 1;
  }
  // Page-level strategies (clean text, schema) count toward confidence even
  // when no product was extracted; product confidence stays field-derived.
  // Page counts already include product strategies, so subtract those units
  // to avoid counting every product twice.
  const nonProductCounts: Record<string, number> = {};
  for (const [strategy, count] of Object.entries(pageStrategyCounts ?? {})) {
    const rest = count - (strategyCounts[strategy] ?? 0);
    if (rest > 0) nonProductCounts[strategy] = rest;
  }
  const pageConfidence = strategyConfidenceAverage(nonProductCounts);
  const pageTotal = Object.values(nonProductCounts).reduce((n, c) => n + c, 0);
  return {
    products: products.length,
    averageConfidence:
      products.length && pageTotal
        ? Math.round(
            ((confidenceSum + pageConfidence * pageTotal) / (products.length + pageTotal)) * 100,
          ) / 100
        : products.length
          ? Math.round((confidenceSum / products.length) * 100) / 100
          : pageConfidence,
    strategyCounts,
    notExtractedReasons,
    semanticDuplicateGroups: semanticDuplicateGroups(products).length,
  };
}

// ---------------------------------------------------------------------------
// Page-level bundle used by the worker for every fetched page.
// ---------------------------------------------------------------------------

export type PageIntelligence = {
  markdown: CleanMarkdown;
  alternates: PageAlternates;
  graphql: GraphqlDiscovery;
  schemaItems: SchemaItem[];
  strategyCounts: Record<string, number>;
};

export function analyzePageIntelligence(
  pageUrl: string,
  html: string,
  products: ExtractedProduct[],
): PageIntelligence {
  const strategyCounts: Record<string, number> = {};
  for (const product of products) {
    const strategy = strategyForProductSource(product.extractionSource);
    strategyCounts[strategy] = (strategyCounts[strategy] ?? 0) + 1;
  }
  const schemaItems = extractSchemaItems(pageUrl, html);
  if (schemaItems.length) {
    strategyCounts.STRUCTURED_DATA = (strategyCounts.STRUCTURED_DATA ?? 0) + schemaItems.length;
  }
  const markdown = htmlToCleanMarkdown(pageUrl, html);
  // Clean text is a real extraction strategy: count each page it produced
  // readable content for, or coverage shows "— · 0%" beside clean pages.
  if (markdown.wordCount > 0) {
    strategyCounts.CLEAN_TEXT = (strategyCounts.CLEAN_TEXT ?? 0) + 1;
  }
  const alternates = discoverPageAlternates(pageUrl, html);
  if (alternates.feeds.length) {
    strategyCounts.FEED = (strategyCounts.FEED ?? 0) + alternates.feeds.length;
  }
  return {
    markdown,
    alternates,
    graphql: discoverGraphql(pageUrl, html),
    schemaItems,
    strategyCounts,
  };
}
