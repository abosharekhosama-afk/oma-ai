import { getPrisma, Prisma, upsertBrandProductSnapshot } from '@oma/db';
import {
  buildCatalogFieldValue,
  classifyJsRenderError,
  buildMarketingSeedUrls,
  buildSitemapSeedUrls,
  isMarketingSeedPathname,
  marketingSeedDeferThreshold,
  marketingSeedPathsEnabled,
  computeScanCoverage,
  CrawlFrontier,
  diffPageHashes,
  frontierKey,
  scanMaxSitemapDocuments,
  scanRequestsPerSecond,
  staticDataSufficient,
  SCAN_EXTRACTOR_VERSION,
  canCopyForwardUnchangedPage,
  decideJsRender,
  extractorVersionFromCoverage,
  looksLikeSpaShell,
  canonicalHash,
  canonicalizeUrl,
  contentHash,
  discoveryTierForField,
  extractPageContent,
  discoverJsonApiEndpointsWithStats,
  discoverScriptBundleUrls,
  fetchJsonApiProducts,
  JSON_API_MAX_BUNDLES_PER_SCAN,
  JSON_API_MAX_BYTES,
  inferCrawlStopReason,
  isBrandFixtureConnectorEnabled,
  isInCrawlScope,
  maxJsRenderPagesFromEnv,
  maxProductMediaFromEnv,
  newId,
  productDedupeKey,
  ProductCatalogAccumulator,
  productUrlKey,
  type ExtractedProduct,
  parseSitemapXml,
  resolveEffectiveJsRenderMode,
  resolveScanRenderEngine,
  scanEngineCoverageLabel,
  scanCatalogProgressPercent,
  scanCrawlProgressPercent,
  scanSitemapProgressPercent,
  SCAN_CANCELLED_MESSAGE,
  isScanCancelledError,
  shouldAdoptRenderedExtraction,
  productMediaUrlCount,
  productAttributesJson,
  ScannerRequestQueue,
  AdaptiveConcurrency,
  emptyScanPhaseStats,
  recordPhase,
  scanPageTimeoutMs,
  resolveScanStagePlan,
  plannedProgressPercent,
  emptyScanStages,
  type ScanStageSnapshot,
  extractionQualityReport,
  extractProductsFromJsonDocument,
  parseFeedXml,
  parseSitemapExtensions,
  productChangeEvents,
  type WebsiteConnectorPort,
} from '@oma/domain';
import {
  fetchRenderedPageHtml,
  lastBrowserInitError,
  RenderedPageFetchError,
} from './rendered-page-fetch';
import { syncProductScanMedia } from './catalog-product-media';
import { fetchPlatformCatalog } from './platform-catalog';
import { loadCrawlCheckpoint } from './crawl-checkpoint';

type CrawlConfig = {
  max_pages?: number;
  max_depth?: number;
  max_duration_seconds?: number;
};

function pagePath(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname || '/'}${parsed.search}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueCrawlUrl(frontier: CrawlFrontier, url: string, depth: number) {
  // Sitemap documents are inventory, not pages (fetching as HTML failed with
  // "Unexpected content type application/xml" on Starbucks child sitemaps).
  if (/\.xml(\.gz)?($|\?)/i.test(url)) return;
  frontier.push(url, depth);
}

export type CatalogScanStats = {
  platform: string | null;
  platformEvidence: string | null;
  platformProducts: number;
  platformError: string | null;
  productsPersisted: number;
  productsWithMedia: number;
  productMediaImported: number;
  productMediaSkipped: number;
  rejectedStoreLocations: number;
  incompleteProducts: number;
  incompleteReasons: Record<string, number>;
};

/**
 * Persists the merged catalog incrementally and attaches each product's
 * own media (link-only rows by default, downloads only when the workspace
 * enabled storing scan images).
 *
 * Live 2026-12-28 defects fixed here:
 * - media was skipped on every incremental persist and only synced in the
 *   final persist, so a stalled deep crawl left 0/370 images;
 * - every incremental persist re-upserted the WHOLE catalog sequentially
 *   (370 products x2 queries), starving the crawl and the heartbeat;
 * - a product whose identity strengthened mid-scan (url key -> platform
 *   id key) left its old row behind, inflating 324 catalog entries to
 *   370 DB rows. Stale-identity rows are now removed after each persist.
 */
async function persistCatalog(input: {
  tenantId: string;
  brandId: string;
  scanAttemptId: string;
  catalog: ProductCatalogAccumulator;
  pageIdByKey: Map<string, string>;
  skipMedia?: boolean;
  /** dedupeKey -> signature of what was already persisted this run. */
  persistedSignatures?: Map<string, string>;
  /** Heartbeat while a long persist runs, so the watchdog sees life. */
  onHeartbeat?: () => Promise<void>;
}): Promise<
  Pick<
    CatalogScanStats,
    'productsPersisted' | 'productsWithMedia' | 'productMediaImported' | 'productMediaSkipped'
  >
> {
  const prisma = getPrisma();
  const brandRow = await prisma.brandWorkspace.findFirst({
    where: { id: input.brandId, tenantId: input.tenantId },
    select: { name: true },
  });
  let productsWithMedia = 0;
  let productMediaImported = 0;
  let productMediaSkipped = 0;
  const entries = input.catalog.list();
  const currentKeys: string[] = [];
  const signatures = input.persistedSignatures ?? new Map<string, string>();
  const mediaTimeoutMs = Math.min(
    60_000,
    Math.max(2_000, Number(process.env.BRAND_SCAN_MEDIA_SYNC_TIMEOUT_MS ?? 15_000) || 15_000),
  );
  let processed = 0;
  const persistOne = async (entry: (typeof entries)[number]) => {
    const product: ExtractedProduct = entry.product;
    const dedupeKey = productDedupeKey(product);
    currentKeys.push(dedupeKey);
    const ownKey = productUrlKey(product.sourceUrl);
    const sourcePageId =
      (ownKey ? input.pageIdByKey.get(ownKey) : undefined) ??
      entry.pageUrls.map((u) => input.pageIdByKey.get(productUrlKey(u) ?? '')).find(Boolean) ??
      null;
    const data = {
      kind: product.kind,
      name: product.name,
      description: product.description ?? null,
      category: product.category ?? null,
      skuPublic: product.skuPublic ?? null,
      priceAmount: product.priceAmount ?? null,
      priceCurrency: product.priceCurrency ?? null,
      compareAtPrice: product.compareAtPrice ?? null,
      availability: product.availability ?? null,
      sourcePageId,
      sourceUrl: product.sourceUrl ?? null,
      platformId: product.platformId ?? null,
      variantCount: product.variantCount ?? null,
      attributesJson: productAttributesJson(product),
      extractionSource: product.extractionSource ?? null,
      confidence: product.confidence ?? null,
    };
    const mediaUrls = (product.media ?? []).map((m) => m.url);
    const signature = JSON.stringify([data, mediaUrls, input.skipMedia ? 'skip' : 'media']);
    if (signatures.get(dedupeKey) === signature) {
      if (mediaUrls.length > 0 && !input.skipMedia) productsWithMedia += 1;
      return;
    }
    const row = await prisma.discoveredProductService.upsert({
      where: { scanAttemptId_dedupeKey: { scanAttemptId: input.scanAttemptId, dedupeKey } },
      create: {
        id: newId(),
        tenantId: input.tenantId,
        brandId: input.brandId,
        scanAttemptId: input.scanAttemptId,
        dedupeKey,
        ...data,
      },
      update: data,
    });
    await upsertBrandProductSnapshot(prisma, {
      tenantId: input.tenantId,
      brandId: input.brandId,
      dedupeKey,
      kind: product.kind,
      name: product.name,
      snapshotId: row.id,
    }).catch((err: unknown) => {
      console.warn('[scan] brand product upsert failed', dedupeKey, err);
    });
    if (!input.skipMedia && product.media?.length && brandRow) {
      const synced = await Promise.race([
        syncProductScanMedia({
          tenantId: input.tenantId,
          brandId: input.brandId,
          brandName: brandRow.name,
          discoveredProductId: row.id,
          productName: product.name,
          media: product.media,
        }),
        new Promise<{ imported: number; linked: number; skipped: number; kept: number }>(
          (resolve) =>
            setTimeout(
              () =>
                resolve({ imported: 0, linked: 0, skipped: product.media?.length ?? 0, kept: 0 }),
              mediaTimeoutMs,
            ),
        ),
      ]);
      productMediaImported += synced.imported + synced.linked;
      productMediaSkipped += synced.skipped;
      if (synced.imported + synced.linked + synced.kept > 0) productsWithMedia += 1;
    }
    signatures.set(dedupeKey, signature);
  };
  // Bounded parallelism: sequential upserts of a 300+ catalog on a remote
  // DB took minutes and froze both crawl progress and heartbeat.
  const concurrency = 4;
  for (let i = 0; i < entries.length; i += concurrency) {
    await Promise.all(entries.slice(i, i + concurrency).map(persistOne));
    processed += Math.min(concurrency, entries.length - i);
    if (processed % 40 < concurrency) await input.onHeartbeat?.().catch(() => undefined);
  }
  // Remove rows whose identity was superseded mid-scan (url -> pid etc.)
  // or that merged away, so DB rows always equal catalog entries.
  if (currentKeys.length > 0) {
    await prisma.discoveredProductService
      .deleteMany({
        where: { scanAttemptId: input.scanAttemptId, dedupeKey: { notIn: currentKeys } },
      })
      .catch(() => undefined);
  }
  return {
    productsPersisted: entries.length,
    productsWithMedia,
    productMediaImported,
    productMediaSkipped,
  };
}

