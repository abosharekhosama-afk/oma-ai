import { canonicalizeUrl } from './canonical-url';
import { isCatalogLikePath, isLowValueCrawlPath, isProductLikePathname } from './crawl-seeds';
import { isProductDetailUrl } from './product-detection';

/**
 * Smart complete scanning primitives: a prioritised, deduplicating frontier,
 * coverage accounting, differential comparison and adaptive render settling.
 * The crawl runs until the frontier empties (subject to safety bounds in
 * scan-bounds), never until an arbitrary small page count.
 */

export type CrawlPriorityTier = 0 | 1 | 2 | 3 | 4;

const PRICING_PATTERN = /\/(pricing|plans|price|prices|الأسعار|الاسعار|باقات)(\/|$)/iu;
const ABOUT_CONTACT_PATTERN =
  /\/(about|about-us|contact|contact-us|team|company|من-نحن|اتصل|تواصل)(\/|$)/iu;
const ARCHIVE_PATTERN = /\/(blog|news|press|archive|tag|tags|author|page\/\d+)(\/|$)/iu;

/** Lower tier crawls first: product/service/pricing, category, about/contact, other, archive. */
export function crawlPriorityTier(url: string): CrawlPriorityTier {
  let path = '/';
  try {
    path = new URL(url).pathname;
  } catch {
    return 3;
  }
  if (path === '/') return 2;
  if (isProductDetailUrl(url) || PRICING_PATTERN.test(path)) return 0;
  if (isCatalogLikePath(path) || isProductLikePathname(path)) return 1;
  if (ABOUT_CONTACT_PATTERN.test(path)) return 2;
  if (isLowValueCrawlPath(path) || ARCHIVE_PATTERN.test(path)) return 4;
  return 3;
}

/**
 * Dedupe key stronger than canonicalizeUrl: www/apex and http/https collapse,
 * tracking params/fragments/trailing slash already handled by canonicalizeUrl.
 */
export function frontierKey(url: string): string {
  const canonical = canonicalizeUrl(url);
  const parsed = new URL(canonical);
  parsed.protocol = 'https:';
  parsed.hostname = parsed.hostname.replace(/^www\./i, '');
  return parsed.toString();
}

export type FrontierEntry = { url: string; depth: number; tier: CrawlPriorityTier };

export type FrontierSnapshot = {
  entries: FrontierEntry[];
  seenKeys: string[];
  discovered: number;
  deduped: number;
};

/** Bucketed priority frontier with canonical dedupe and resume snapshots. */
export class CrawlFrontier {
  private buckets: FrontierEntry[][] = [[], [], [], [], []];
  private seen = new Set<string>();
  discovered = 0;
  deduped = 0;

  /** Returns true when the URL was newly queued. */
  push(url: string, depth: number): boolean {
    let key: string;
    try {
      key = frontierKey(url);
    } catch {
      return false;
    }
    this.discovered += 1;
    if (this.seen.has(key)) {
      this.deduped += 1;
      return false;
    }
    this.seen.add(key);
    const tier = crawlPriorityTier(url);
    this.buckets[tier]!.push({ url, depth, tier });
    return true;
  }

  /** Re-queue a URL already counted (rate-limit retry) without dedupe accounting. */
  requeue(entry: FrontierEntry): void {
    this.buckets[entry.tier]!.push(entry);
  }

  shift(): FrontierEntry | undefined {
    for (const bucket of this.buckets) {
      if (bucket.length > 0) return bucket.shift();
    }
    return undefined;
  }

