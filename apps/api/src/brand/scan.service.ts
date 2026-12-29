import { Injectable } from '@nestjs/common';
import { enqueueBrandAnalysis, getPrisma, tenantWhere, writeOutbox } from '@oma/db';
import {
  DomainError,
  canRetryScan,
  canResumeScan,
  catalogOfferingsFromDiscoveryRows,
  estimateCatalogContentRequests,
  isTerminalScanStatus,
  marketingSeedDeferThreshold,
  marketingSeedPathsEnabled,
  clampScanMaxPages,
  clampScanMaxDurationSeconds,
  isScanProgressStalled,
  resolveScanStagePlan,
  newId,
} from '@oma/domain';
import { billingService } from '../billing/billing.service';
import { AuditService } from '../audit/audit.service';
import { BrandService } from './brand.service';
import { wakeWorkerService } from './worker-wake';

type ScanConfig = {
  max_pages?: number;
  max_depth?: number;
  max_duration_seconds?: number;
};

@Injectable()
export class ScanService {
  constructor(
    private readonly audit: AuditService,
    private readonly brands: BrandService,
  ) {}

  defaultScanConfig() {
    const bounds = this.clampConfig(undefined);
    return {
      ...bounds,
      marketing_seeds_enabled: marketingSeedPathsEnabled(),
      marketing_seed_defer_min_sitemap_urls: marketingSeedDeferThreshold(),
    };
  }

  private clampConfig(config?: ScanConfig) {
    // Deep-stage smart cap: catalog-first means no scan needs a 10k-page
    // crawl to be useful; BRAND_SCAN_DEEP_MAX_PAGES raises it deliberately.
    const deepCap = Number(process.env.BRAND_SCAN_DEEP_MAX_PAGES ?? 2000) || 2000;
    const maxPages = Math.min(clampScanMaxPages(config?.max_pages, process.env), deepCap);
    const maxDepth = Math.min(config?.max_depth ?? Number(process.env.BRAND_MAX_DEPTH ?? 10), 20);
    const maxDuration = clampScanMaxDurationSeconds(config?.max_duration_seconds, process.env);
    return { max_pages: maxPages, max_depth: maxDepth, max_duration_seconds: maxDuration };
  }

  private serializeScan(scan: {
    id: string;
    status: string;
    progressPercent: number;
    pagesFetched: number;
    pagesFailed: number;
    pagesSkipped: number;
    aiAvailability: string;
    analysisStatus?: string;
    analysisErrorCode?: string | null;
    connectorMode: string;
    coverageJson: string | null;
    jobRunId: string;
    errorCode: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    progressUpdatedAt?: Date | null;
    errorDetail?: string | null;
  }) {
    const heartbeat = scan.progressUpdatedAt ?? scan.startedAt;
    const stalled = isScanProgressStalled(scan.status, heartbeat ?? null, {
      stallSeconds: Number(process.env.BRAND_SCAN_PROGRESS_STALE_SECONDS ?? 90),
    });
    const coverage = scan.coverageJson ? JSON.parse(scan.coverageJson) : null;
    return {
      id: scan.id,
      status: scan.status,
      stalled,
      progress_percent: scan.progressPercent,
      pages_fetched: scan.pagesFetched,
      pages_failed: scan.pagesFailed,
      pages_skipped: scan.pagesSkipped,
      ai_availability: scan.aiAvailability,
      analysis_status: scan.analysisStatus ?? 'NOT_REQUESTED',
      analysis_error_code: scan.analysisErrorCode ?? null,
      connector_mode: scan.connectorMode,
      coverage,
      pages_js_rendered:
        typeof coverage?.pages_js_rendered === 'number' ? coverage.pages_js_rendered : 0,
      product_media_imported:
        typeof coverage?.product_media_imported === 'number' ? coverage.product_media_imported : 0,
      job_run_id: scan.jobRunId,
      error_code: scan.errorCode,
      error_detail: scan.errorDetail ?? null,
      started_at: scan.startedAt?.toISOString() ?? null,
      finished_at: scan.finishedAt?.toISOString() ?? null,
      progress_updated_at:
        scan.progressUpdatedAt?.toISOString() ?? scan.startedAt?.toISOString() ?? null,
    };
  }

