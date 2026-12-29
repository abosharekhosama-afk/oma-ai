import { createLogger } from '@oma/observability';
import { createServer } from 'node:http';
import { publishPendingOutbox } from './processors/outbox.publisher';
import { startMailProcessor } from './processors/mail.processor';
import { startIngestionProcessor } from './processors/ingestion.processor';
import { startAnalysisProcessor } from './processors/analysis.processor';
import { startAiProcessor } from './processors/ai.processor';
import IORedis from 'ioredis';
import { WorkerModule } from './worker.module';
import { startSocialProcessor } from './processors/social.processor';
import { startSocialJobs } from './social/social-jobs';
import { startMediaJobs } from './media/media-jobs';
import { startInboxProcessor } from './processors/inbox.processor';
import { startListeningProcessor, tickListeningRules } from './processors/listening.processor';
import {
  startCompetitorAnalyticsProcessor,
  tickCompetitorAnalytics,
} from './processors/competitor-analytics.processor';
import { startCatalogProcessor } from './processors/catalog.processor';
import { startWorkerHeartbeat } from './platform/worker-heartbeat';
import { Queue } from 'bullmq';

const log = createLogger('worker');

async function main() {
  const mailProvider =
    process.env.MAIL_PROVIDER?.trim().toLowerCase() ||
    (process.env.RESEND_API_KEY?.trim() ? 'resend' : '') ||
    (process.env.BREVO_API_KEY?.trim() ? 'brevo' : '') ||
    'console';
  log.info(
    {
      mailProvider,
      mailFromConfigured: Boolean(process.env.MAIL_FROM?.trim()),
      resendKeyConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
      brevoKeyConfigured: Boolean(process.env.BREVO_API_KEY?.trim()),
      socialEncryptionConfigured: Boolean(process.env.SOCIAL_TOKEN_ENCRYPTION_KEY?.trim()),
      socialOAuthBaseConfigured: Boolean(process.env.SOCIAL_OAUTH_REDIRECT_BASE?.trim()),
    },
    'worker integration configuration',
  );
  const { resolveAiEngineStatus } = await import('@oma/domain');
  const aiStatus = resolveAiEngineStatus();
  log.info(
    {
      aiProvider: aiStatus.provider,
      aiAvailability: aiStatus.availability,
      aiReason: aiStatus.reason,
      aiMissingConfig: aiStatus.missingConfig,
    },
    'worker ai engine configuration (must match API service env)',
  );
  const connection = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
  });
  startWorkerHeartbeat(connection);
  // Tracked for graceful shutdown: Render (web or worker service) sends
  // SIGTERM on deploy/restart/spin-down; without a handler the process was
  // killed mid-job and BullMQ jobs stayed 'active' until lock expiry.
  const bullWorkers: Array<{ close: () => Promise<void> }> = [];
  const outboxTickMs = Number(process.env.WORKER_OUTBOX_TICK_MS ?? '1500');
  bullWorkers.push(startMailProcessor(connection));
  bullWorkers.push(startSocialProcessor(connection));
  bullWorkers.push(startIngestionProcessor(connection));
  const scanRecoveryMs = Number(process.env.BRAND_SCAN_RECOVERY_TICK_MS ?? 45_000);
  setTimeout(() => {
    void import('./brand/scan-ingestion-recovery')
      .then(({ tickStalledBrandScans }) => tickStalledBrandScans(connection))
      .catch((err) => log.error({ err: String(err) }, 'initial scan recovery tick failed'));
  }, 15_000);
  setInterval(
    () => {
      void import('./brand/scan-ingestion-recovery')
        .then(({ tickStalledBrandScans }) => tickStalledBrandScans(connection))
        .catch((err) => log.error({ err: String(err) }, 'scan recovery tick failed'));
    },
    Number.isFinite(scanRecoveryMs) && scanRecoveryMs >= 15_000 ? scanRecoveryMs : 45_000,
  );
  // DEC-029 4.6: weekly Search Console rank snapshot (live mode only; SEO_WEEKLY_SYNC=false disables).
  const seoWeekly = () =>
    void import('./brand/seo-weekly-sync')
      .then(({ runSeoWeeklySync }) => runSeoWeeklySync())
      .then((res) => {
        if (!res.skipped) log.info(res, 'seo weekly sync tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'seo weekly sync failed'));
  setTimeout(seoWeekly, 60_000);
  setInterval(seoWeekly, 6 * 60 * 60 * 1000);
  // Content loop phase 3: pre-generate next week's product picks from performance feedback
  // (WEEKLY_PICKS_AUTO_SYNC=false disables; quiet unless something was generated or failed).
  const weeklyPicks = () =>
    void import('./brand/weekly-picks-sync')
      .then(({ runWeeklyPicksSync }) => runWeeklyPicksSync())
      .then((res) => {
        if (!res.skipped && (res.generated || res.failed)) log.info(res, 'weekly picks sync tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'weekly picks sync failed'));
  setTimeout(weeklyPicks, 2 * 60_000);
  setInterval(weeklyPicks, 6 * 60 * 60 * 1000);
  // Listening: weekly topic / question / complaint clusters. DB-state driven, so the first tick
  // after boot catches up anything missed (LISTENING_TOPICS_JOB=false disables).
  const listeningTopics = () =>
    void import('./listening/topics-job')
      .then(({ runListeningTopicsTick }) => runListeningTopicsTick())
      .then((res) => {
        if (!res.skipped && (res.computed || res.failed)) log.info(res, 'listening topics tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'listening topics tick failed'));
  setTimeout(listeningTopics, 3 * 60_000);
  setInterval(listeningTopics, 6 * 60 * 60 * 1000);
  // Listening: AI sentiment for unclear NEW mentions (batched, per-brand daily cap, cached;
  // skipped silently unless live AI is configured; LISTENING_AI_SENTIMENT=false disables).
  const listeningSentimentAi = () =>
    void import('./listening/sentiment-ai')
      .then(({ runListeningSentimentAiTick }) => runListeningSentimentAiTick())
      .then((res) => {
        if (!res.skipped && (res.relabelled || res.failedBatches)) {
          log.info(res, 'listening sentiment ai tick');
        }
      })
      .catch((err) => log.error({ err: String(err) }, 'listening sentiment ai tick failed'));
  setTimeout(listeningSentimentAi, 4 * 60_000);
  setInterval(listeningSentimentAi, 15 * 60_000);
  // Listening: source health re-evaluation + weekly in-app notice to brand admins for sources that
  // returned nothing for 7 days or keep erroring (at most once per source per week).
  const listeningSourceHealth = () =>
    void import('./listening/source-health-job')
      .then(({ runListeningSourceHealthTick }) => runListeningSourceHealthTick())
      .then((res) => {
        if (res.notifiedSources) log.info(res, 'listening source health tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'listening source health tick failed'));
  setTimeout(listeningSourceHealth, 5 * 60_000);
  setInterval(listeningSourceHealth, 60 * 60 * 1000);
  // Listening: weekly Google Trends interest for product categories/keywords. DB-state driven
  // (catches up after downtime); GOOGLE_TRENDS_JOB=false disables, SERPAPI_KEY optional.
  const listeningTrends = () =>
    void import('./listening/trends-job')
      .then(({ runListeningTrendsTick }) => runListeningTrendsTick())
      .then((res) => {
        if (!res.skipped && (res.fetched || res.failed)) log.info(res, 'listening trends tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'listening trends tick failed'));
  setTimeout(listeningTrends, 6 * 60_000);
  setInterval(listeningTrends, 6 * 60 * 60 * 1000);
  // Content phase 3: hook/CTA tags for posts saved outside the API path + AI for unclear hooks
  // (background AI: stops first when the brand's weekly AI budget is used up).
  const hookTagging = () =>
    void import('./content/hook-tagging-job')
      .then(({ runHookTaggingTick }) => runHookTaggingTick())
      .then((res) => {
        if (res.ruleTagged || res.aiTagged) log.info(res, 'content hook tagging tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'content hook tagging tick failed'));
  setTimeout(hookTagging, 7 * 60_000);
  setInterval(hookTagging, 30 * 60 * 1000);
  // Content phase 3: auto-mark A/B caption test winners by D7 score.
  const abWinners = () =>
    void import('./content/ab-winner-job')
      .then(({ runAbWinnerTick }) => runAbWinnerTick())
      .then((res) => {
        if (res.decided) log.info(res, 'ab winner tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'ab winner tick failed'));
  setTimeout(abWinners, 8 * 60_000);
  setInterval(abWinners, 6 * 60 * 60 * 1000);
  // DEC-029 4.8: daily read-only Meta Ads insights (META_ADS_MODE=live only).
  const metaAdsDaily = () =>
    void import('./brand/meta-ads-daily-sync')
      .then(({ runMetaAdsDailySync }) => runMetaAdsDailySync())
      .then((res) => {
        if (!res.skipped) log.info(res, 'meta ads daily sync tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'meta ads daily sync failed'));
  setTimeout(metaAdsDaily, 90_000);
  setInterval(metaAdsDaily, 3 * 60 * 60 * 1000);
  // Ads & Promotion: provider campaign import + metrics sync for connected links.
  const adsProviderSync = () =>
    void import('./brand/ads-provider-sync')
      .then(({ runAdsProviderSync }) => runAdsProviderSync())
      .then((res) => {
        if (res.targets) log.info(res, 'ads provider sync tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'ads provider sync failed'));
  setTimeout(adsProviderSync, 150_000);
  setInterval(adsProviderSync, 3 * 60 * 60 * 1000);
  bullWorkers.push(startAnalysisProcessor(connection));
  bullWorkers.push(startAiProcessor(connection));
  bullWorkers.push(startInboxProcessor(connection));
  bullWorkers.push(startListeningProcessor(connection));
  bullWorkers.push(startCompetitorAnalyticsProcessor(connection));
  bullWorkers.push(startCatalogProcessor(connection));
  setInterval(
    () => {
      void publishPendingOutbox(connection).catch((err) => {
        // Database outages are transient in managed environments. Do not let an
        // unhandled rejection terminate the worker; the next tick retries.
        log.error({ err: String(err) }, 'outbox tick failed; will retry');
      });
    },
    Number.isFinite(outboxTickMs) && outboxTickMs >= 500 ? outboxTickMs : 1500,
  );
  // Real social publishing + token refresh (no-op until SOCIAL_TOKEN_ENCRYPTION_KEY is set).
  startSocialJobs(log, connection);
  startMediaJobs(log);

  // Poll live listening rules every 5 minutes
  const scheduleListening = async () => {
    try {
      const rules = await tickListeningRules();
      if (!rules.length) return;
      const q = new Queue('listening', {
        connection,
        prefix: process.env.BULLMQ_PREFIX || 'oma',
      });
      for (const r of rules) {
        try {
          await q.add(
            'listening.poll',
            { tenantId: r.tenantId, ruleId: r.id },
            { jobId: `listening-poll-${r.id}-${Date.now()}`, removeOnComplete: true },
          );
        } catch {
          /* duplicate / transient */
        }
      }
      await q.close().catch(() => undefined);
    } catch (err) {
      log.error({ err: String(err) }, 'listening schedule tick failed');
    }
  };
  setInterval(() => void scheduleListening(), 5 * 60 * 1000);

  const scheduleCompetitorAnalytics = () =>
    void tickCompetitorAnalytics(connection).catch((err) =>
      log.error({ err: String(err) }, 'competitor analytics schedule tick failed'),
    );
  setTimeout(scheduleCompetitorAnalytics, 30_000);
  setInterval(scheduleCompetitorAnalytics, 24 * 60 * 60 * 1000);

  const runListeningAlerts = async () => {
    try {
      const { evaluateListeningAlertsForYesterday } = await import('./listening/evaluate-alerts');
      const res = await evaluateListeningAlertsForYesterday(connection);
      log.info(res, 'listening alerts evaluated');
    } catch (err) {
      log.error({ err: String(err) }, 'listening alert evaluation failed');
    }
  };
  void runListeningAlerts();
  setInterval(() => void runListeningAlerts(), 24 * 60 * 60 * 1000);

  const scheduleInboxSync = async () => {
    try {
      const prisma = (await import('@oma/db')).getPrisma();
      const tenants = await prisma.socialPage.findMany({
        where: {
          status: 'CONNECTED',
          network: {
            in: ['FACEBOOK', 'INSTAGRAM', 'WHATSAPP', 'X', 'LINKEDIN', 'TIKTOK', 'REDDIT'],
          },
        },
        select: { tenantId: true },
        distinct: ['tenantId'],
      });
      if (!tenants.length) return;
      const q = new Queue('inbox', {
        connection,
        prefix: process.env.BULLMQ_PREFIX || 'oma',
      });
      for (const t of tenants) {
        try {
          await q.add(
            'inbox.sync',
            { tenantId: t.tenantId, requestedAt: new Date().toISOString() },
            { jobId: `inbox-sync-cron-${t.tenantId}-${Date.now()}`, removeOnComplete: true },
          );
        } catch {
          /* duplicate job */
        }
      }
      await q.close().catch(() => undefined);
    } catch (err) {
      log.error({ err: String(err) }, 'inbox sync schedule tick failed');
    }
  };
  setInterval(() => void scheduleInboxSync(), 10 * 60 * 1000);

  // Ads AI Intelligence: deterministic recompute for brands with active campaigns
  // (suggestions/warnings/insights + severe-warning notifications; never spends,
  // never calls an AI provider unattended; ADS_AI_JOB=false disables).
  const adsAi = () =>
    void import('./ads/ads-ai-job')
      .then(({ runAdsAiJobTick }) => runAdsAiJobTick())
      .then((res) => {
        if (!res.skipped && (res.computed || res.failed)) log.info(res, 'ads ai tick');
      })
      .catch((err) => log.error({ err: String(err) }, 'ads ai tick failed'));
  setTimeout(adsAi, 6 * 60_000);
  setInterval(adsAi, 6 * 60 * 60 * 1000);

  const scheduleApprovalReminders = async () => {
    try {
      const { tickApprovalReminders } = await import('./notifications/approval-reminders');
      await tickApprovalReminders();
    } catch (err) {
      log.error({ err: String(err) }, 'approval reminder tick failed');
    }
  };
  setTimeout(() => void scheduleApprovalReminders(), 20_000);
  setInterval(() => void scheduleApprovalReminders(), 6 * 60 * 60 * 1000);

  // Render WEB service (current deployment): the platform proxy only
  // reaches the process on $PORT and free instances spin down after
  // 15 minutes without inbound traffic. Binding a hard-coded 3002 meant
  // inbound requests (and wake-ups) could miss the process entirely, so
  // $PORT wins, WORKER_HEALTH_PORT is the local/override fallback.
  const healthPort = Number(process.env.PORT ?? process.env.WORKER_HEALTH_PORT ?? 3002);
  const startedAt = Date.now();
  const health = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'oma-worker',
        uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    health.once('error', reject);
    const host = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
    health.listen(healthPort, host, () => resolve());
  });

  log.info(
    { module: WorkerModule.name, queues: WorkerModule.queues, healthPort },
    'worker started',
  );

  // Graceful shutdown within Render's SIGTERM grace window: stop taking
  // new jobs, give active jobs a bounded chance to checkpoint/finish,
  // then exit so locks are released and the watchdog/resume can requeue
  // from persisted checkpoint instead of waiting out a dead 'active' job.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.warn({ signal }, 'worker shutdown requested; closing queues');
    health.close();
    const graceMs = Math.min(
      25_000,
      Math.max(1_000, Number(process.env.WORKER_SHUTDOWN_GRACE_MS ?? 20_000) || 20_000),
    );
    const force = setTimeout(() => {
      log.warn({ graceMs }, 'worker shutdown grace elapsed; exiting for checkpoint resume');
      process.exit(0);
    }, graceMs);
    force.unref();
    void Promise.allSettled(bullWorkers.map((w) => w.close())).then(() => {
      clearTimeout(force);
      log.info('worker queues closed cleanly');
      process.exit(0);
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
