import { createLogger } from '@oma/observability';
import { Worker, type Job, Queue } from 'bullmq';
import type IORedis from 'ioredis';
import { getPrisma, recordListeningSourceRuns } from '@oma/db';
import { newId, safeSourceError } from '@oma/domain';
import { collectCompetitorAccount } from '../competitor/competitor-collector';
import { collectCompetitorPosts } from '../competitor/competitor-posts';

const log = createLogger('competitor-analytics-processor');
type JobPayload = { tenantId: string; accountId: string };

export function startCompetitorAnalyticsProcessor(connection: IORedis) {
  const worker = new Worker<JobPayload>(
    'competitor-analytics',
    async (job: Job<JobPayload>) => {
      const account = await getPrisma().competitorAccount.findFirst({
        where: {
          id: job.data.accountId,
          isActive: true,
          competitor: { tenantId: job.data.tenantId },
        },
        include: { competitor: { select: { name: true, brandId: true } } },
      });
      if (!account) return;
      await getPrisma().competitorAccount.update({
        where: { id: account.id },
        data: { syncStatus: 'RUNNING', lastSyncError: null },
      });
      try {
        const snapshot = await collectCompetitorAccount(account);
        await syncCompetitorPosts(job.data.tenantId, account);
        const capturedAt = new Date();
        await getPrisma().competitorMetricSnapshot.upsert({
          where: {
            competitorAccountId_capturedAt: { competitorAccountId: account.id, capturedAt },
          },
          create: {
            id: newId(),
            competitorAccountId: account.id,
            capturedAt,
            ...snapshot,
            contentTypeBreakdown: JSON.stringify(snapshot.contentTypeBreakdown),
          },
          update: {
            ...snapshot,
            contentTypeBreakdown: JSON.stringify(snapshot.contentTypeBreakdown),
          },
        });
        await getPrisma().competitorAccount.update({
          where: { id: account.id },
          data: { syncStatus: 'SUCCEEDED', lastSyncAt: capturedAt, lastSyncError: null },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 240) : 'collector_failed';
        await recordCompetitorSource(job.data.tenantId, account, 0, message);
        await getPrisma().competitorAccount.update({
          where: { id: account.id },
          data: { syncStatus: 'FAILED', lastSyncAt: new Date(), lastSyncError: message },
        });
        throw error;
      }
    },
    { connection, prefix: process.env.BULLMQ_PREFIX || 'oma', concurrency: 2 },
  );
  worker.on('failed', (job, err) =>
    log.error({ jobId: job?.id, err: String(err) }, 'competitor account sync failed'),
  );
  return worker;
}

type SyncAccount = {
  id: string;
  platform: string;
  handle: string | null;
  platformAccountId: string | null;
  competitor: { name: string; brandId: string | null };
};

function competitorSource(platform: string): string {
  return 'competitor_' + platform.toLowerCase();
}

async function recordCompetitorSource(
  tenantId: string,
  account: SyncAccount,
  fetched: number,
  error: string | null,
) {
  await recordListeningSourceRuns({
    tenantId,
    brandId: account.competitor.brandId,
    kind: 'COMPETITOR_ACCOUNT',
    refId: account.id,
    label: account.competitor.name,
    runs: [{ source: competitorSource(account.platform), fetched, error }],
  });
}

/**
 * Stores the competitor's recent own posts (text, format, posted time, engagement) and records
 * the source health. A post-fetch failure never fails the account sync: the account snapshot is
 * still stored and the content simply stays unavailable.
 */
export async function syncCompetitorPosts(
  tenantId: string,
  account: SyncAccount,
  collect: typeof collectCompetitorPosts = collectCompetitorPosts,
) {
  try {
    const posts = await collect(account);
    const prisma = getPrisma();
    for (const post of posts) {
      const data = {
        contentType: post.format,
        publishedAt: post.publishedAt,
        likes: post.likes,
        comments: post.comments,
        shares: post.shares,
        views: post.views,
        permalink: post.permalink,
        text: post.text,
      };
      await prisma.competitorPost.upsert({
        where: {
          competitorAccountId_platformPostId: {
            competitorAccountId: account.id,
            platformPostId: post.platformPostId,
          },
        },
        create: {
          id: newId(),
          competitorAccountId: account.id,
          platformPostId: post.platformPostId,
          ...data,
        },
        update: data,
      });
    }
    await recordCompetitorSource(tenantId, account, posts.length, null);
  } catch (error) {
    await recordCompetitorSource(tenantId, account, 0, safeSourceError(error));
  }
}

export async function tickCompetitorAnalytics(connection: IORedis) {
  const cutoff = new Date(Date.now() - 23 * 60 * 60 * 1000);
  const accounts = await getPrisma().competitorAccount.findMany({
    where: {
      isActive: true,
      OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: cutoff } }, { syncStatus: 'FAILED' }],
      competitor: { tenantId: { not: '' } },
    },
    select: { id: true, competitor: { select: { tenantId: true } } },
    take: 500,
  });
  if (!accounts.length) return 0;
  const queue = new Queue('competitor-analytics', {
    connection,
    prefix: process.env.BULLMQ_PREFIX || 'oma',
  });
  let queued = 0;
  for (const account of accounts) {
    try {
      await getPrisma().competitorAccount.update({
        where: { id: account.id },
        data: { syncStatus: 'QUEUED' },
      });
      await queue.add(
        'competitor.account.sync',
        { tenantId: account.competitor.tenantId, accountId: account.id },
        {
          jobId: `competitor-daily-${account.id}-${new Date().toISOString().slice(0, 10)}`,
          removeOnComplete: true,
          attempts: 2,
        },
      );
      queued += 1;
    } catch {
      await getPrisma().competitorAccount.update({
        where: { id: account.id },
        data: { syncStatus: 'FAILED', lastSyncError: 'queue_unavailable' },
      });
    }
  }
  await queue.close().catch(() => undefined);
  return queued;
}