async function persistCatalogObservations(input: {
  tenantId: string;
  brandId: string;
  scanAttemptId: string;
}) {
  const rows = await getPrisma().discoveredProductService.findMany({
    where: {
      tenantId: input.tenantId,
      scanAttemptId: input.scanAttemptId,
    },
    orderBy: { name: 'asc' },
  });
  const catalog = buildCatalogFieldValue(rows);
  // Incremental catalog-first persistence calls this repeatedly: replace the
  // prior catalog observations instead of stacking duplicates.
  await getPrisma().extractedObservation.deleteMany({
    where: {
      tenantId: input.tenantId,
      scanAttemptId: input.scanAttemptId,
      fieldKey: { in: ['catalog.products', 'catalog.services'] },
    },
  });
  if (!catalog.products && !catalog.services) return;
  const productWithPage = rows.find((row) => row.kind === 'PRODUCT');
  const anchorEvidence = productWithPage?.sourcePageId
    ? await getPrisma().evidenceExcerpt.findFirst({
        where: {
          tenantId: input.tenantId,
          scanAttemptId: input.scanAttemptId,
          discoveredPageId: productWithPage.sourcePageId,
        },
      })
    : null;
  const evidenceId =
    anchorEvidence?.id ??
    (
      await getPrisma().evidenceExcerpt.findFirst({
        where: { tenantId: input.tenantId, scanAttemptId: input.scanAttemptId },
        orderBy: { fetchedAt: 'asc' },
      })
    )?.id;
  for (const fieldKey of ['catalog.products', 'catalog.services'] as const) {
    const value = fieldKey === 'catalog.products' ? catalog.products : catalog.services;
    if (!value) continue;
    await getPrisma().extractedObservation.create({
      data: {
        id: newId(),
        tenantId: input.tenantId,
        brandId: input.brandId,
        scanAttemptId: input.scanAttemptId,
        fieldKey,
        discoveryTier: discoveryTierForField(fieldKey) as never,
        valueJson: JSON.stringify(value),
        isUnknown: false,
        infoState: 'OBSERVED',
        confidence: 0.75,
        evidenceId: evidenceId ?? null,
      },
    });
  }
}

export type ScanExtractionProgress = {
  progressPercent: number;
  status?: 'CRAWLING' | 'EXTRACTING';
  pagesFetched?: number;
  pagesFailed?: number;
  pagesSkipped?: number;
  sitemapUrlsQueued?: number;
  sitemapDocumentsFetched?: number;
  frontierRemaining?: number;
  urlsDiscovered?: number;
  coveragePercent?: number;
  stages?: ScanStageSnapshot;
  failedPageSamples?: Array<{ url: string; reason: string }>;
  skippedPageSamples?: Array<{ url: string; reason: string }>;
  productsDiscovered?: number;
  plannedTotal?: number;
  hardDeadlineMs?: number;
  /** False for inventory/resume pulses: they must not refresh the stall heartbeat. */
  heartbeat?: boolean;
};

/**
 * Overall bound for one page attempt (queue wait + DNS + fetch + render).
 * A single poison page froze the deep crawl at 41 with no heartbeat and
 * resume re-hit the same URL; bounded attempts fail the page, checkpoint
 * it as FAILED, and the crawl moves on.
 */
