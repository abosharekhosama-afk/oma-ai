/**
 * Safety bounds for smart complete scanning. The crawl runs until the
 * frontier empties; these are loop/abuse protection and politeness limits,
 * not a content budget. All env-tunable.
 */

/** Absolute page ceiling per scan (loop protection only). Default 10,000. */
export function scanMaxPagesCap(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BRAND_SCAN_MAX_PAGES_CAP ?? '10000');
  if (!Number.isFinite(n) || n < 20) return 10000;
  return Math.min(Math.floor(n), 50000);
}

/**
 * Pages allowed for one scan. No explicit request and no BRAND_MAX_PAGES
 * means the full ceiling — the whole site, not a 50-page sample.
 */
export function clampScanMaxPages(
  requested: number | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const cap = scanMaxPagesCap(env);
  const base = requested ?? (env.BRAND_MAX_PAGES ? Number(env.BRAND_MAX_PAGES) : cap);
  if (!Number.isFinite(base) || base < 1) return cap;
  return Math.min(Math.floor(base), cap);
}

/** Wall-clock budget per scan in seconds. Default 30 min, ceiling 2 h. */
export function clampScanMaxDurationSeconds(
  requested: number | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const capRaw = Number(env.BRAND_SCAN_MAX_DURATION_CAP_SECONDS ?? '7200');
  const cap = Number.isFinite(capRaw) && capRaw >= 60 ? Math.min(Math.floor(capRaw), 14400) : 7200;
  const base =
    requested ?? (env.BRAND_MAX_DURATION_SECONDS ? Number(env.BRAND_MAX_DURATION_SECONDS) : 1800);
  if (!Number.isFinite(base) || base < 10) return Math.min(1800, cap);
  return Math.min(Math.floor(base), cap);
}

/** Politeness: max page requests per second to one site. Default 2. */
export function scanRequestsPerSecond(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BRAND_SCAN_REQUESTS_PER_SECOND ?? '2');
  if (!Number.isFinite(n) || n <= 0) return 2;
  return Math.min(Math.max(n, 0.2), 10);
}

/** Sitemap documents followed during inventory. Default 200. */
export function scanMaxSitemapDocuments(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BRAND_MAX_SITEMAP_DOCUMENTS ?? '200');
  if (!Number.isFinite(n) || n < 1) return 200;
  return Math.min(Math.floor(n), 2000);
}