  /**
   * API-side watchdog: finalize a scan whose worker died (Render web
   * spin-down/restart) so it ends PARTIAL/FAILED on its own instead of
   * "crawling" forever. The worker tick cannot do this when the worker
   * itself is the thing that died; the scan-detail poll can. A heartbeat
   * older than stallSeconds * (maxRecoveryAttempts + 1) with no progress
   * is dead, not slow: every fetch attempt, catalog persist batch and
   * media batch refreshes the heartbeat while the worker lives.
   */
  private async maybeFinalizeStalledScan(
    tenantId: string,
    scan: {
      id: string;
      status: string;
      startedAt: Date | null;
      progressUpdatedAt?: Date | null;
      cancelRequestedAt?: Date | null;
      jobRunId: string;
      pagesFetched: number;
      coverageJson: string | null;
    },
  ): Promise<boolean> {
    if (isTerminalScanStatus(scan.status as never) || scan.cancelRequestedAt || !scan.startedAt) {
      return false;
    }
    const stallSeconds = Number(process.env.BRAND_SCAN_PROGRESS_STALE_SECONDS ?? 90) || 90;
    const maxAttempts = Number(process.env.BRAND_SCAN_MAX_RECOVERY_ATTEMPTS ?? 3) || 3;
    const heartbeatMs = (scan.progressUpdatedAt ?? scan.startedAt).getTime();
    const heartbeatAgeMs = Date.now() - heartbeatMs;
    const jobRun = await getPrisma().jobRun.findFirst({
      where: { id: scan.jobRunId },
      select: { id: true, payloadJson: true },
    });
    let cfg: ScanConfig | undefined;
    try {
      cfg = (JSON.parse(jobRun?.payloadJson ?? '{}') as { config?: ScanConfig }).config;
    } catch {
      cfg = undefined;
    }
    const plan = resolveScanStagePlan({
      startedAtMs: scan.startedAt.getTime(),
      config: cfg,
      env: process.env,
    });
    const pastDeadline = Date.now() >= plan.hardDeadlineMs;
    // A resume click gets one stall window to wake the worker and move
    // the crawl before the watchdog finalizes underneath it.
    let lastResumeMs = 0;
    try {
      const cov = scan.coverageJson ? JSON.parse(scan.coverageJson) : {};
      lastResumeMs = Date.parse(String(cov.last_resume_at ?? '')) || 0;
    } catch {
      lastResumeMs = 0;
    }
    const resumeGrace = lastResumeMs > 0 && Date.now() - lastResumeMs < stallSeconds * 1000;
    const heartbeatDead = !resumeGrace && heartbeatAgeMs > stallSeconds * (maxAttempts + 1) * 1000;
    if (!pastDeadline && !heartbeatDead) return false;
    await this.finalizeWatchdogScan(
      tenantId,
      scan,
      pastDeadline ? 'hard_deadline_exceeded' : 'stall_recovery_exhausted',
    );
    return true;
  }