  /** Next entries in crawl order without removing them (bounded prefetch). */
  peek(limit: number): FrontierEntry[] {
    const out: FrontierEntry[] = [];
    for (const bucket of this.buckets) {
      for (const entry of bucket) {
        out.push(entry);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /** True when inventory already contains product-detail URLs. */
  hasProductDetailUrl(): boolean {
    return this.buckets.some((bucket) => bucket.some((entry) => isProductDetailUrl(entry.url)));
  }

  get size(): number {
    return this.buckets.reduce((n, b) => n + b.length, 0);
  }

  has(url: string): boolean {
    try {
      return this.seen.has(frontierKey(url));
    } catch {
      return false;
    }
  }

  /** Mark URLs as already visited (checkpoint resume) without queueing them. */
  markSeen(urls: Iterable<string>): void {
    for (const url of urls) {
      try {
        this.seen.add(frontierKey(url));
      } catch {
        // skip malformed
      }
    }
  }

  snapshot(): FrontierSnapshot {
    return {
      entries: this.buckets.flat(),
      seenKeys: [...this.seen],
      discovered: this.discovered,
      deduped: this.deduped,
    };
  }

  static restore(snapshot: FrontierSnapshot): CrawlFrontier {
    const frontier = new CrawlFrontier();
    frontier.seen = new Set(snapshot.seenKeys);
    frontier.discovered = snapshot.discovered;
    frontier.deduped = snapshot.deduped;
    for (const entry of snapshot.entries) {
      frontier.buckets[entry.tier]!.push(entry);
    }
    return frontier;
  }
}

export type ScanCoverageReport = {
  discovered: number;
  scanned: number;
  unchanged: number;
  failed: number;
  deduped: number;
  skipped_robots: number;
  skipped_other: number;
  /** scanned + unchanged — the single "pages fetched" figure everywhere. */
  fetched: number;
  /** skipped_robots + skipped_other. */
  skipped: number;
  /** fetched + failed + skipped — reconciles with discoveredPage row count. */
  total_accounted: number;
  remaining: number;
  /** (scanned + unchanged) / discovered, 0–100, one decimal. */
  coverage_percent: number;
  /** Everything accounted for (incl. failed/robots) / discovered. */
  accounted_percent: number;
  complete: boolean;
};

export function computeScanCoverage(input: {
  discovered: number;
  scanned: number;
  unchanged?: number;
  failed: number;
  deduped: number;
  skippedRobots: number;
  skippedOther?: number;
  remaining: number;
}): ScanCoverageReport {
  const unchanged = input.unchanged ?? 0;
  const skippedOther = input.skippedOther ?? 0;
  const unique = Math.max(0, input.discovered - input.deduped);
  const pct = (n: number) =>
    unique === 0 ? 100 : Math.min(100, Math.round((n / unique) * 1000) / 10);
  const accounted = input.scanned + unchanged + input.failed + input.skippedRobots + skippedOther;
  return {
    discovered: unique,
    scanned: input.scanned,
    unchanged,
    failed: input.failed,
    deduped: input.deduped,
    skipped_robots: input.skippedRobots,
    skipped_other: skippedOther,
    fetched: input.scanned + unchanged,
    skipped: input.skippedRobots + skippedOther,
    total_accounted: accounted,
    remaining: input.remaining,
    coverage_percent: pct(input.scanned + unchanged),
    accounted_percent: pct(accounted),
    complete: input.remaining === 0,
  };
}

export type DifferentialResult = {
  changed: string[];
  added: string[];
  removed: string[];
  unchanged: string[];
};

/** Compare canonical URL → content hash maps between two scans. */
export function diffPageHashes(
  previous: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
): DifferentialResult {
  const changed: string[] = [];
  const added: string[] = [];
  const unchanged: string[] = [];
  for (const [url, hash] of current) {
    const before = previous.get(url);
    if (before === undefined) added.push(url);
    else if (before === hash) unchanged.push(url);
    else changed.push(url);
  }
  const removed = [...previous.keys()].filter((url) => !current.has(url));
  return { changed, added, removed, unchanged };
}

/**
 * Static HTML already carries enough structured data that a JS render would
 * add nothing: JSON-LD/microdata product or a rich extracted field set.
 */
export function staticDataSufficient(input: {
  html: string;
  productCount: number;
  productMediaCount?: number;
  knownFieldCount?: number;
}): boolean {
  const hasStructuredProduct =
    /"@type"\s*:\s*"(Product|Service|Offer)"/i.test(input.html) ||
    /itemtype=["'][^"']*schema\.org\/(Product|Service)/i.test(input.html);
  if (hasStructuredProduct && input.productCount > 0) return true;
  if (input.productCount > 0 && (input.productMediaCount ?? 0) > 0) return true;
  if ((input.knownFieldCount ?? 0) >= 6 && input.html.length > 20_000) return true;
  return false;
}

export type SettleSample = { atMs: number; contentLength: number; textLength: number };

/**
 * Adaptive settle: content is stable when the last two samples (spanning at
 * least minStableMs) differ by less than 0.5% in both HTML and text length.
 */
export function contentHasSettled(
  samples: readonly SettleSample[],
  options: { minStableMs?: number } = {},
): boolean {
  if (samples.length < 2) return false;
  const minStableMs = options.minStableMs ?? 600;
  const last = samples[samples.length - 1]!;
  const prev = samples[samples.length - 2]!;
  if (last.atMs - prev.atMs < minStableMs) return false;
  const drift = (a: number, b: number) => (b === 0 ? (a === 0 ? 0 : 1) : Math.abs(a - b) / b);
  return (
    drift(last.contentLength, prev.contentLength) < 0.005 &&
    drift(last.textLength, prev.textLength) < 0.005
  );
}

/**
 * Bump whenever extraction/render behaviour changes in a way that can find
 * data an older scan missed (menu cards, JS-shell rendering, adoption).
 * Copy-forward of unchanged pages is only valid within the same version:
 * a page copied from an older extractor was never re-examined by the new
 * one, so rescans would report "unchanged" forever with the old gaps.
 */
export const SCAN_EXTRACTOR_VERSION = 5;

export function extractorVersionFromCoverage(coverage: unknown): number | null {
  if (!coverage || typeof coverage !== 'object') return null;
  const v = (coverage as { extractor_version?: unknown }).extractor_version;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function canCopyForwardUnchangedPage(previousExtractorVersion: number | null): boolean {
  return previousExtractorVersion !== null && previousExtractorVersion >= SCAN_EXTRACTOR_VERSION;
}