async function withPageAttemptTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  const ms = Math.min(
    120_000,
    Math.max(15_000, Number(process.env.BRAND_SCAN_PAGE_ATTEMPT_TIMEOUT_MS ?? 60_000) || 60_000),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`page attempt timeout: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function ensureScanNotAborted(shouldAbort?: () => Promise<boolean>) {
  if (shouldAbort && (await shouldAbort())) {
    throw new Error(SCAN_CANCELLED_MESSAGE);
  }
}

export async function runExtractionForScan(input: {
  tenantId: string;
  brandId: string;
  scanAttemptId: string;
  startUrl: string;
  connector: WebsiteConnectorPort;
  config?: CrawlConfig;
  onProgress?: (patch: ScanExtractionProgress) => Promise<void>;
  shouldAbort?: () => Promise<boolean>;
  /** Original scan start; the hard deadline anchors here, never at resume. */
  scanStartedAtMs?: number;
  /** Called after catalog/products are persisted incrementally (fast stage). */
  onFastStageComplete?: (info: { products: number; platform: string | null }) => Promise<void>;
}) {
  const stagePlan = resolveScanStagePlan({
    startedAtMs: input.scanStartedAtMs ?? Date.now(),
    config: input.config,
    env: process.env,
  });
  const maxPages = stagePlan.deepMaxPages;
  const stages: ScanStageSnapshot = emptyScanStages();
  let plannedTotal = stagePlan.deepMaxPages;
  let fastStageDone = false;
  let lastIncrementalPersistAt = 0;
  let lastIncrementalCatalogSize = -1;
  const maxDepth = input.config?.max_depth ?? Number(process.env.BRAND_MAX_DEPTH ?? 10);
  const maxBytes = Number(process.env.BRAND_MAX_BYTES ?? 1_000_000);
  const maxSitemapDocuments = scanMaxSitemapDocuments(process.env);
  const sitemapUrlParseLimit = maxPages;
  let politenessIntervalMs = Math.round(1000 / scanRequestsPerSecond(process.env));

  const mediaCap = maxProductMediaFromEnv();
  const maxProducts = Math.max(1, Number(process.env.BRAND_MAX_PRODUCTS ?? 10000) || 10000);
  const catalog = new ProductCatalogAccumulator(maxProducts);
  const persistedSignatures = new Map<string, string>();
  const pageIdByKey = new Map<string, string>();
  let platformChecked = false;
  const catalogStats: CatalogScanStats = {
    platform: null,
    platformEvidence: null,
    platformProducts: 0,
    platformError: null,
    productsPersisted: 0,
    productsWithMedia: 0,
    productMediaImported: 0,
    productMediaSkipped: 0,
    rejectedStoreLocations: 0,
    incompleteProducts: 0,
    incompleteReasons: {},
  };

  const visited = new Set<string>();
  const seenCanonicalHashes = new Set<string>();
  const rateLimitRetries = new Map<string, number>();
  const frontier = new CrawlFrontier();
  enqueueCrawlUrl(frontier, canonicalizeUrl(input.startUrl), 0);
  const sitemapLastmod = new Map<string, string>();
  let pagesUnchanged = 0;
  let pagesSkippedRobots = 0;
  let inventoryUrls = 0;
  const currentPageHashes = new Map<string, string>();
  const fixtureCrawl = isBrandFixtureConnectorEnabled();
  let pagesFetched = 0;
  let pagesFailed = 0;
  let pagesSkipped = 0;

  const checkpoint = await loadCrawlCheckpoint(input.scanAttemptId);
  const resuming = checkpoint.priorPageCount > 0;
  if (resuming) {
    for (const hash of checkpoint.visited) visited.add(hash);
    frontier.markSeen(checkpoint.visitedUrls);
    pagesSkippedRobots = checkpoint.pagesSkippedRobots;
    pagesFetched = checkpoint.pagesFetched;
    pagesFailed = checkpoint.pagesFailed;
    pagesSkipped = checkpoint.pagesSkipped;
    platformChecked = checkpoint.platformChecked;
  }
  // Resume must restore the already-published catalog (with media URLs),
  // otherwise the accumulator restarts empty, counters regress, and the
  // next incremental persist would treat published rows as stale.
  if (resuming) {
    const priorRows = await getPrisma()
      .discoveredProductService.findMany({
        where: { scanAttemptId: input.scanAttemptId },
        take: maxProducts,
      })
      .catch(() => []);
    if (priorRows.length > 0) {
      const priorMedia = await getPrisma()
        .catalogProductMedia.findMany({
          where: {
            tenantId: input.tenantId,
            discoveredProductId: { in: priorRows.map((r: { id: string }) => r.id) },
            sourceUrl: { not: null },
          },
          select: { discoveredProductId: true, sourceUrl: true },
          orderBy: { sortOrder: 'asc' },
        })
        .catch(() => []);
      const mediaByRow = new Map<string, string[]>();
      for (const m of priorMedia) {
        if (!m.sourceUrl) continue;
        const list = mediaByRow.get(m.discoveredProductId) ?? [];
        list.push(m.sourceUrl);
        mediaByRow.set(m.discoveredProductId, list);
      }
      for (const row of priorRows) {
        catalog.add(
          {
            kind: row.kind as 'PRODUCT' | 'SERVICE',
            name: row.name,
            description: row.description ?? undefined,
            category: row.category ?? undefined,
            skuPublic: row.skuPublic ?? undefined,
            priceAmount: row.priceAmount ?? undefined,
            priceCurrency: row.priceCurrency ?? undefined,
            compareAtPrice: row.compareAtPrice ?? undefined,
            availability: row.availability ?? undefined,
            sourceUrl: row.sourceUrl ?? undefined,
            platformId: row.platformId ?? undefined,
            variantCount: row.variantCount ?? undefined,
            extractionSource: (row.extractionSource ?? undefined) as never,
            confidence: row.confidence ?? undefined,
            media: (mediaByRow.get(row.id) ?? []).map((url) => ({ url, kind: 'IMAGE' as const })),
          },
          row.sourceUrl ?? undefined,
        );
      }
      lastIncrementalCatalogSize = catalog.size;
    }
  }

  // Differential rescan: previous finished scan of this brand supplies page
  // hashes (changed/new/removed report) and copy-forward rows for pages whose
  // sitemap lastmod predates that scan (unchanged — no refetch needed).
  const previousScan = await getPrisma().scanAttempt.findFirst({
    where: {
      tenantId: input.tenantId,
      brandId: input.brandId,
      id: { not: input.scanAttemptId },
      finishedAt: { not: null },
    },
    orderBy: { finishedAt: 'desc' },
    select: { id: true, finishedAt: true, coverageJson: true },
  });
  let previousExtractorVersion: number | null = null;
  try {
    previousExtractorVersion = extractorVersionFromCoverage(
      previousScan?.coverageJson ? JSON.parse(previousScan.coverageJson) : null,
    );
  } catch {
    previousExtractorVersion = null;
  }
  const copyForwardAllowed = canCopyForwardUnchangedPage(previousExtractorVersion);
  let pagesRefetchedExtractorUpgrade = 0;
  const previousPageHashes = new Map<string, string>();
  const previousPageByKey = new Map<
    string,
    { id: string; title: string | null; classification: string }
  >();
  if (previousScan) {
    const [prevPages, prevEvidence] = await Promise.all([
      getPrisma().discoveredPage.findMany({
        where: { scanAttemptId: previousScan.id, fetchStatus: 'FETCHED' },
        select: { id: true, canonicalUrl: true, title: true, classification: true },
      }),
      getPrisma().evidenceExcerpt.findMany({
        where: { scanAttemptId: previousScan.id },
        select: { canonicalUrl: true, contentHash: true },
      }),
    ]);
    for (const page of prevPages) {
      try {
        previousPageByKey.set(frontierKey(page.canonicalUrl), {
          id: page.id,
          title: page.title,
          classification: page.classification,
        });
      } catch {
        // skip malformed stored URL
      }
    }
    for (const ev of prevEvidence) previousPageHashes.set(ev.canonicalUrl, ev.contentHash);
  }

  const durationSec = stagePlan.totalDurationSeconds;
  void durationSec;
  // Hard deadline anchored at the scan's original start. A resume or
  // force-requeue must never grant another full duration (live: >2h24m).
  const deadline = stagePlan.hardDeadlineMs;
  let pagesJsRendered = 0;
  let pagesJsRenderAttempted = 0;
  let pagesJsRenderFailed = 0;
  const jsRenderErrors: string[] = [];
  const jsRenderErrorDetails: string[] = [];
  let jsRenderLaunchDetail: string | null = null;
  const scanRenderEngine = resolveScanRenderEngine(process.env);
  const jsRenderMode = resolveEffectiveJsRenderMode(process.env);
  let jsRenderBudget = maxJsRenderPagesFromEnv();
  const jsRenderBudgetInitial = jsRenderBudget;
  const jsRenderDecisionReasons: Record<string, number> = {};
  let pagesJsRenderNotAdopted = 0;
  const failedPageSamples: Array<{ url: string; reason: string }> = [];
  const skippedPageSamples: Array<{ url: string; reason: string }> = [];
  const recordSkipped = (url: string, reason: string) => {
    if (skippedPageSamples.length < 48) skippedPageSamples.push({ url, reason });
  };
  const maxFailedSamples = 48;
  const maxFetchAttempts =
    maxPages + Math.max(0, Number(process.env.BRAND_SCANNER_MAX_FAILED_ATTEMPTS ?? '20') || 20);
  // Browserless JS-data path: same-origin JSON endpoints + script bundles
  // referenced by crawled pages, mined after the crawl when catalog is thin.
  const jsonApiEndpointSet = new Set<string>();
  let jsonApiPatternsSeen = 0;
  let jsonApiRejectedCrossOrigin = 0;
  const scriptBundleUrlSet = new Set<string>();
  const collectJsDataReferences = (pageUrl: string, html: string) => {
    if (jsonApiEndpointSet.size < 24) {
      const found = discoverJsonApiEndpointsWithStats(pageUrl, html);
      jsonApiPatternsSeen += found.patternsSeen;
      jsonApiRejectedCrossOrigin += found.rejectedCrossOrigin;
      for (const endpoint of found.endpoints) {
        jsonApiEndpointSet.add(endpoint);
        if (jsonApiEndpointSet.size >= 24) break;
      }
    }
    if (scriptBundleUrlSet.size < 12) {
      for (const bundle of discoverScriptBundleUrls(pageUrl, html)) {
        scriptBundleUrlSet.add(bundle);
        if (scriptBundleUrlSet.size >= 12) break;
      }
    }
  };
  // Scanner intelligence aggregates (strategies, markdown, feeds, schema).
  const requestQueue = new ScannerRequestQueue({ politenessMs: politenessIntervalMs });
  const phaseStats = emptyScanPhaseStats();
  const adaptive = new AdaptiveConcurrency({ min: 1, max: 3, initial: 2 });
  const pageTimeoutMs = scanPageTimeoutMs(process.env);
  const strategyCounts: Record<string, number> = {};
  const feedUrlSet = new Set<string>();
  const graphqlReadableSet = new Set<string>();
  const graphqlEndpointSet = new Set<string>();
  let hreflangAlternates = 0;
  let schemaItemsFound = 0;
  let schemaMissingFields = 0;
  let markdownPages = 0;
  let markdownWords = 0;
  let sitemapImages = 0;
  let sitemapVideos = 0;
  const collectPageIntelligence = (extracted: ReturnType<typeof extractPageContent>) => {
    const intel = extracted.intelligence;
    for (const [strategy, count] of Object.entries(intel.strategyCounts)) {
      strategyCounts[strategy] = (strategyCounts[strategy] ?? 0) + count;
    }
    for (const feed of intel.alternates.feeds) {
      if (feedUrlSet.size < 12) feedUrlSet.add(feed.url);
    }
    hreflangAlternates += intel.alternates.hreflang.length;
    schemaItemsFound += intel.schemaItems.length;
    schemaMissingFields += intel.schemaItems.reduce((n, i) => n + i.missingFields.length, 0);
    if (intel.markdown.wordCount > 0) {
      markdownPages += 1;
      markdownWords += intel.markdown.wordCount;
    }
    for (const url of intel.graphql.readableGetUrls) graphqlReadableSet.add(url);
    for (const url of intel.graphql.endpoints) graphqlEndpointSet.add(url);
  };
  let urlsFromSitemap = 0;
  let sitemapDocumentsFetchedTotal = 0;
  let urlsFromHomeBootstrap = 0;

  const recordJsRenderError = (code: string, detail?: string) => {
    if (code === 'PLAYWRIGHT_LAUNCH_FAILED') {
      const launchDetail = detail ?? lastBrowserInitError();
      if (launchDetail && !jsRenderLaunchDetail) {
        jsRenderLaunchDetail = launchDetail.slice(0, 500);
      }
    }
    if (!jsRenderErrors.includes(code) && jsRenderErrors.length < 8) {
      jsRenderErrors.push(code);
    }
    const line = detail ? `${code}: ${detail.slice(0, 180)}` : code;
    if (!jsRenderErrorDetails.includes(line) && jsRenderErrorDetails.length < 8) {
      jsRenderErrorDetails.push(line);
    }
  };

  const report = input.onProgress;
  const emitProgress = async (patch: ScanExtractionProgress) => {
    if (report) await report(patch);
  };

  if (resuming) {
    await emitProgress({
      progressPercent: scanCrawlProgressPercent(pagesFetched, maxPages),
      status: 'CRAWLING',
      pagesFetched,
      pagesFailed,
      pagesSkipped,
    });
  }

  const effectiveFastDeadlineMs = Math.min(
    stagePlan.hardDeadlineMs,
    Math.max(stagePlan.fastDeadlineMs, Date.now() + 120_000),
  );
  const accountedPages = () => pagesFetched + pagesFailed + pagesSkipped;
  const persistIncrementalCatalog = async () => {
    if (catalog.size === lastIncrementalCatalogSize) return;
    lastIncrementalCatalogSize = catalog.size;
    lastIncrementalPersistAt = Date.now();
    Object.assign(catalogStats, catalog.qualitySummary());
    const persisted = await persistCatalog({
      tenantId: input.tenantId,
      brandId: input.brandId,
      scanAttemptId: input.scanAttemptId,
      catalog,
      pageIdByKey,
      // Media syncs incrementally with the catalog (link-only by default):
      // deferring it to the final persist left stalled scans imageless.
      persistedSignatures,
      onHeartbeat: async () => {
        await emitProgress({
          progressPercent: plannedProgressPercent({
            accounted: accountedPages(),
            plannedTotal,
            stage: fastStageDone ? 'deep' : 'fast',
          }),
          status: 'CRAWLING',
          pagesFetched,
          pagesFailed,
          pagesSkipped,
          stages: { ...stages },
          productsDiscovered: catalog.size,
          plannedTotal,
          hardDeadlineMs: stagePlan.hardDeadlineMs,
        });
      },
    }).catch(() => null);
    if (persisted) Object.assign(catalogStats, persisted);
    await persistCatalogObservations({
      tenantId: input.tenantId,
      brandId: input.brandId,
      scanAttemptId: input.scanAttemptId,
    }).catch(() => undefined);
    stages.products = {
      state: catalog.size > 0 ? 'done' : 'partial',
      count: catalog.size,
      detail: catalog.size > 0 ? undefined : 'no_products_yet',
    };
  };
  const completeFastStage = async () => {
    if (fastStageDone) return;
    fastStageDone = true;
    await persistIncrementalCatalog();
    if (stages.catalog.state === 'pending' || stages.catalog.state === 'running') {
      stages.catalog = {
        state: catalogStats.platform || catalog.size > 0 ? 'done' : 'partial',
        count: catalogStats.platformProducts,
        detail: catalogStats.platform ?? catalogStats.platformError ?? 'no_platform_catalog',
      };
    }
    stages.profile = { state: 'running' };
    await input
      .onFastStageComplete?.({ products: catalog.size, platform: catalogStats.platform })
      .catch(() => undefined);
    stages.profile = { state: 'partial', detail: 'preliminary_from_fast_stage' };
    stages.deep = { state: 'running', count: plannedTotal };
    await emitProgress({
      progressPercent: plannedProgressPercent({
        accounted: accountedPages(),
        plannedTotal,
        stage: 'fast',
      }),
      status: 'CRAWLING',
      pagesFetched,
      pagesFailed,
      pagesSkipped,
      stages: { ...stages },
      failedPageSamples: [...failedPageSamples],
      skippedPageSamples: [...skippedPageSamples],
      productsDiscovered: catalog.size,
      plannedTotal,
      hardDeadlineMs: stagePlan.hardDeadlineMs,
    }).catch(() => undefined);
  };

  // ── Stage A: catalog first ──────────────────────────────────────────────
  // Platform/catalog probe + home evidence BEFORE sitemap inventory, so
  // products and a preliminary profile exist within minutes even when the
  // deep crawl later stalls or hits its hard deadline.
  if (!fixtureCrawl && !platformChecked && Date.now() < deadline) {
    stages.catalog = { state: 'running' };
    await emitProgress({
      progressPercent: plannedProgressPercent({ accounted: 0, plannedTotal, stage: 'catalog' }),
      status: 'CRAWLING',
      pagesFetched,
      pagesFailed,
      pagesSkipped,
      stages: { ...stages },
      plannedTotal,
      hardDeadlineMs: stagePlan.hardDeadlineMs,
    }).catch(() => undefined);
    try {
      await ensureScanNotAborted(input.shouldAbort);
      const homeUrl = canonicalizeUrl(input.startUrl);
      let homeHtml = '';
      let homeFinalUrl = homeUrl;
      try {
        const fetchedHome = await input.connector.fetchPublic({
          url: homeUrl,
          maxBytes,
          timeoutMs: pageTimeoutMs,
        });
        if (fetchedHome.status < 400) {
          homeHtml = fetchedHome.body;
          homeFinalUrl = fetchedHome.finalUrl;
          collectJsDataReferences(homeFinalUrl, homeHtml);
          const extractedHome = extractPageContent(homeFinalUrl, homeHtml);
          collectPageIntelligence(extractedHome);
          for (const product of extractedHome.products) catalog.add(product, homeFinalUrl);
          for (const link of extractedHome.links) {
            if (link.rel.includes('nofollow')) continue;
            try {
              const next = canonicalizeUrl(new URL(link.href, homeFinalUrl).toString());
              if (isInCrawlScope(input.startUrl, next)) enqueueCrawlUrl(frontier, next, 1);
            } catch {
              /* skip bad links */
            }
          }
          // Persist home evidence now so the preliminary profile has identity
          // fields; the deep loop skips this URL via the visited set.
          const homeHash = canonicalHash(homeUrl);
          if (!visited.has(homeHash)) {
            visited.add(homeHash);
            const pageId = newId();
            const created = await getPrisma()
              .discoveredPage.create({
                data: {
                  id: pageId,
                  tenantId: input.tenantId,
                  brandId: input.brandId,
                  scanAttemptId: input.scanAttemptId,
                  url: homeUrl,
                  canonicalUrl: canonicalizeUrl(homeFinalUrl),
                  canonicalHash: canonicalHash(canonicalizeUrl(homeFinalUrl)),
                  title: extractedHome.pageTitle,
                  httpStatus: fetchedHome.status,
                  contentType: fetchedHome.contentType,
                  classification: extractedHome.classification as never,
                  fetchStatus: 'FETCHED',
                },
              })
              .then(() => true)
              .catch(() => false);
            if (created) {
              pagesFetched += 1;
              const evidenceId = newId();
              await getPrisma()
                .evidenceExcerpt.create({
                  data: {
                    id: evidenceId,
                    tenantId: input.tenantId,
                    brandId: input.brandId,
                    scanAttemptId: input.scanAttemptId,
                    sourceUrl: homeUrl,
                    canonicalUrl: canonicalizeUrl(homeFinalUrl),
                    pageTitle: extractedHome.pageTitle,
                    excerptText: extractedHome.excerpt,
                    contentHash: contentHash(extractedHome.excerpt),
                    extractionMethod: 'HEURISTIC',
                    discoveredPageId: pageId,
                  },
                })
                .catch(() => undefined);
              if (extractedHome.fields.length > 0) {
                await getPrisma()
                  .extractedObservation.createMany({
                    data: extractedHome.fields.map((field) => ({
                      id: newId(),
                      tenantId: input.tenantId,
                      brandId: input.brandId,
                      scanAttemptId: input.scanAttemptId,
                      fieldKey: field.fieldKey,
                      discoveryTier: discoveryTierForField(field.fieldKey) as never,
                      valueJson: field.value === null ? null : JSON.stringify(field.value),
                      isUnknown: field.isUnknown,
                      infoState: 'OBSERVED' as const,
                      confidence: field.confidence,
                      evidenceId,
                    })),
                  })
                  .catch(() => undefined);
              }
            }
          }
        }
      } catch (err) {
        if (isScanCancelledError(err)) throw err;
        // Home fetch is best-effort; the catalog probe below still runs.
      }
      platformChecked = true;
      const platform = await fetchPlatformCatalog({
        startUrl: homeFinalUrl,
        homeHtml,
        connector: input.connector,
        deadline: effectiveFastDeadlineMs,
        maxProducts,
        mediaCap,
        productUrlEvidence: frontier.hasProductDetailUrl(),
        forceProbe: true,
        requestTimeoutMs: pageTimeoutMs,
      });
      catalogStats.platform = platform.detection?.platform ?? null;
      catalogStats.platformEvidence = platform.detection?.evidence ?? null;
      catalogStats.platformError = platform.error;
      catalogStats.platformProducts = Math.max(
        catalogStats.platformProducts,
        platform.products.length,
      );
      for (const product of platform.products) catalog.add(product);
      stages.catalog = {
        state: platform.products.length > 0 || platform.detection ? 'done' : 'partial',
        count: platform.products.length,
        detail: platform.detection?.platform ?? platform.error ?? 'no_platform_catalog',
      };
      await persistIncrementalCatalog();
      await completeFastStage();
    } catch (err) {
      if (isScanCancelledError(err)) throw err;
      stages.catalog = { state: 'failed', detail: 'catalog_probe_failed' };
      await completeFastStage().catch(() => undefined);
    }
  } else if (platformChecked) {
    stages.catalog = { state: 'done', detail: 'from_checkpoint' };
    await completeFastStage().catch(() => undefined);
  }

  const startHost = new URL(input.startUrl).host;
  await ensureScanNotAborted(input.shouldAbort);
  try {
    const robotsInfo = await input.connector.inspectRobots(startHost);
    if (robotsInfo.crawlDelaySeconds && robotsInfo.crawlDelaySeconds > 0) {
      politenessIntervalMs = Math.max(
        politenessIntervalMs,
        Math.min(robotsInfo.crawlDelaySeconds * 1000, 30_000),
      );
    }
    const seedTargets = fixtureCrawl
      ? [...robotsInfo.sitemaps]
      : [...new Set([...robotsInfo.sitemaps, ...buildSitemapSeedUrls(input.startUrl)])];
    const sitemapDocs = [...new Set(seedTargets)].slice(0, maxSitemapDocuments);
    let sitemapDocumentsFetched = 0;
    while (
      sitemapDocs.length > 0 &&
      sitemapDocumentsFetched < maxSitemapDocuments &&
      Date.now() < Math.min(deadline, stagePlan.mapDeadlineMs)
    ) {
      await ensureScanNotAborted(input.shouldAbort);
      const sitemapUrl = sitemapDocs.shift();
      if (!sitemapUrl) break;
      sitemapDocumentsFetched += 1;
      await emitProgress({
        progressPercent: scanSitemapProgressPercent(),
        status: 'CRAWLING',
        pagesFetched,
        pagesFailed,
        pagesSkipped,
        sitemapUrlsQueued: urlsFromSitemap,
        sitemapDocumentsFetched,
      });
      try {
        const mapStarted = Date.now();
        const fetched = await input.connector.fetchPublic({
          url: sitemapUrl,
          maxBytes: Math.min(maxBytes, 512_000),
          accept: 'xml',
          timeoutMs: Math.max(pageTimeoutMs, 20_000),
        });
        recordPhase(phaseStats, 'map', fetched.status < 400, Date.now() - mapStarted);
        if (fetched.status >= 400) continue;
        const parsed = parseSitemapXml(fetched.body, sitemapUrlParseLimit);
        const extensions = parseSitemapExtensions(fetched.body);
        sitemapImages += extensions.images;
        sitemapVideos += extensions.videos;
        hreflangAlternates += extensions.alternates.length;
        for (const nested of parsed.sitemaps) {
          if (
            sitemapDocs.length + sitemapDocumentsFetched < maxSitemapDocuments &&
            isInCrawlScope(input.startUrl, nested)
          ) {
            sitemapDocs.push(nested);
          }
        }
        for (const entry of parsed.entries) {
          if (isInCrawlScope(input.startUrl, entry.url)) {
            const next = canonicalizeUrl(entry.url);
            if (entry.lastmod) {
              try {
                sitemapLastmod.set(frontierKey(next), entry.lastmod);
              } catch {
                // keep inventory without lastmod
              }
            }
            enqueueCrawlUrl(frontier, next, 1);
            urlsFromSitemap += 1;
            inventoryUrls += 1;
          }
        }
        await emitProgress({
          progressPercent: scanSitemapProgressPercent(),
          status: 'CRAWLING',
          pagesFetched,
          pagesFailed,
          pagesSkipped,
          sitemapUrlsQueued: urlsFromSitemap,
          sitemapDocumentsFetched,
        });
      } catch {
        // sitemap discovery is best-effort
      }
    }
    sitemapDocumentsFetchedTotal = sitemapDocumentsFetched;
  } catch {
    // robots/sitemap discovery is best-effort
  }

  if (
    !fixtureCrawl &&
    urlsFromSitemap < marketingSeedDeferThreshold() &&
    frontier.size <= 1 &&
    Date.now() < deadline
  ) {
    await ensureScanNotAborted(input.shouldAbort);
    try {
      const homeUrl = canonicalizeUrl(input.startUrl);
      const fetched = await input.connector.fetchPublic({ url: homeUrl, maxBytes });
      if (fetched.status < 400) {
        if (!platformChecked) {
          platformChecked = true;
          const platform = await fetchPlatformCatalog({
            startUrl: fetched.finalUrl,
            homeHtml: fetched.body,
            connector: input.connector,
            deadline,
            maxProducts,
            mediaCap,
            productUrlEvidence: frontier.hasProductDetailUrl(),
          });
          catalogStats.platform = platform.detection?.platform ?? null;
          catalogStats.platformEvidence = platform.detection?.evidence ?? null;
          catalogStats.platformError = platform.error;
          catalogStats.platformProducts = Math.max(
            catalogStats.platformProducts,
            platform.products.length,
          );
          for (const product of platform.products) catalog.add(product);
        }
        collectJsDataReferences(fetched.finalUrl, fetched.body);
        const extracted = extractPageContent(fetched.finalUrl, fetched.body);
        collectPageIntelligence(extracted);
        for (const link of extracted.links) {
          if (link.rel.includes('nofollow')) continue;
          try {
            const next = canonicalizeUrl(new URL(link.href, fetched.finalUrl).toString());
            if (!isInCrawlScope(input.startUrl, next)) continue;
            enqueueCrawlUrl(frontier, next, 1);
            urlsFromHomeBootstrap += 1;
          } catch {
            // skip bad links
          }
        }
      }
    } catch {
      // homepage bootstrap is best-effort
    }
  }

  // Freeze the progress denominator once inventory is known: percent can
  // only move forward from here (live regression was 86% -> 5%).
  plannedTotal = Math.min(
    stagePlan.deepMaxPages,
    Math.max(accountedPages() + frontier.size, frontier.discovered - frontier.deduped, 1),
  );
  stages.deep = { state: 'running', count: plannedTotal };
  const deferMarketing =
    urlsFromSitemap >= marketingSeedDeferThreshold() ||
    urlsFromHomeBootstrap >= 8 ||
    frontier.size >= 12;
  if (!fixtureCrawl && !deferMarketing && marketingSeedPathsEnabled()) {
    for (const seedUrl of buildMarketingSeedUrls(input.startUrl)) {
      if (isInCrawlScope(input.startUrl, seedUrl)) {
        enqueueCrawlUrl(frontier, canonicalizeUrl(seedUrl), 1);
      }
    }
  }

  await emitProgress({
    progressPercent: scanSitemapProgressPercent(),
    status: 'CRAWLING',
    pagesFetched,
    pagesFailed,
    pagesSkipped,
  });

  let lastFetchStartedAt = 0;
  // Heartbeat on EVERY attempt outcome (success, failure, skip): progress
  // used to emit only after a successful page, so a run of slow/failed
  // pages looked stalled and resume answered job_active forever.
  const emitAttemptProgress = async () => {
    await emitProgress({
      progressPercent: plannedProgressPercent({
        accounted: accountedPages(),
        plannedTotal,
        stage: fastStageDone ? 'deep' : 'fast',
      }),
      status: 'CRAWLING',
      pagesFetched,
      pagesFailed,
      pagesSkipped,
      frontierRemaining: frontier.size,
      stages: { ...stages },
      failedPageSamples: [...failedPageSamples],
      skippedPageSamples: [...skippedPageSamples],
      productsDiscovered: catalog.size,
      plannedTotal,
      hardDeadlineMs: stagePlan.hardDeadlineMs,
    }).catch(() => undefined);
  };
  // Bounded adaptive prefetch: fetch overlaps persist/extract of the current
  // page; per-host start spacing stays with the connector limiter and the
  // politeness interval, concurrency collapses on 429/503/5xx/timeout.
  type PrefetchOutcome =
    | { kind: 'robots' }
    | { kind: 'fetched'; fetched: Awaited<ReturnType<typeof input.connector.fetchPublic>> }
    | { kind: 'error'; error: unknown };
  const prefetchCache = new Map<string, Promise<PrefetchOutcome>>();
  const startPrefetch = (url: string) => {
    let key: string;
    try {
      key = canonicalHash(canonicalizeUrl(url));
    } catch {
      return;
    }
    if (prefetchCache.has(key) || visited.has(key) || Date.now() >= deadline) return;
    if (/\/cdn-cgi\//.test(url) || /\.xml(\.gz)?($|\?)/i.test(url)) return;
    const promise = (async (): Promise<PrefetchOutcome> => {
      try {
        const robots = await input.connector.evaluateRobots(new URL(url).host, pagePath(url));
        if (robots === 'DISALLOW') return { kind: 'robots' };
        const fetched = await input.connector.fetchPublic({
          url,
          maxBytes,
          timeoutMs: pageTimeoutMs,
        });
        return { kind: 'fetched', fetched };
      } catch (error) {
        return { kind: 'error', error };
      }
    })();
    prefetchCache.set(key, promise);
  };
  while (
    frontier.size > 0 &&
    pagesFetched < maxPages &&
    pagesFetched + pagesFailed < maxFetchAttempts &&
    Date.now() < deadline
  ) {
    await ensureScanNotAborted(input.shouldAbort);
    const current = frontier.shift();
    if (!current) break;
    let normalizedUrl = current.url;
    try {
      normalizedUrl = canonicalizeUrl(current.url);
    } catch {
      pagesFailed += 1;
      continue;
    }
    const hash = canonicalHash(normalizedUrl);
    if (visited.has(hash)) continue;
    visited.add(hash);

    for (const next of frontier.peek(adaptive.value)) startPrefetch(next.url);
    const crawledPathname = new URL(normalizedUrl).pathname;
    if (crawledPathname.includes('/cdn-cgi/')) {
      pagesSkipped += 1;
      recordSkipped(normalizedUrl, 'CDN_CGI');
      continue;
    }

    // Unchanged by sitemap lastmod: copy the previous scan's page, evidence,
    // observations and catalog rows forward instead of refetching.
    const lastmod = sitemapLastmod.get(frontierKey(normalizedUrl));
    const previousPage = previousPageByKey.get(frontierKey(normalizedUrl));
    if (
      previousScan?.finishedAt &&
      previousPage &&
      lastmod &&
      Date.parse(lastmod) <= previousScan.finishedAt.getTime() &&
      !resuming &&
      copyForwardAllowed
    ) {
      try {
        const pageId = newId();
        await getPrisma().discoveredPage.create({
          data: {
            id: pageId,
            tenantId: input.tenantId,
            brandId: input.brandId,
            scanAttemptId: input.scanAttemptId,
            url: normalizedUrl,
            canonicalUrl: normalizedUrl,
            canonicalHash: hash,
            title: previousPage.title,
            classification: previousPage.classification as never,
            fetchStatus: 'FETCHED',
          },
        });
        const prevEvidence = await getPrisma().evidenceExcerpt.findFirst({
          where: { scanAttemptId: previousScan.id, discoveredPageId: previousPage.id },
        });
        let evidenceId: string | null = null;
        if (prevEvidence) {
          evidenceId = newId();
          await getPrisma().evidenceExcerpt.create({
            data: {
              id: evidenceId,
              tenantId: input.tenantId,
              brandId: input.brandId,
              scanAttemptId: input.scanAttemptId,
              sourceUrl: prevEvidence.sourceUrl,
              canonicalUrl: prevEvidence.canonicalUrl,
              pageTitle: prevEvidence.pageTitle,
              excerptText: prevEvidence.excerptText,
              contentHash: prevEvidence.contentHash,
              extractionMethod: prevEvidence.extractionMethod,
              discoveredPageId: pageId,
            },
          });
          currentPageHashes.set(prevEvidence.canonicalUrl, prevEvidence.contentHash);
          const prevObservations = await getPrisma().extractedObservation.findMany({
            where: { scanAttemptId: previousScan.id, evidenceId: prevEvidence.id },
          });
          for (const obs of prevObservations) {
            await getPrisma().extractedObservation.create({
              data: {
                id: newId(),
                tenantId: input.tenantId,
                brandId: input.brandId,
                scanAttemptId: input.scanAttemptId,
                fieldKey: obs.fieldKey,
                discoveryTier: obs.discoveryTier,
                valueJson: obs.valueJson,
                isUnknown: obs.isUnknown,
                infoState: obs.infoState,
                confidence: obs.confidence,
                evidenceId,
              },
            });
          }
        }
        const prevProducts = await getPrisma().discoveredProductService.findMany({
          where: { scanAttemptId: previousScan.id, sourcePageId: previousPage.id },
        });
        for (const prod of prevProducts) {
          catalog.add(
            {
              kind: prod.kind,
              name: prod.name,
              description: prod.description ?? undefined,
              category: prod.category ?? undefined,
              skuPublic: prod.skuPublic ?? undefined,
              priceAmount: prod.priceAmount ?? undefined,
              priceCurrency: prod.priceCurrency ?? undefined,
              compareAtPrice: prod.compareAtPrice ?? undefined,
              availability: prod.availability ?? undefined,
              sourceUrl: prod.sourceUrl ?? undefined,
              platformId: prod.platformId ?? undefined,
              variantCount: prod.variantCount ?? undefined,
              extractionSource: prod.extractionSource ?? undefined,
              confidence: prod.confidence ?? undefined,
            } as ExtractedProduct,
            normalizedUrl,
          );
        }
        const key = productUrlKey(normalizedUrl);
        if (key && !pageIdByKey.has(key)) pageIdByKey.set(key, pageId);
        pagesUnchanged += 1;
        pagesFetched += 1;
        continue;
      } catch {
        // copy-forward is best-effort; fall through to a normal fetch
      }
    }

    if (
      previousScan?.finishedAt &&
      previousPage &&
      lastmod &&
      Date.parse(lastmod) <= previousScan.finishedAt.getTime() &&
      !copyForwardAllowed
    ) {
      // Unchanged by lastmod but extracted by an older extractor version:
      // refetch + re-render once so new extraction can find missed data.
      pagesRefetchedExtractorUpgrade += 1;
    }
    const host = new URL(normalizedUrl).host;
    const prefetched = prefetchCache.get(hash);
    if (prefetched) prefetchCache.delete(hash);
    const prefetchedOutcome = prefetched
      ? await withPageAttemptTimeout(prefetched, 'prefetch')
      : null;
    const robots =
      prefetchedOutcome?.kind === 'robots'
        ? 'DISALLOW'
        : prefetchedOutcome
          ? 'ALLOW'
          : await input.connector.evaluateRobots(host, pagePath(normalizedUrl));
    if (robots === 'DISALLOW') {
      pagesSkipped += 1;
      pagesSkippedRobots += 1;
      recordSkipped(normalizedUrl, 'ROBOTS');
      await getPrisma().discoveredPage.create({
        data: {
          id: newId(),
          tenantId: input.tenantId,
          brandId: input.brandId,
          scanAttemptId: input.scanAttemptId,
          url: normalizedUrl,
          canonicalUrl: normalizedUrl,
          canonicalHash: hash,
          classification: 'OTHER',
          fetchStatus: 'SKIPPED_ROBOTS',
          failureReason: 'ROBOTS',
        },
      });
      await emitAttemptProgress();
      continue;
    }

    try {
      const fetchStarted = Date.now();
      let fetched: Awaited<ReturnType<typeof input.connector.fetchPublic>>;
      if (prefetchedOutcome?.kind === 'fetched') {
        fetched = prefetchedOutcome.fetched;
      } else if (prefetchedOutcome?.kind === 'error') {
        throw prefetchedOutcome.error;
      } else {
        const waitMs = lastFetchStartedAt + politenessIntervalMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
        lastFetchStartedAt = Date.now();
        fetched = await withPageAttemptTimeout(
          input.connector.fetchPublic({
            url: normalizedUrl,
            maxBytes,
            timeoutMs: pageTimeoutMs,
          }),
          'fetch',
        );
      }
      recordPhase(phaseStats, 'fetch', fetched.status < 400, Date.now() - fetchStarted);
      adaptive.observe(fetched.status);
      requestQueue.observeResponse(fetched.status, 0);
      politenessIntervalMs = Math.max(politenessIntervalMs, requestQueue.politenessMs);
      if (fetched.status >= 400) {
        if (fetched.status === 429 || fetched.status === 503) {
          const rateTries = rateLimitRetries.get(hash) ?? 0;
          const delay = requestQueue.retryDelayMs({
            status: fetched.status,
            attempt: rateTries,
          });
          if (delay !== null) {
            rateLimitRetries.set(hash, rateTries + 1);
            visited.delete(hash);
            prefetchCache.delete(hash);
            enqueueCrawlUrl(frontier, normalizedUrl, current.depth);
            await emitAttemptProgress();
            await sleep(Math.min(delay, 5_000));
            continue;
          }
        }
        const seedMiss = isMarketingSeedPathname(pagePath(normalizedUrl));
        if (seedMiss) {
          pagesSkipped += 1;
          recordSkipped(normalizedUrl, 'MARKETING_SEED_MISS');
          await getPrisma().discoveredPage.create({
            data: {
              id: newId(),
              tenantId: input.tenantId,
              brandId: input.brandId,
              scanAttemptId: input.scanAttemptId,
              url: normalizedUrl,
              canonicalUrl: fetched.finalUrl,
              canonicalHash: canonicalHash(fetched.finalUrl),
              httpStatus: fetched.status,
              contentType: fetched.contentType,
              fetchStatus: 'SKIPPED_LIMIT',
              failureReason: 'MARKETING_SEED_MISS',
            },
          });
          await emitAttemptProgress();
          continue;
        }
        if (fetched.status === 429) {
          pagesSkipped += 1;
          recordSkipped(normalizedUrl, 'HTTP_429_RATE_LIMIT');
          if (failedPageSamples.length < maxFailedSamples) {
            failedPageSamples.push({ url: normalizedUrl, reason: 'HTTP_429_RATE_LIMIT' });
          }
          await getPrisma().discoveredPage.create({
            data: {
              id: newId(),
              tenantId: input.tenantId,
              brandId: input.brandId,
              scanAttemptId: input.scanAttemptId,
              url: normalizedUrl,
              canonicalUrl: fetched.finalUrl,
              canonicalHash: canonicalHash(fetched.finalUrl),
              httpStatus: fetched.status,
              contentType: fetched.contentType,
              fetchStatus: 'SKIPPED_LIMIT',
              failureReason: 'HTTP_429_RATE_LIMIT',
            },
          });
          await emitAttemptProgress();
          continue;
        }
        pagesFailed += 1;
        if (failedPageSamples.length < maxFailedSamples) {
          failedPageSamples.push({ url: normalizedUrl, reason: `HTTP_${fetched.status}` });
        }
        await getPrisma().discoveredPage.create({
          data: {
            id: newId(),
            tenantId: input.tenantId,
            brandId: input.brandId,
            scanAttemptId: input.scanAttemptId,
            url: normalizedUrl,
            canonicalUrl: fetched.finalUrl,
            canonicalHash: canonicalHash(fetched.finalUrl),
            httpStatus: fetched.status,
            contentType: fetched.contentType,
            fetchStatus: 'FAILED',
            failureReason: `HTTP_${fetched.status}`,
          },
        });
        await emitAttemptProgress();
        continue;
      }

      let htmlBody = fetched.body;
      if (!platformChecked && !fixtureCrawl) {
        platformChecked = true;
        const platform = await fetchPlatformCatalog({
          startUrl: fetched.finalUrl,
          homeHtml: htmlBody,
          connector: input.connector,
          deadline,
          maxProducts,
          mediaCap,
          productUrlEvidence: frontier.hasProductDetailUrl(),
        });
        catalogStats.platform = platform.detection?.platform ?? null;
        catalogStats.platformEvidence = platform.detection?.evidence ?? null;
        catalogStats.platformError = platform.error;
        catalogStats.platformProducts = Math.max(
          catalogStats.platformProducts,
          platform.products.length,
        );
        for (const product of platform.products) catalog.add(product);
        // Optional boost only: empty platform API must not reduce page-crawl priority.
      }
      collectJsDataReferences(fetched.finalUrl, htmlBody);
      let extracted = extractPageContent(fetched.finalUrl, htmlBody);
      collectPageIntelligence(extracted);
      let pageUsedRendered = false;
      const decision = decideJsRender({
        mode: jsRenderMode,
        html: htmlBody,
        pageUrl: normalizedUrl,
        productCount: extracted.products.length,
        productMediaCount: productMediaUrlCount(extracted.products),
        knownFieldCount: extracted.fields.filter((f) => !f.isUnknown).length,
        staticSufficient: staticDataSufficient({
          html: htmlBody,
          productCount: extracted.products.length,
          productMediaCount: productMediaUrlCount(extracted.products),
          knownFieldCount: extracted.fields.filter((f) => !f.isUnknown).length,
        }),
        budgetRemaining: jsRenderBudget,
      });
      jsRenderDecisionReasons[decision.reason] =
        (jsRenderDecisionReasons[decision.reason] ?? 0) + 1;
      const wantsJsRender = decision.render;
      if (wantsJsRender) {
        await ensureScanNotAborted(input.shouldAbort);
        if (jsRenderMode !== 'always') jsRenderBudget -= 1;
        pagesJsRenderAttempted += 1;
        try {
          const renderedHtml = await withPageAttemptTimeout(
            fetchRenderedPageHtml(fetched.finalUrl),
            'render',
          );
          const renderedExtracted = extractPageContent(fetched.finalUrl, renderedHtml);
          const staticKnown = extracted.fields.filter((f) => !f.isUnknown).length;
          const renderedKnown = renderedExtracted.fields.filter((f) => !f.isUnknown).length;
          if (
            shouldAdoptRenderedExtraction(
              jsRenderMode,
              extracted.products.length,
              staticKnown,
              productMediaUrlCount(extracted.products),
              renderedExtracted.products.length,
              renderedKnown,
              productMediaUrlCount(renderedExtracted.products),
              {
                staticIsShell: looksLikeSpaShell(htmlBody),
                staticLinkCount: extracted.links.length,
                renderedLinkCount: renderedExtracted.links.length,
              },
            )
          ) {
            htmlBody = renderedHtml;
            extracted = renderedExtracted;
            pageUsedRendered = true;
            pagesJsRendered += 1;
          } else {
            pagesJsRenderNotAdopted += 1;
          }
        } catch (err) {
          pagesJsRenderFailed += 1;
          const classified =
            err instanceof RenderedPageFetchError
              ? { code: err.code, message: err.message }
              : classifyJsRenderError(err);
          recordJsRenderError(classified.code, classified.message);
        }
      }
      const pageCanonical =
        extracted.canonicalUrl && isInCrawlScope(input.startUrl, extracted.canonicalUrl)
          ? canonicalizeUrl(extracted.canonicalUrl)
          : canonicalizeUrl(fetched.finalUrl);
      const pageCanonHash = canonicalHash(pageCanonical);
      if (seenCanonicalHashes.has(pageCanonHash)) {
        pagesSkipped += 1;
        recordSkipped(normalizedUrl, 'CANONICAL_DUPLICATE');
        await emitAttemptProgress();
        continue;
      }
      seenCanonicalHashes.add(pageCanonHash);
      const pageId = newId();
      await getPrisma().discoveredPage.create({
        data: {
          id: pageId,
          tenantId: input.tenantId,
          brandId: input.brandId,
          scanAttemptId: input.scanAttemptId,
          url: normalizedUrl,
          canonicalUrl: pageCanonical,
          canonicalHash: canonicalHash(pageCanonical),
          title: extracted.pageTitle,
          httpStatus: fetched.status,
          contentType: fetched.contentType,
          classification: extracted.classification as never,
          fetchStatus: 'FETCHED',
        },
      });

      currentPageHashes.set(pageCanonical, contentHash(extracted.excerpt));
      const evidenceId = newId();
      await getPrisma().evidenceExcerpt.create({
        data: {
          id: evidenceId,
          tenantId: input.tenantId,
          brandId: input.brandId,
          scanAttemptId: input.scanAttemptId,
          sourceUrl: normalizedUrl,
          canonicalUrl: pageCanonical,
          pageTitle: extracted.pageTitle,
          excerptText: extracted.excerpt,
          contentHash: contentHash(extracted.excerpt),
          extractionMethod: pageUsedRendered ? 'RENDERED_JS' : 'HEURISTIC',
          discoveredPageId: pageId,
        },
      });

      const persistStarted = Date.now();
      if (extracted.fields.length > 0) {
        await getPrisma().extractedObservation.createMany({
          data: extracted.fields.map((field) => ({
            id: newId(),
            tenantId: input.tenantId,
            brandId: input.brandId,
            scanAttemptId: input.scanAttemptId,
            fieldKey: field.fieldKey,
            discoveryTier: discoveryTierForField(field.fieldKey) as never,
            valueJson: field.value === null ? null : JSON.stringify(field.value),
            isUnknown: field.isUnknown,
            infoState: 'OBSERVED' as const,
            confidence: field.confidence,
            evidenceId,
          })),
        });
      }
      recordPhase(phaseStats, 'persist', true, Date.now() - persistStarted);

      for (const key of [productUrlKey(normalizedUrl), productUrlKey(pageCanonical)]) {
        if (key && !pageIdByKey.has(key)) pageIdByKey.set(key, pageId);
      }
      for (const product of extracted.products) {
        catalog.add(product, normalizedUrl);
      }

      pagesFetched += 1;
      const liveCoverage = computeScanCoverage({
        discovered: frontier.discovered,
        scanned: pagesFetched - pagesUnchanged,
        unchanged: pagesUnchanged,
        failed: pagesFailed,
        deduped: frontier.deduped,
        skippedRobots: pagesSkippedRobots,
        skippedOther: Math.max(0, pagesSkipped - pagesSkippedRobots),
        remaining: frontier.size,
      });
      await emitProgress({
        progressPercent: plannedProgressPercent({
          accounted: accountedPages(),
          plannedTotal,
          stage: fastStageDone ? 'deep' : 'fast',
        }),
        status: 'CRAWLING',
        pagesFetched,
        pagesFailed,
        pagesSkipped,
        frontierRemaining: frontier.size,
        urlsDiscovered: liveCoverage.discovered,
        coveragePercent: liveCoverage.coverage_percent,
        stages: { ...stages },
        failedPageSamples: [...failedPageSamples],
        skippedPageSamples: [...skippedPageSamples],
        productsDiscovered: catalog.size,
        plannedTotal,
        hardDeadlineMs: stagePlan.hardDeadlineMs,
      });
      // Incremental publication: products/profile never wait for deep crawl.
      if (
        catalog.size !== lastIncrementalCatalogSize &&
        (pagesFetched % 25 === 0 || Date.now() - lastIncrementalPersistAt > 30_000)
      ) {
        await persistIncrementalCatalog().catch(() => undefined);
      }
      if (
        !fastStageDone &&
        (pagesFetched >= stagePlan.fastMaxPages || Date.now() >= effectiveFastDeadlineMs)
      ) {
        await completeFastStage().catch(() => undefined);
      }

      if (current.depth < maxDepth && !extracted.nofollow) {
        for (const link of extracted.links) {
          if (link.rel.includes('nofollow')) continue;
          try {
            const next = canonicalizeUrl(new URL(link.href, fetched.finalUrl).toString());
            if (isInCrawlScope(input.startUrl, next)) {
              enqueueCrawlUrl(frontier, next, current.depth + 1);
            }
          } catch {
            // skip bad links
          }
        }
      }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        pagesSkipped += 1;
        continue;
      }
      pagesFailed += 1;
      adaptive.observe(null);
      recordPhase(phaseStats, 'fetch', false, 0);
      // Reason is a stable code the UI translates; raw error messages
      // leaked English sentences into the Arabic failed-pages list.
      const rawMessage = err instanceof Error ? err.message : '';
      const reason = /timeout|timed out|abort/i.test(rawMessage)
        ? 'FETCH_TIMEOUT'
        : /ENOTFOUND|getaddrinfo|dns/i.test(rawMessage)
          ? 'DNS_ERROR'
          : 'FETCH_ERROR';
      if (failedPageSamples.length < maxFailedSamples) {
        failedPageSamples.push({ url: normalizedUrl, reason });
      }
      await getPrisma()
        .discoveredPage.create({
          data: {
            id: newId(),
            tenantId: input.tenantId,
            brandId: input.brandId,
            scanAttemptId: input.scanAttemptId,
            url: normalizedUrl,
            canonicalUrl: normalizedUrl,
            canonicalHash: hash,
            classification: 'OTHER',
            fetchStatus: 'FAILED',
            failureReason: reason,
          },
        })
        .catch(() => undefined);
      await emitAttemptProgress();
    }
  }

  // JSON-API phase (no browser): when static + embedded-state extraction left
  // the catalog thin, mine referenced same-origin catalog/menu JSON endpoints.
  // Bounded, robots-honouring, polite; public endpoints only.
  let jsonApiEndpointsDiscovered = jsonApiEndpointSet.size;
  let jsonApiEndpointsTried = 0;
  let jsonApiEndpointsFailed = 0;
  let jsonApiBundlesFetched = 0;
  let jsonApiFailures: Array<{ url: string; reason: string }> = [];
  if (!fixtureCrawl && catalog.size < 50 && Date.now() < deadline - 60_000) {
    await ensureScanNotAborted(input.shouldAbort);
    if (jsonApiEndpointSet.size === 0) {
      for (const bundleUrl of [...scriptBundleUrlSet].slice(0, JSON_API_MAX_BUNDLES_PER_SCAN)) {
        if (Date.now() >= deadline) break;
        try {
          const robots = await input.connector.evaluateRobots(
            new URL(bundleUrl).host,
            pagePath(bundleUrl),
          );
          if (robots === 'DISALLOW') continue;
          const waitMs = lastFetchStartedAt + politenessIntervalMs - Date.now();
          if (waitMs > 0) await sleep(waitMs);
          lastFetchStartedAt = Date.now();
          const bundle = await input.connector.fetchPublic({
            url: bundleUrl,
            maxBytes: JSON_API_MAX_BYTES,
            accept: 'script',
          });
          jsonApiBundlesFetched += 1;
          if (bundle.status < 400) {
            const found = discoverJsonApiEndpointsWithStats(bundle.finalUrl, bundle.body);
            jsonApiPatternsSeen += found.patternsSeen;
            jsonApiRejectedCrossOrigin += found.rejectedCrossOrigin;
            for (const endpoint of found.endpoints) jsonApiEndpointSet.add(endpoint);
          }
        } catch {
          // bundle mining is best-effort
        }
        if (jsonApiEndpointSet.size > 0) break;
      }
      jsonApiEndpointsDiscovered = jsonApiEndpointSet.size;
    }
    if (jsonApiEndpointSet.size > 0) {
      const apiStats = await fetchJsonApiProducts({
        pageUrl: input.startUrl,
        endpoints: [...jsonApiEndpointSet],
        deadlineMs: deadline,
        robotsAllows: async (url) =>
          (await input.connector.evaluateRobots(new URL(url).host, pagePath(url))) !== 'DISALLOW',
        fetchJson: async (url) => {
          const waitMs = lastFetchStartedAt + politenessIntervalMs - Date.now();
          if (waitMs > 0) await sleep(waitMs);
          lastFetchStartedAt = Date.now();
          const fetched = await input.connector.fetchPublic({
            url,
            maxBytes: JSON_API_MAX_BYTES,
            accept: 'json',
          });
          return {
            status: fetched.status,
            contentType: fetched.contentType,
            body: fetched.body,
            finalUrl: fetched.finalUrl,
          };
        },
      });
      jsonApiEndpointsTried = apiStats.endpointsTried;
      jsonApiEndpointsFailed = apiStats.endpointsFailed;
      jsonApiFailures = apiStats.failures.slice(0, 12);
      for (const product of apiStats.products) catalog.add(product, product.sourceUrl);
    }
  }

  // Feed + read-only GraphQL phase (browserless, same-origin, robots and
  // politeness honoured). GraphQL mutations are never sent; only public
  // GET URLs already carrying a read-only query are fetched.
  let feedEntriesFound = 0;
  let feedsFetched = 0;
  let graphqlFetched = 0;
  if (!fixtureCrawl && Date.now() < deadline - 60_000) {
    for (const feedUrl of [...feedUrlSet].slice(0, 4)) {
      if (Date.now() >= deadline) break;
      try {
        const robots = await input.connector.evaluateRobots(
          new URL(feedUrl).host,
          pagePath(feedUrl),
        );
        if (robots === 'DISALLOW') continue;
        const waitMs = lastFetchStartedAt + politenessIntervalMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
        lastFetchStartedAt = Date.now();
        const fetched = await input.connector.fetchPublic({
          url: feedUrl,
          maxBytes: JSON_API_MAX_BYTES,
          accept: 'xml',
        });
        feedsFetched += 1;
        if (fetched.status < 400) {
          feedEntriesFound += parseFeedXml(fetched.body, fetched.finalUrl).length;
        }
      } catch {
        // feed discovery is best-effort
      }
    }
    for (const gqlUrl of [...graphqlReadableSet].slice(0, 4)) {
      if (Date.now() >= deadline) break;
      try {
        const robots = await input.connector.evaluateRobots(new URL(gqlUrl).host, pagePath(gqlUrl));
        if (robots === 'DISALLOW') continue;
        const waitMs = lastFetchStartedAt + politenessIntervalMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
        lastFetchStartedAt = Date.now();
        const fetched = await input.connector.fetchPublic({
          url: gqlUrl,
          maxBytes: JSON_API_MAX_BYTES,
          accept: 'json',
        });
        graphqlFetched += 1;
        if (fetched.status < 400) {
          const document = JSON.parse(fetched.body) as unknown;
          for (const product of extractProductsFromJsonDocument(
            fetched.finalUrl,
            document,
            'JSON_API',
          )) {
            catalog.add(product, product.sourceUrl);
          }
        }
      } catch {
        // GraphQL read is best-effort; deterministic extraction stands
      }
    }
  }

  await emitProgress({
    progressPercent: scanCatalogProgressPercent(),
    status: 'EXTRACTING',
    pagesFetched,
    pagesFailed,
    pagesSkipped,
  });

  if (!fastStageDone) await completeFastStage().catch(() => undefined);
  stages.deep = {
    state: frontier.size === 0 ? 'done' : 'partial',
    count: plannedTotal,
    detail:
      frontier.size === 0
        ? undefined
        : Date.now() >= deadline
          ? 'hard_deadline'
          : pagesFetched >= stagePlan.deepMaxPages
            ? 'page_cap'
            : 'frontier_remaining',
  };
  stages.products = {
    state: catalog.size > 0 ? 'done' : 'partial',
    count: catalog.size,
    detail: catalog.size > 0 ? undefined : 'no_products_found',
  };
  Object.assign(catalogStats, catalog.qualitySummary());
  Object.assign(
    catalogStats,
    await persistCatalog({
      tenantId: input.tenantId,
      brandId: input.brandId,
      scanAttemptId: input.scanAttemptId,
      catalog,
      pageIdByKey,
      skipMedia: Date.now() > deadline - 30_000,
      persistedSignatures,
    }),
  );

  await persistCatalogObservations({
    tenantId: input.tenantId,
    brandId: input.brandId,
    scanAttemptId: input.scanAttemptId,
  });

  const coverageReport = computeScanCoverage({
    discovered: frontier.discovered,
    scanned: pagesFetched - pagesUnchanged,
    unchanged: pagesUnchanged,
    failed: pagesFailed,
    deduped: frontier.deduped,
    skippedRobots: pagesSkippedRobots,
    skippedOther: Math.max(0, pagesSkipped - pagesSkippedRobots),
    remaining: frontier.size,
  });
  const differential = previousScan
    ? (() => {
        const diff = diffPageHashes(previousPageHashes, currentPageHashes);
        return {
          previous_scan_id: previousScan.id,
          changed: diff.changed.length,
          added: diff.added.length,
          removed: diff.removed.length,
          unchanged: diff.unchanged.length,
          removed_sample: diff.removed.slice(0, 24),
        };
      })()
    : null;

  const stopReason = inferCrawlStopReason({
    queueLength: frontier.size,
    pagesFetched,
    maxPages,
    deadlineMs: deadline,
  });

  return {
    pagesFetched,
    pagesFailed,
    pagesSkipped,
    maxPages,
    phaseStats,
    urlsFromHomeBootstrap,
    urlsFromSitemap,
    sitemapDocumentsFetched: sitemapDocumentsFetchedTotal,
    failedPageSamples,
    skippedPageSamples,
    pagesJsRendered,
    pagesJsRenderAttempted,
    pagesJsRenderFailed,
    jsRenderErrors,
    jsRenderErrorDetails,
    jsRenderLaunchDetail,
    jsRenderMode,
    scanEngine: scanEngineCoverageLabel(scanRenderEngine),
    extractorVersion: SCAN_EXTRACTOR_VERSION,
    previousExtractorVersion,
    pagesRefetchedExtractorUpgrade,
    jsRenderDecisionReasons,
    jsRenderBudgetInitial,
    pagesJsRenderNotAdopted,
    stopReason,
    stages,
    stagePlan: {
      fast_max_pages: stagePlan.fastMaxPages,
      deep_max_pages: stagePlan.deepMaxPages,
      planned_total: plannedTotal,
      hard_deadline_ms: stagePlan.hardDeadlineMs,
      total_duration_seconds: stagePlan.totalDurationSeconds,
    },
    coverageReport,
    differential,
    inventoryUrls,
    pagesUnchanged,
    frontierRemaining: frontier.size,
    catalog: catalogStats,
    productSourceCounts: catalog.list().reduce<Record<string, number>>((counts, entry) => {
      const source = entry.product.extractionSource ?? 'UNKNOWN';
      counts[source] = (counts[source] ?? 0) + 1;
      return counts;
    }, {}),
    jsonApiEndpointsDiscovered,
    jsonApiEndpointsTried,
    jsonApiEndpointsFailed,
    jsonApiBundlesFetched,
    jsonApiFailures,
    jsonApiPatternsSeen,
    jsonApiRejectedCrossOrigin,
    scannerIntelligence: await (async () => {
      const currentProducts = catalog.list().map((entry) => entry.product);
      let changeEvents: ReturnType<typeof productChangeEvents> = [];
      if (previousScan) {
        const prevRows = await getPrisma().discoveredProductService.findMany({
          where: { scanAttemptId: previousScan.id },
          select: {
            kind: true,
            name: true,
            skuPublic: true,
            priceAmount: true,
            priceCurrency: true,
            availability: true,
            platformId: true,
          },
        });
        changeEvents = productChangeEvents(
          prevRows.map(
            (row: {
              kind: string;
              name: string;
              skuPublic: string | null;
              priceAmount: string | null;
              priceCurrency: string | null;
              availability: string | null;
              platformId: string | null;
            }) => ({
              kind: row.kind as 'PRODUCT' | 'SERVICE',
              name: row.name,
              skuPublic: row.skuPublic ?? undefined,
              priceAmount: row.priceAmount ?? undefined,
              priceCurrency: row.priceCurrency ?? undefined,
              availability: row.availability ?? undefined,
              platformId: row.platformId ?? undefined,
            }),
          ),
          currentProducts,
        );
      }
      return {
        strategy_counts: strategyCounts,
        markdown_pages: markdownPages,
        markdown_words: markdownWords,
        feeds_discovered: feedUrlSet.size,
        feeds_fetched: feedsFetched,
        feed_entries: feedEntriesFound,
        hreflang_alternates: hreflangAlternates,
        schema_items: schemaItemsFound,
        schema_missing_fields: schemaMissingFields,
        sitemap_images: sitemapImages,
        sitemap_videos: sitemapVideos,
        graphql_endpoints: graphqlEndpointSet.size,
        graphql_readable_get: graphqlReadableSet.size,
        graphql_fetched: graphqlFetched,
        quality: extractionQualityReport(currentProducts, strategyCounts),
        change_events: changeEvents.slice(0, 100),
        change_event_counts: changeEvents.reduce<Record<string, number>>((counts, event) => {
          counts[event.type] = (counts[event.type] ?? 0) + 1;
          return counts;
        }, {}),
      };
    })(),
  };
}