  private async finalizeWatchdogScan(
    tenantId: string,
    scan: { id: string; jobRunId: string; pagesFetched: number; coverageJson: string | null },
    reason: 'hard_deadline_exceeded' | 'stall_recovery_exhausted',
  ): Promise<void> {
    const products = await getPrisma().discoveredProductService.count({
      where: { scanAttemptId: scan.id },
    });
    const usable = scan.pagesFetched > 0 || products > 0;
    let coverage: Record<string, unknown> = {};
    try {
      coverage = scan.coverageJson ? JSON.parse(scan.coverageJson) : {};
    } catch {
      coverage = {};
    }
    const stages = (coverage.scan_stages as Record<string, unknown> | undefined) ?? {};
    await getPrisma().scanAttempt.updateMany({
      where: {
        id: scan.id,
        status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
      },
      data: {
        status: usable ? 'PARTIAL' : 'FAILED',
        progressPercent: 100,
        finishedAt: new Date(),
        errorCode: reason === 'hard_deadline_exceeded' ? 'SCAN_HARD_DEADLINE' : 'SCAN_STALLED',
        coverageJson: JSON.stringify({
          ...coverage,
          products_discovered: products,
          watchdog: { reason, finalized_at: new Date().toISOString() },
          scan_stages: {
            catalog: stages.catalog ?? { state: products > 0 ? 'done' : 'partial' },
            products: stages.products ?? {
              state: products > 0 ? 'done' : 'partial',
              count: products,
            },
            profile: stages.profile ?? { state: 'partial' },
            deep: { state: 'partial', detail: reason },
          },
        }),
      },
    });
    await getPrisma()
      .jobRun.updateMany({
        where: { id: scan.jobRunId, status: { notIn: ['SUCCEEDED', 'CANCELLED'] } },
        data: { status: usable ? 'SUCCEEDED' : 'FAILED', finishedAt: new Date() },
      })
      .catch(() => undefined);
    const { cancelScanQueueJobs } = await import('./cancel-scan-jobs');
    await cancelScanQueueJobs({
      tenantId,
      scanAttemptId: scan.id,
      ingestionJobRunId: scan.jobRunId,
    }).catch(() => undefined);
  }

