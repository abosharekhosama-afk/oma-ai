import { getPrisma } from '@oma/db';
import {
  brandAiAvailabilityAfterScanComplete,
  brandConnectorMode,
  createWebsiteConnector,
  isRequiredForApproval,
  isScanCancelledError,
  monotonicProgressPercent,
  mergeFailedPageSamples,
  SCAN_CANCELLED_MESSAGE,
  type WebsiteConnectorPort,
} from '@oma/domain';
import { createLogger } from '@oma/observability';
import { Worker, type Job } from 'bullmq';
import type IORedis from 'ioredis';
import { runExtractionForScan } from '../brand/extraction.service';
import { runSeoAuditForScan } from '../brand/seo-audit-run';
import { shutdownRenderedFetchBrowser } from '../brand/rendered-page-fetch';
import { createProfileDraftFromScan } from '../brand/profile-draft.service';
import { enqueueBrandAnalysis } from '@oma/db';
import { handleLateScanResult } from '../brand/late-result.service';
import type { IngestionJobPayload } from './ingestion-job-payload';

const log = createLogger('ingestion-processor');

function resolveWebsiteConnector(): WebsiteConnectorPort {
  return createWebsiteConnector();
}

async function reauthz(
  tenantId: string | null | undefined,
  actorUserId: string | null | undefined,
) {
  if (!tenantId || !actorUserId) return true;
  const membership = await getPrisma().membership.findFirst({
    where: { tenantId, userId: actorUserId, status: 'ACTIVE' },
    include: { grants: { where: { revokedAt: null } } },
  });
  if (!membership) return false;
  return membership.grants.some((g) => g.capabilityCode === 'brand.scan.control');
}

/** Never overwrite an API-cancelled scan; returns false when the attempt is no longer active. */
async function advanceScanIfActive(
  prisma: ReturnType<typeof getPrisma>,
  scanId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const result = await prisma.scanAttempt.updateMany({
    where: {
      id: scanId,
      status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
      cancelRequestedAt: null,
    },
    data,
  });
  return result.count > 0;
}

async function markScanCancelled(
  prisma: ReturnType<typeof getPrisma>,
  scanId: string,
  jobRunId: string,
) {
  await prisma.scanAttempt.update({
    where: { id: scanId },
    data: { status: 'CANCELLED', finishedAt: new Date() },
  });
  await prisma.jobRun.update({
    where: { id: jobRunId },
    data: { status: 'CANCELLED', finishedAt: new Date() },
  });
}

function errorDetails(error: unknown) {
  if (error instanceof Error) {
    return error.stack || error.message;
  }
  return String(error);
}

/**
 * A rejected BullMQ job used to leave the scan in EXTRACTING forever. Only
 * finalize on the last attempt: transient failures must still be retried by
 * BullMQ, while an exhausted job must become visible and retryable in OMA.
 */
async function markIngestionFailed(
  prisma: ReturnType<typeof getPrisma>,
  scanId: string,
  jobRunId: string,
  error: unknown,
) {
  const detail = errorDetails(error).slice(0, 4000);
  await prisma.$transaction([
    prisma.scanAttempt.updateMany({
      where: {
        id: scanId,
        status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
      },
      data: {
        status: 'FAILED',
        errorCode: 'INGESTION_WORKER_FAILED',
        errorDetail: detail,
        finishedAt: new Date(),
      },
    }),
    prisma.jobRun.updateMany({
      where: { id: jobRunId, status: { in: ['QUEUED', 'RUNNING'] } },
      data: {
        status: 'FAILED',
        errorCode: 'INGESTION_WORKER_FAILED',
        errorDetail: detail,
        finishedAt: new Date(),
      },
    }),
  ]);
}

export type IngestionProcessorOptions = {
  connector?: WebsiteConnectorPort;
  beforeHandle?: (job: Job<IngestionJobPayload>) => Promise<void>;
};