  async start(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    input: { trigger?: string; config?: ScanConfig },
    idempotencyKey: string,
    correlationId?: string,
  ) {
    await this.brands.assertBrandMutable(tenantId, brandId);
    const active = await this.brands.getActiveScanCount(tenantId, brandId);
    if (active > 0) {
      throw new DomainError('CONFLICT_STATE', 'Scan in progress', 409, 'errors.conflict_state');
    }

    const brand = await getPrisma().brandWorkspace.findFirstOrThrow({
      where: tenantWhere(tenantId, { id: brandId }),
    });
    if (!brand.primaryWebsiteSourceId) {
      throw new DomainError(
        'WEBSITE_NOT_CONNECTED',
        'No website connected',
        409,
        'errors.website_not_connected',
      );
    }
    const source = await getPrisma().websiteSource.findFirst({
      where: tenantWhere(tenantId, {
        id: brand.primaryWebsiteSourceId,
        validationStatus: 'VALID',
        replacedAt: null,
      }),
    });
    if (!source) {
      throw new DomainError(
        'WEBSITE_NOT_CONNECTED',
        'No valid website source',
        409,
        'errors.website_not_connected',
      );
    }

    const config = this.clampConfig(input.config);
    const jobRunId = newId();
    const scanId = newId();

    const result = await getPrisma().$transaction(async (tx) => {
      await tx.jobRun.create({
        data: {
          id: jobRunId,
          tenantId,
          queue: 'ingestion',
          jobType: 'ingestion.scan',
          status: 'QUEUED',
          payloadJson: JSON.stringify({ scan_attempt_id: scanId, brand_id: brandId, config }),
          actorUserId,
          correlationId,
          idempotencyKey,
        },
      });
      const scan = await tx.scanAttempt.create({
        data: {
          id: scanId,
          tenantId,
          brandId,
          websiteSourceId: source.id,
          status: 'QUEUED',
          trigger: (input.trigger as 'START' | 'RETRY' | 'RESCAN') ?? 'START',
          jobRunId,
          idempotencyKey,
          actorUserId,
          correlationId,
          aiAvailability: 'NOT_CONFIGURED',
        },
      });
      await writeOutbox(tx, {
        tenantId,
        eventType: 'ingestion.scan.started',
        payload: {
          jobRunId,
          scanAttemptId: scanId,
          tenantId,
          brandId,
          actorUserId,
          correlationId,
          idempotencyKey,
          config,
        },
      });
      return scan;
    });

    // Worker-as-web-service: an asleep instance never consumes the queue
    // until an inbound request wakes it (see worker-wake.ts).
    wakeWorkerService();
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'brand.scan.started',
      targetType: 'ScanAttempt',
      targetId: result.id,
      correlationId,
    });

    return {
      data: {
        scan_attempt_id: result.id,
        job_run_id: result.jobRunId,
        status: result.status,
        progress_percent: result.progressPercent,
        ai_availability: result.aiAvailability,
      },
    };
  }

  async get(tenantId: string, brandId: string, scanId: string) {
    const scan = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    if (!scan) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    // Dead-worker watchdog on the poll path: a scan whose heartbeat died
    // (Render spin-down) finalizes PARTIAL here instead of crawling forever.
    if (await this.maybeFinalizeStalledScan(tenantId, scan).catch(() => false)) {
      const after = await getPrisma().scanAttempt.findFirst({
        where: tenantWhere(tenantId, { id: scanId, brandId }),
      });
      if (after) Object.assign(scan, after);
    }
    const profile = await getPrisma().profileVersion.findFirst({
      where: tenantWhere(tenantId, { scanAttemptId: scanId }),
      orderBy: { createdAt: 'desc' },
    });
    const [pagesDiscovered, productsDiscovered, servicesDiscovered, catalogRows] =
      await Promise.all([
        getPrisma().discoveredPage.count({
          where: tenantWhere(tenantId, { scanAttemptId: scanId }),
        }),
        getPrisma().discoveredProductService.count({
          where: tenantWhere(tenantId, { scanAttemptId: scanId, kind: 'PRODUCT' }),
        }),
        getPrisma().discoveredProductService.count({
          where: tenantWhere(tenantId, { scanAttemptId: scanId, kind: 'SERVICE' }),
        }),
        // Perf: polling target — select only mapped fields, cap rows.
        getPrisma().discoveredProductService.findMany({
          where: tenantWhere(tenantId, { scanAttemptId: scanId }),
          orderBy: { name: 'asc' },
          take: 1000,
          select: {
            id: true,
            kind: true,
            name: true,
            description: true,
            category: true,
            priceAmount: true,
            priceCurrency: true,
          },
        }),
      ]);
    const catalogOfferings = catalogOfferingsFromDiscoveryRows(catalogRows);
    const serialized = this.serializeScan(scan);
    // Counter reconciliation: coverage snapshot counters go stale while the
    // crawl runs (live: discovery 39 vs 370 rows). DB counts are truth.
    if (serialized.coverage && typeof serialized.coverage === 'object') {
      const cov = serialized.coverage as Record<string, unknown>;
      cov.products_discovered = productsDiscovered;
      cov.services_discovered = servicesDiscovered;
      cov.pages_discovered = pagesDiscovered;
    }
    const coverageReport = (
      serialized.coverage as { coverage_report?: { total_accounted?: unknown } } | null
    )?.coverage_report;
    // Single source: coverage total includes skipped pages that have no
    // discoveredPage row (live 114 rows vs 116 accounted, 2026-12-16).
    const summaryPages =
      typeof coverageReport?.total_accounted === 'number'
        ? coverageReport.total_accounted
        : pagesDiscovered;
    return {
      data: {
        ...serialized,
        profile_version_id: profile?.id ?? null,
        discovery_summary: {
          pages: summaryPages,
          products: productsDiscovered,
          services: servicesDiscovered,
        },
        content_outlook: {
          catalog_items: catalogOfferings.length,
          product_names: catalogOfferings
            .filter((item) => item.kind === 'product')
            .slice(0, 12)
            .map((item) => item.name),
          service_names: catalogOfferings
            .filter((item) => item.kind === 'service')
            .slice(0, 8)
            .map((item) => item.name),
          estimated_organic_requests: estimateCatalogContentRequests(catalogOfferings, {
            organicEnabled: true,
            paidEnabled: false,
          }),
          estimated_paid_requests: estimateCatalogContentRequests(catalogOfferings, {
            organicEnabled: false,
            paidEnabled: true,
          }),
        },
      },
    };
  }

  async list(
    tenantId: string,
    brandId: string,
    query: { cursor?: string; limit?: number; status?: string },
  ) {
    const limit = Math.min(query.limit ?? 25, 100);
    const rows = await getPrisma().scanAttempt.findMany({
      where: tenantWhere(tenantId, {
        brandId,
        ...(query.status ? { status: query.status as never } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      }),
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    return {
      data: data.map((s) => this.serializeScan(s)),
      page: { next_cursor: hasMore ? (data[data.length - 1]?.id ?? null) : null, limit },
    };
  }

  async cancel(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    scanId: string,
    correlationId?: string,
  ) {
    const scan = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    if (!scan) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    if (isTerminalScanStatus(scan.status as never)) {
      return { data: this.serializeScan(scan) };
    }
    const updated = await getPrisma().$transaction(async (tx) => {
      const s = await tx.scanAttempt.update({
        where: { id: scanId },
        data: {
          cancelRequestedAt: new Date(),
          status: 'CANCELLED',
          finishedAt: new Date(),
        },
      });
      await tx.jobRun.updateMany({
        where: { id: scan.jobRunId, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { status: 'CANCELLED', finishedAt: new Date() },
      });
      return s;
    });
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'brand.scan.cancelled',
      targetType: 'ScanAttempt',
      targetId: scanId,
      correlationId,
    });
    if (scan.jobRunId) {
      const { cancelScanQueueJobs } = await import('./cancel-scan-jobs');
      await cancelScanQueueJobs({
        tenantId,
        scanAttemptId: scanId,
        ingestionJobRunId: scan.jobRunId,
      }).catch(() => undefined);
    }
    await getPrisma().scanAttempt.updateMany({
      where: { id: scanId, status: 'CANCELLED' },
      data: { analysisStatus: 'SKIPPED', progressPercent: 100 },
    });
    const after = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    return { data: this.serializeScan(after ?? updated) };
  }

  async resume(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    scanId: string,
    correlationId?: string,
  ) {
    const scan = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    if (!scan) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    const jobRun = scan.jobRunId
      ? await getPrisma().jobRun.findFirst({ where: { id: scan.jobRunId, tenantId } })
      : null;
    const stallSeconds = Number(process.env.BRAND_SCAN_PROGRESS_STALE_SECONDS ?? 90);
    // Hard deadline anchored at original start: past it, resume finalizes
    // PARTIAL/FAILED instead of granting another run (API-side, works when
    // the worker is dead). Before the deadline, resume wakes + requeues.
    if (scan.startedAt && !isTerminalScanStatus(scan.status as never) && !scan.cancelRequestedAt) {
      let cfg: ScanConfig | undefined;
      try {
        cfg = (JSON.parse(jobRun?.payloadJson ?? '{}') as { config?: ScanConfig }).config;
      } catch {
        cfg = undefined;
      }
      const plan = resolveScanStagePlan({
        startedAtMs: scan.startedAt.getTime(),
        config: cfg,
        env: process.env,
      });
      if (Date.now() >= plan.hardDeadlineMs) {
        await this.finalizeWatchdogScan(tenantId, scan, 'hard_deadline_exceeded');
        const after = await getPrisma().scanAttempt.findFirst({
          where: tenantWhere(tenantId, { id: scanId, brandId }),
        });
        return { data: this.serializeScan(after ?? scan) };
      }
    }
    if (
      !canResumeScan({
        status: scan.status,
        cancelRequestedAt: scan.cancelRequestedAt,
        progressUpdatedAt: scan.progressUpdatedAt,
        startedAt: scan.startedAt,
        jobRunStatus: jobRun?.status ?? null,
        stallSeconds,
      })
    ) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Scan cannot be resumed',
        409,
        'errors.conflict_state',
      );
    }
    if (!jobRun) {
      throw new DomainError('CONFLICT_STATE', 'Missing job run', 409, 'errors.conflict_state');
    }
    let config:
      { max_pages?: number; max_depth?: number; max_duration_seconds?: number } | undefined;
    try {
      const parsed = JSON.parse(jobRun.payloadJson ?? '{}') as { config?: typeof config };
      config = parsed.config;
    } catch {
      config = undefined;
    }
    const { requeueScanIngestionJob } = await import('./requeue-scan-ingestion');
    const result = await requeueScanIngestionJob({
      jobRunId: jobRun.id,
      tenantId,
      brandId,
      scanAttemptId: scan.id,
      actorUserId: jobRun.actorUserId ?? actorUserId,
      correlationId: jobRun.correlationId ?? correlationId ?? null,
      config,
      heartbeatAtMs: (scan.progressUpdatedAt ?? scan.startedAt)?.getTime() ?? null,
      stallSeconds,
    });
    if (!result.requeued && result.reason === 'redis_unavailable') {
      throw new DomainError('CONFLICT_STATE', 'Queue unavailable', 503, 'errors.conflict_state');
    }
    // The missing half of resume on a web-service worker: wake the
    // instance so it actually consumes the requeued job.
    wakeWorkerService();
    if (result.requeued) {
      let coverage: Record<string, unknown> = {};
      try {
        coverage = scan.coverageJson ? JSON.parse(scan.coverageJson) : {};
      } catch {
        coverage = {};
      }
      await getPrisma()
        .scanAttempt.updateMany({
          where: {
            id: scan.id,
            status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
          },
          data: {
            coverageJson: JSON.stringify({
              ...coverage,
              last_resume_at: new Date().toISOString(),
            }),
          },
        })
        .catch(() => undefined);
    }
    if (!result.requeued) {
      // Job already waiting/active but heartbeat dead: count the recovery
      // attempt (previously only successful requeues counted, so a dead
      // worker looped forever). Exhausted attempts finalize PARTIAL.
      let coverage: Record<string, unknown> = {};
      try {
        coverage = scan.coverageJson ? JSON.parse(scan.coverageJson) : {};
      } catch {
        coverage = {};
      }
      const attempts = (Number(coverage.recovery_attempts ?? 0) || 0) + 1;
      const maxAttempts = Number(process.env.BRAND_SCAN_MAX_RECOVERY_ATTEMPTS ?? 3) || 3;
      await getPrisma()
        .scanAttempt.updateMany({
          where: {
            id: scan.id,
            status: { notIn: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'] },
          },
          data: {
            coverageJson: JSON.stringify({
              ...coverage,
              recovery_attempts: attempts,
              last_resume_at: new Date().toISOString(),
            }),
          },
        })
        .catch(() => undefined);
      const heartbeatMs = (scan.progressUpdatedAt ?? scan.startedAt)?.getTime() ?? 0;
      if (attempts >= maxAttempts && Date.now() - heartbeatMs > stallSeconds * 1000) {
        await this.finalizeWatchdogScan(tenantId, scan, 'stall_recovery_exhausted');
      }
    }
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'brand.scan.resumed',
      targetType: 'ScanAttempt',
      targetId: scanId,
      correlationId,
      afterRef: result.reason ?? 'requeued',
    });
    const after = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    return { data: this.serializeScan(after ?? scan) };
  }

  async retry(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    scanId: string,
    input: { config?: ScanConfig },
    idempotencyKey: string,
    correlationId?: string,
  ) {
    const parent = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    if (!parent) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    if (!canRetryScan(parent.status as never)) {
      throw new DomainError('CONFLICT_STATE', 'Cannot retry scan', 409, 'errors.conflict_state');
    }
    const active = await this.brands.getActiveScanCount(tenantId, brandId);
    if (active > 0) {
      throw new DomainError('CONFLICT_STATE', 'Scan in progress', 409, 'errors.conflict_state');
    }

    const config = this.clampConfig(input.config);
    const jobRunId = newId();
    const newScanId = newId();

    const scan = await getPrisma().$transaction(async (tx) => {
      await tx.jobRun.create({
        data: {
          id: jobRunId,
          tenantId,
          queue: 'ingestion',
          jobType: 'ingestion.scan',
          status: 'QUEUED',
          payloadJson: JSON.stringify({
            scan_attempt_id: newScanId,
            brand_id: brandId,
            parent_attempt_id: scanId,
            config,
          }),
          actorUserId,
          correlationId,
          idempotencyKey,
        },
      });
      const created = await tx.scanAttempt.create({
        data: {
          id: newScanId,
          tenantId,
          brandId,
          websiteSourceId: parent.websiteSourceId,
          status: 'QUEUED',
          trigger: 'RETRY',
          parentAttemptId: scanId,
          jobRunId,
          idempotencyKey,
          actorUserId,
          correlationId,
          aiAvailability: 'NOT_CONFIGURED',
        },
      });
      await writeOutbox(tx, {
        tenantId,
        eventType: 'ingestion.scan.started',
        payload: {
          jobRunId,
          scanAttemptId: newScanId,
          tenantId,
          brandId,
          actorUserId,
          correlationId,
          idempotencyKey,
          config,
        },
      });
      return created;
    });

    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'brand.scan.retried',
      targetType: 'ScanAttempt',
      targetId: newScanId,
      beforeRef: scanId,
      correlationId,
    });

    return {
      data: {
        scan_attempt_id: scan.id,
        job_run_id: scan.jobRunId,
        status: scan.status,
        progress_percent: scan.progressPercent,
        ai_availability: scan.aiAvailability,
      },
    };
  }

  async requestAnalysis(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    scanId: string,
    idempotencyKey: string,
    correlationId?: string,
  ) {
    await billingService.assertFeature(tenantId, 'ai_assist');
    await this.brands.assertBrandMutable(tenantId, brandId);
    const scan = await getPrisma().scanAttempt.findFirst({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    if (!scan) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    if (!['SUCCEEDED', 'PARTIAL'].includes(scan.status)) {
      throw new DomainError(
        'CONFLICT_STATE',
        'AI analysis can only be run on a completed scan',
        409,
        'errors.conflict_state',
      );
    }
    const profile = await getPrisma().profileVersion.findFirst({
      where: tenantWhere(tenantId, { scanAttemptId: scanId }),
      orderBy: { createdAt: 'desc' },
    });
    if (!profile) {
      throw new DomainError(
        'CONFLICT_STATE',
        'No profile draft exists for this scan',
        409,
        'errors.conflict_state',
      );
    }
    if (profile.status === 'APPROVED' || profile.status === 'SUPERSEDED') {
      throw new DomainError(
        'APPROVED_VERSION_IMMUTABLE',
        'Approved versions cannot be modified by AI.',
        409,
        'errors.approved_immutable',
      );
    }
    const result = await enqueueBrandAnalysis({
      tenantId,
      brandId,
      scanAttemptId: scanId,
      profileVersionId: profile.id,
      actorUserId,
      correlationId,
      idempotencyKey,
    });
    if (!result.queued && result.reason === 'NOT_CONFIGURED') {
      throw new DomainError(
        'AI_NOT_CONFIGURED',
        'AI is not configured. Continue manually.',
        503,
        'errors.ai_not_configured',
        [{ manual_journey: true }],
      );
    }
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'brand.scan.analysis_requested',
      targetType: 'ScanAttempt',
      targetId: scanId,
      correlationId,
    });
    const updated = await getPrisma().scanAttempt.findFirstOrThrow({
      where: tenantWhere(tenantId, { id: scanId, brandId }),
    });
    return {
      data: {
        ...this.serializeScan(updated),
        profile_version_id: profile.id,
        job_run_id: result.jobRunId ?? updated.jobRunId,
        queued: result.queued,
      },
    };
  }
}