export function startIngestionProcessor(
  connection: IORedis,
  options: IngestionProcessorOptions = {},
) {
  const connector = options.connector ?? resolveWebsiteConnector();

  return new Worker<IngestionJobPayload>(
    'ingestion',
    async (job) => {
      const prisma = getPrisma();
      const data = job.data;
      const jobRunId = data.job_run_id;
      try {
        if (!jobRunId) throw new Error('missing job_run_id');

        const jobRun = await prisma.jobRun.findUnique({ where: { id: jobRunId } });
        if (!jobRun) throw new Error(`job_run not found: ${jobRunId}`);
        if (jobRun.status === 'SUCCEEDED') return { ok: true, skipped: true };
        if (jobRun.status === 'CANCELLED') {
          return { ok: true, cancelled: true };
        }
        if (jobRun.status === 'DEAD') {
          throw new Error(`job_run terminal: ${jobRun.status}`);
        }

        if (data.tenant_id && jobRun.tenantId && data.tenant_id !== jobRun.tenantId) {
          await prisma.jobRun.update({
            where: { id: jobRun.id },
            data: {
              status: 'DEAD',
              errorCode: 'TENANT_MISMATCH',
              errorDetail: 'payload tenant_id does not match job_run',
              finishedAt: new Date(),
            },
          });
          throw new Error('tenant mismatch');
        }

        if (options.beforeHandle) await options.beforeHandle(job);

        const ok = await reauthz(jobRun.tenantId, jobRun.actorUserId);
        if (!ok) {
          await prisma.jobRun.update({
            where: { id: jobRun.id },
            data: {
              status: 'DEAD',
              errorCode: 'PERMISSION_DENIED',
              errorDetail: 'membership inactive or missing brand.scan.control',
              finishedAt: new Date(),
            },
          });
          await prisma.scanAttempt.update({
            where: { id: data.scan_attempt_id },
            data: { status: 'FAILED', errorCode: 'PERMISSION_DENIED', finishedAt: new Date() },
          });
          throw new Error('worker reauthz failed');
        }

        const scan = await prisma.scanAttempt.findFirst({
          where: {
            id: data.scan_attempt_id,
            tenantId: jobRun.tenantId ?? undefined,
            brandId: data.brand_id,
          },
          include: { websiteSource: true },
        });
        if (!scan) throw new Error('scan_attempt not found or mismatched');

        if (scan.cancelRequestedAt || scan.status === 'CANCELLED') {
          await markScanCancelled(prisma, scan.id, jobRun.id);
          return { ok: true, cancelled: true };
        }
        // Watchdog may have finalized this scan PARTIAL/FAILED at the hard
        // deadline while this job was hung/queued. A waking job must never
        // overwrite that terminal state (previously it marked CANCELLED).
        if (['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(scan.status)) {
          return { ok: true, skipped: true, status: scan.status };
        }

        await prisma.jobRun.update({
          where: { id: jobRun.id },
          data: { status: 'RUNNING', startedAt: new Date() },
        });
        const resuming = scan.pagesFetched > 0 || scan.progressPercent > 2;
        if (
          !(await advanceScanIfActive(prisma, scan.id, {
            status: 'CRAWLING',
            // Pickup is not progress: resuming must not refresh the stall
            // heartbeat, or every resume resets the watchdog clock.
            ...(resuming ? {} : { progressUpdatedAt: new Date() }),
            ...(resuming
              ? { progressPercent: scan.progressPercent || 2 }
              : { startedAt: new Date(), progressPercent: 2 }),
            // Recorded on the attempt that used it: the API process can be
            // reconfigured later and must not restate this scan's provenance.
            connectorMode: scan.connectorMode || brandConnectorMode(),
          }))
        ) {
          const current = await prisma.scanAttempt.findUnique({
            where: { id: scan.id },
            select: { status: true, cancelRequestedAt: true },
          });
          if (current && ['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(current.status)) {
            return { ok: true, skipped: true, status: current.status };
          }
          await markScanCancelled(prisma, scan.id, jobRun.id);
          return { ok: true, cancelled: true };
        }

        const brand = await prisma.brandWorkspace.findFirst({ where: { id: scan.brandId } });
        if (brand?.currentApprovedProfileVersionId) {
          const late = await handleLateScanResult({
            tenantId: scan.tenantId,
            brandId: scan.brandId,
            scanAttemptId: scan.id,
            coverageSnapshot: {},
          });
          if (late.action === 'late_draft_created') {
            log.info({ scanId: scan.id }, 'late result handled with new draft');
          }
        }

        const stillAuthorized = await reauthz(jobRun.tenantId, jobRun.actorUserId);
        if (!stillAuthorized) {
          await prisma.jobRun.update({
            where: { id: jobRun.id },
            data: {
              status: 'DEAD',
              errorCode: 'PERMISSION_DENIED',
              errorDetail: 'membership inactive or missing brand.scan.control',
              finishedAt: new Date(),
            },
          });
          await prisma.scanAttempt.update({
            where: { id: scan.id },
            data: { status: 'FAILED', errorCode: 'PERMISSION_DENIED', finishedAt: new Date() },
          });
          throw new Error('worker reauthz failed mid-scan');
        }

        let lastProgressWrite = 0;
        let lastProgressPercent = -1;
        const liveCoverage: Record<string, unknown> = (() => {
          try {
            return scan.coverageJson
              ? (JSON.parse(scan.coverageJson) as Record<string, unknown>)
              : {};
          } catch {
            return {};
          }
        })();
        let highestProgressPercent = scan.progressPercent ?? 0;
        let cancelLatch = false;
        let lastAbortProbe = 0;
        const shouldAbort = async () => {
          if (cancelLatch) return true;
          const now = Date.now();
          if (now - lastAbortProbe < 400) return false;
          lastAbortProbe = now;
          const [attempt, run] = await Promise.all([
            prisma.scanAttempt.findUnique({
              where: { id: scan.id },
              select: { status: true, cancelRequestedAt: true },
            }),
            prisma.jobRun.findUnique({
              where: { id: jobRun.id },
              select: { status: true },
            }),
          ]);
          cancelLatch =
            attempt?.status === 'CANCELLED' ||
            attempt?.cancelRequestedAt != null ||
            run?.status === 'CANCELLED';
          return cancelLatch;
        };
        const reportScanProgress = async (patch: {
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
          stages?: unknown;
          failedPageSamples?: Array<{ url: string; reason: string }>;
          skippedPageSamples?: Array<{ url: string; reason: string }>;
          productsDiscovered?: number;
          plannedTotal?: number;
          hardDeadlineMs?: number;
          heartbeat?: boolean;
        }) => {
          // Monotonic percent + merged coverage: a progress patch must
          // never regress the bar or wipe failed_pages/stages (live defects).
          patch = {
            ...patch,
            progressPercent: monotonicProgressPercent(
              highestProgressPercent,
              patch.progressPercent,
            ),
          };
          highestProgressPercent = patch.progressPercent;
          if (patch.stages !== undefined) liveCoverage.scan_stages = patch.stages;
          if (patch.failedPageSamples !== undefined) {
            liveCoverage.failed_pages = mergeFailedPageSamples(
              liveCoverage.failed_pages as Array<{ url: string; reason: string }> | undefined,
              patch.failedPageSamples,
            );
          }
          if (patch.skippedPageSamples !== undefined) {
            liveCoverage.skipped_pages = mergeFailedPageSamples(
              liveCoverage.skipped_pages as Array<{ url: string; reason: string }> | undefined,
              patch.skippedPageSamples,
            );
          }
          if (patch.productsDiscovered !== undefined) {
            // Monotonic: a resumed run's partial accumulator must not
            // overwrite the published count with a smaller one.
            liveCoverage.products_discovered = Math.max(
              Number(liveCoverage.products_discovered ?? 0) || 0,
              patch.productsDiscovered,
            );
          }
          if (patch.plannedTotal !== undefined) liveCoverage.planned_total = patch.plannedTotal;
          if (patch.hardDeadlineMs !== undefined) {
            liveCoverage.hard_deadline_ms = patch.hardDeadlineMs;
          }
          const now = Date.now();
          const statusChange = patch.status !== undefined;
          const bigJump = patch.progressPercent - lastProgressPercent >= 1;
          const sitemapPulse =
            patch.sitemapUrlsQueued !== undefined || patch.sitemapDocumentsFetched !== undefined;
          if (patch.sitemapUrlsQueued !== undefined) {
            liveCoverage.sitemap_urls_queued = patch.sitemapUrlsQueued;
          }
          if (patch.sitemapDocumentsFetched !== undefined) {
            liveCoverage.sitemap_documents_fetched = patch.sitemapDocumentsFetched;
          }
          if (patch.frontierRemaining !== undefined) {
            liveCoverage.frontier_remaining = patch.frontierRemaining;
          }
          if (patch.urlsDiscovered !== undefined) {
            liveCoverage.urls_discovered = patch.urlsDiscovered;
          }
          if (patch.coveragePercent !== undefined) {
            liveCoverage.coverage_percent = patch.coveragePercent;
          }
          if (
            !statusChange &&
            !bigJump &&
            !sitemapPulse &&
            now - lastProgressWrite < 800 &&
            patch.pagesFetched === undefined
          ) {
            return;
          }
          lastProgressWrite = now;
          lastProgressPercent = patch.progressPercent;
          // API resume writes recovery_attempts into coverageJson; this
          // process's snapshot must never wipe it back.
          const currentCoverage = await prisma.scanAttempt
            .findUnique({ where: { id: scan.id }, select: { coverageJson: true } })
            .catch(() => null);
          try {
            const parsed = currentCoverage?.coverageJson
              ? (JSON.parse(currentCoverage.coverageJson) as Record<string, unknown>)
              : {};
            const attempts = Math.max(
              Number(liveCoverage.recovery_attempts ?? 0) || 0,
              Number(parsed.recovery_attempts ?? 0) || 0,
            );
            if (attempts > 0) liveCoverage.recovery_attempts = attempts;
            if (parsed.last_resume_at) liveCoverage.last_resume_at = parsed.last_resume_at;
          } catch {
            // keep local snapshot
          }
          const active = await advanceScanIfActive(prisma, scan.id, {
            ...(patch.status ? { status: patch.status } : {}),
            progressPercent: patch.progressPercent,
            // Inventory/resume pulses are not page progress.
            ...(patch.heartbeat === false || sitemapPulse ? {} : { progressUpdatedAt: new Date() }),
            ...(patch.pagesFetched !== undefined ? { pagesFetched: patch.pagesFetched } : {}),
            ...(patch.pagesFailed !== undefined ? { pagesFailed: patch.pagesFailed } : {}),
            ...(patch.pagesSkipped !== undefined ? { pagesSkipped: patch.pagesSkipped } : {}),
            ...(Object.keys(liveCoverage).length > 0
              ? { coverageJson: JSON.stringify(liveCoverage) }
              : {}),
          });
          if (!active) {
            throw new Error(SCAN_CANCELLED_MESSAGE);
          }
        };

        let counts;
        try {
          counts = await runExtractionForScan({
            tenantId: scan.tenantId,
            brandId: scan.brandId,
            scanAttemptId: scan.id,
            startUrl: scan.websiteSource.normalizedUrl,
            connector,
            config: data.config,
            onProgress: reportScanProgress,
            shouldAbort,
            scanStartedAtMs: (scan.startedAt ?? new Date()).getTime(),
            onFastStageComplete: async () => {
              // Preliminary profile from the fast stage: brand profile must
              // not wait for the deep crawl. Final pass refreshes this draft.
              const obsCount = await prisma.extractedObservation.count({
                where: { scanAttemptId: scan.id },
              });
              if (obsCount === 0) return;
              await createProfileDraftFromScan({
                tenantId: scan.tenantId,
                brandId: scan.brandId,
                scanAttemptId: scan.id,
                aiAvailability: brandAiAvailabilityAfterScanComplete(),
                coverageSnapshot: { ...liveCoverage, preliminary: true },
              }).catch((err: unknown) =>
                log.warn({ err: String(err), scanId: scan.id }, 'preliminary profile draft failed'),
              );
            },
          });
        } catch (err) {
          if (isScanCancelledError(err)) {
            const current = await prisma.scanAttempt.findUnique({
              where: { id: scan.id },
              select: { status: true },
            });
            if (current && ['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(current.status)) {
              return { ok: true, skipped: true, status: current.status };
            }
            await markScanCancelled(prisma, scan.id, jobRun.id);
            return { ok: true, cancelled: true };
          }
          throw err;
        }

        try {
          await runSeoAuditForScan({
            tenantId: scan.tenantId,
            brandId: scan.brandId,
            scanAttemptId: scan.id,
          });
        } catch (seoErr) {
          log.warn(`seo audit skipped scan=${scan.id}: ${String(seoErr)}`);
        }

        const observations = await prisma.extractedObservation.findMany({
          where: { scanAttemptId: scan.id },
        });
        const requiredPresent = observations.some(
          (o) => isRequiredForApproval(o.fieldKey) && !o.isUnknown,
        );
        const hasEvidence = observations.some((o) => o.evidenceId);
        const usable = requiredPresent && hasEvidence;

        const [pagesDiscovered, productsDiscovered, servicesDiscovered] = await Promise.all([
          prisma.discoveredPage.count({ where: { scanAttemptId: scan.id } }),
          prisma.discoveredProductService.count({
            where: { scanAttemptId: scan.id, kind: 'PRODUCT' },
          }),
          prisma.discoveredProductService.count({
            where: { scanAttemptId: scan.id, kind: 'SERVICE' },
          }),
        ]);

        const coverage = {
          // Single counter source: coverage_report reconciles fetched =
          // scanned + unchanged, total = fetched + failed + skipped.
          pages_fetched: counts.coverageReport?.fetched ?? counts.pagesFetched,
          pages_failed: counts.coverageReport?.failed ?? counts.pagesFailed,
          pages_skipped: counts.coverageReport?.skipped ?? counts.pagesSkipped,
          scan_max_pages: counts.maxPages ?? data.config?.max_pages ?? null,
          phase_stats: counts.phaseStats ?? null,
          pages_discovered: counts.coverageReport?.total_accounted ?? pagesDiscovered,
          products_discovered: productsDiscovered,
          services_discovered: servicesDiscovered,
          pages_js_rendered: counts.pagesJsRendered ?? 0,
          pages_js_render_attempted: counts.pagesJsRenderAttempted ?? 0,
          pages_js_render_failed: counts.pagesJsRenderFailed ?? 0,
          js_render_errors: counts.jsRenderErrors ?? [],
          js_render_error_details: counts.jsRenderErrorDetails ?? [],
          js_render_launch_detail: counts.jsRenderLaunchDetail ?? null,
          js_render_mode: counts.jsRenderMode ?? 'off',
          scan_engine: counts.scanEngine ?? 'SCRAPE',
          extractor_version: counts.extractorVersion ?? null,
          previous_extractor_version: counts.previousExtractorVersion ?? null,
          pages_refetched_extractor_upgrade: counts.pagesRefetchedExtractorUpgrade ?? 0,
          js_render_decision_reasons: counts.jsRenderDecisionReasons ?? {},
          js_render_budget: counts.jsRenderBudgetInitial ?? null,
          pages_js_render_not_adopted: counts.pagesJsRenderNotAdopted ?? 0,
          catalog_platform: counts.catalog?.platform ?? null,
          catalog_platform_products: counts.catalog?.platformProducts ?? 0,
          catalog_platform_error: counts.catalog?.platformError ?? null,
          products_with_media: counts.catalog?.productsWithMedia ?? 0,
          product_media_imported: counts.catalog?.productMediaImported ?? 0,
          products_persisted: counts.catalog?.productsPersisted ?? 0,
          js_render_adopted: counts.pagesJsRendered ?? 0,
          stop_reason: counts.stopReason ?? 'queue_empty',
          urls_from_home_bootstrap:
            typeof counts.urlsFromHomeBootstrap === 'number' ? counts.urlsFromHomeBootstrap : 0,
          sitemap_urls_queued:
            typeof counts.urlsFromSitemap === 'number' ? counts.urlsFromSitemap : 0,
          sitemap_documents_fetched:
            typeof counts.sitemapDocumentsFetched === 'number'
              ? counts.sitemapDocumentsFetched
              : typeof liveCoverage.sitemap_documents_fetched === 'number'
                ? liveCoverage.sitemap_documents_fetched
                : 0,
          failed_pages: counts.failedPageSamples ?? [],
          skipped_pages: counts.skippedPageSamples ?? [],
          product_source_counts: counts.productSourceCounts ?? {},
          embedded_state_products:
            (counts.productSourceCounts?.EMBEDDED_STATE ?? 0) +
            (counts.productSourceCounts?.HYDRATION_JSON ?? 0),
          json_api_products: counts.productSourceCounts?.JSON_API ?? 0,
          json_api_endpoints_discovered: counts.jsonApiEndpointsDiscovered ?? 0,
          json_api_endpoints_tried: counts.jsonApiEndpointsTried ?? 0,
          json_api_endpoints_failed: counts.jsonApiEndpointsFailed ?? 0,
          json_api_bundles_fetched: counts.jsonApiBundlesFetched ?? 0,
          json_api_failures: counts.jsonApiFailures ?? [],
          json_api_patterns_seen: counts.jsonApiPatternsSeen ?? 0,
          json_api_rejected_cross_origin: counts.jsonApiRejectedCrossOrigin ?? 0,
          catalog_rejected_store_locations: counts.catalog?.rejectedStoreLocations ?? 0,
          catalog_incomplete_products: counts.catalog?.incompleteProducts ?? 0,
          catalog_incomplete_reasons: counts.catalog?.incompleteReasons ?? {},
          coverage_report: counts.coverageReport ?? null,
          differential: counts.differential ?? null,
          inventory_urls: counts.inventoryUrls ?? 0,
          pages_unchanged: counts.pagesUnchanged ?? 0,
          frontier_remaining: counts.frontierRemaining ?? 0,
          required_missing: usable
            ? []
            : [
                ...new Set(
                  observations
                    .filter((o) => isRequiredForApproval(o.fieldKey) && o.isUnknown)
                    .map((o: { fieldKey: string }) => o.fieldKey),
                ),
              ],
          // One chip per field with its page count, not one chip per page.
          unknown_fields: [
            ...new Set(
              observations
                .filter((o: { isUnknown: boolean }) => o.isUnknown)
                .map((o: { fieldKey: string }) => o.fieldKey),
            ),
          ],
          unknown_field_counts: Object.fromEntries(
            [
              ...new Set(
                observations
                  .filter((o: { isUnknown: boolean }) => o.isUnknown)
                  .map((o: { fieldKey: string }) => o.fieldKey),
              ),
            ].map((key) => [
              key,
              observations.filter(
                (o: { isUnknown: boolean; fieldKey: string }) => o.isUnknown && o.fieldKey === key,
              ).length,
            ]),
          ),
          scanner_intelligence: counts.scannerIntelligence ?? null,
          scan_stages: counts.stages ?? liveCoverage.scan_stages ?? null,
          stage_plan: counts.stagePlan ?? null,
          planned_total: counts.stagePlan?.planned_total ?? liveCoverage.planned_total ?? null,
          hard_deadline_ms:
            counts.stagePlan?.hard_deadline_ms ?? liveCoverage.hard_deadline_ms ?? null,
          ai_availability: brandAiAvailabilityAfterScanComplete(),
        };

        const authorizedBeforeComplete = await reauthz(jobRun.tenantId, jobRun.actorUserId);
        if (!authorizedBeforeComplete) {
          await prisma.jobRun.update({
            where: { id: jobRun.id },
            data: {
              status: 'DEAD',
              errorCode: 'PERMISSION_DENIED',
              errorDetail: 'membership inactive or missing brand.scan.control',
              finishedAt: new Date(),
            },
          });
          await prisma.scanAttempt.update({
            where: { id: scan.id },
            data: { status: 'FAILED', errorCode: 'PERMISSION_DENIED', finishedAt: new Date() },
          });
          throw new Error('worker reauthz failed before completion');
        }

        const beforeComplete = await prisma.scanAttempt.findUnique({ where: { id: scan.id } });
        if (beforeComplete?.cancelRequestedAt || beforeComplete?.status === 'CANCELLED') {
          await markScanCancelled(prisma, scan.id, jobRun.id);
          return { ok: true, cancelled: true };
        }

        const finalStatus = usable ? 'PARTIAL' : counts.pagesFetched > 0 ? 'PARTIAL' : 'FAILED';
        const aiAvailability = brandAiAvailabilityAfterScanComplete();

        if (
          !(await advanceScanIfActive(prisma, scan.id, {
            status: finalStatus,
            progressPercent: 100,
            pagesFetched: counts.pagesFetched,
            pagesFailed: counts.pagesFailed,
            pagesSkipped: counts.pagesSkipped,
            coverageJson: JSON.stringify(coverage),
            aiAvailability,
            finishedAt: new Date(),
          }))
        ) {
          const current = await prisma.scanAttempt.findUnique({
            where: { id: scan.id },
            select: { status: true },
          });
          if (current && ['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(current.status)) {
            return { ok: true, skipped: true, status: current.status };
          }
          await markScanCancelled(prisma, scan.id, jobRun.id);
          return { ok: true, cancelled: true };
        }

        if (usable || counts.pagesFetched > 0) {
          const profileVersionId = await createProfileDraftFromScan({
            tenantId: scan.tenantId,
            brandId: scan.brandId,
            scanAttemptId: scan.id,
            aiAvailability,
            coverageSnapshot: coverage,
          });
          await prisma.brandWorkspace.update({
            where: { id: scan.brandId },
            data: { status: brand?.status === 'READY_TO_SCAN' ? 'ACTIVE' : brand?.status },
          });
          if (scan.tenantId) {
            try {
              await enqueueBrandAnalysis({
                tenantId: scan.tenantId,
                brandId: scan.brandId,
                scanAttemptId: scan.id,
                profileVersionId,
                actorUserId: jobRun.actorUserId ?? scan.actorUserId,
                correlationId: jobRun.correlationId,
              });
            } catch (enqueueError) {
              // Never fail a completed crawl because analysis enqueue broke,
              // and never leave NOT_REQUESTED with no reason (live 2026-12-16).
              log.error(
                { err: enqueueError, scanId: scan.id },
                'brand analysis enqueue failed after scan completion',
              );
              await prisma.scanAttempt
                .updateMany({
                  where: { id: scan.id, tenantId: scan.tenantId },
                  data: {
                    analysisStatus: 'FAILED',
                    analysisErrorCode: 'ENQUEUE_FAILED',
                  },
                })
                .catch(() => undefined);
              await prisma.profileVersion
                .updateMany({
                  where: { id: profileVersionId, tenantId: scan.tenantId },
                  data: { analysisStatus: 'FAILED' },
                })
                .catch(() => undefined);
            }
          }
        }

        await prisma.jobRun.update({
          where: { id: jobRun.id },
          data: {
            status: finalStatus === 'FAILED' ? 'FAILED' : 'SUCCEEDED',
            finishedAt: new Date(),
          },
        });

        return { ok: true, status: finalStatus, job_run_id: jobRun.id };
      } catch (error) {
        if (isScanCancelledError(error)) {
          if (jobRunId && data.scan_attempt_id) {
            await markScanCancelled(prisma, data.scan_attempt_id, jobRunId).catch(() => undefined);
          }
          return { ok: true, cancelled: true };
        }
        const attempts = Number(job.opts.attempts ?? 1);
        const finalAttempt = job.attemptsMade + 1 >= attempts;
        if (finalAttempt && jobRunId && data.scan_attempt_id) {
          try {
            await markIngestionFailed(prisma, data.scan_attempt_id, jobRunId, error);
          } catch (finalizationError) {
            log.error(
              { err: finalizationError, scanId: data.scan_attempt_id, jobRunId },
              'failed to finalize ingestion failure',
            );
          }
        }
        throw error;
      } finally {
        await shutdownRenderedFetchBrowser().catch(() => undefined);
      }
    },
    {
      connection,
      prefix: process.env.BULLMQ_PREFIX || 'oma',
      concurrency: Math.min(
        4,
        Math.max(1, Number(process.env.BRAND_SCAN_WORKER_CONCURRENCY ?? 2) || 2),
      ),
      // BullMQ renews the lock while this process lives, so a long scan
      // does not need a 5-minute lock; a short lock means a process killed
      // by Render spin-down/restart is detected as stalled and requeued
      // from checkpoint within ~a minute instead of looking 'active'.
      lockDuration: Number(process.env.BULLMQ_INGESTION_LOCK_MS ?? 60_000),
      stalledInterval: Number(process.env.BULLMQ_INGESTION_STALLED_MS ?? 15_000),
      maxStalledCount: Number(process.env.BULLMQ_INGESTION_MAX_STALLED ?? 3),
    },
  );
}
