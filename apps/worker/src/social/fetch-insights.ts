import { getPrisma, upsertPostMetricSnapshot } from '@oma/db';
import {
  classifyInsightsError,
  createSocialAdapter,
  fromSocialEnum,
  INSIGHTS_RATE_LIMIT_DELAY_MS,
  insightsRetryDelayMs,
  insightsWindowClosed,
  nextInsightsFetchAt,
  tokenKeyFromEnv,
  type InsightsFetchStatus,
  type SocialNetworkCode,
} from '@oma/domain';
import { markNeedsReauth, pageForAdapter, type AdapterFactory } from './social-jobs';

/**
 * Insights coverage tick. Every PUBLISHED target is fetched on a post-age schedule (1h, 6h,
 * 24h, daily to D7, D14, D30; stories: dense reads before the 24h expiry). The query is a
 * catch-up sweep: anything due in the past (worker slept, deploy, outage) and any target that
 * was never enrolled (legacy rows, TikTok async publishes, imports) is picked up. Failures are
 * stored per target (status + last error) and backed off; token errors flag the account.
 */
export const INSIGHTS_BATCH = () => Number(process.env.SOCIAL_INSIGHTS_BATCH ?? 50);
/** Lease so two worker instances do not fetch the same target in parallel. */
export const INSIGHTS_CLAIM_LEASE_MS = 10 * 60_000;
/** Recheck interval for targets whose account is disconnected (resumes on reconnect too). */
export const INSIGHTS_DISCONNECTED_RECHECK_MS = 6 * 60 * 60_000;

type Deps = {
  now?: () => Date;
  adapterFor?: AdapterFactory;
  key?: Buffer | null;
  batch?: number;
  /** Flags the account NEEDS_REAUTH and alerts managers (overridable in tests). */
  onReauth?: (
    page: { id: string; tenantId: string; brandId: string; network: string },
    message: string,
    now: Date,
  ) => Promise<unknown>;
};

export type InsightsTickResult = {
  checked: number;
  updated: number;
  enrolled: number;
  failed: number;
  reauth: number;
  rateLimited: number;
  skipped: number;
};

type TargetUpdate = {
  insightsStatus: InsightsFetchStatus;
  nextInsightsAt: Date | null;
  lastInsightsError?: string | null;
  insightsFailureCount?: number;
  insightsJson?: string | null;
  lastInsightsAt?: Date;
};

export async function runInsightsTick(deps: Deps = {}): Promise<InsightsTickResult> {
  const now = deps.now?.() ?? new Date();
  const key = deps.key === undefined ? tokenKeyFromEnv() : deps.key;
  const adapterFor = deps.adapterFor ?? ((n: SocialNetworkCode) => createSocialAdapter(n));
  const onReauth = deps.onReauth ?? markNeedsReauth;
  const out: InsightsTickResult = {
    checked: 0,
    updated: 0,
    enrolled: 0,
    failed: 0,
    reauth: 0,
    rateLimited: 0,
    skipped: 0,
  };
  if (!key) return out;
  const prisma = getPrisma();
  const targets = await prisma.contentPublishTarget.findMany({
    where: {
      publishState: 'PUBLISHED',
      OR: [
        { nextInsightsAt: { lte: now } },
        // Catch-up: never enrolled (legacy rows, async publishes, anything published before
        // the schedule existed).
        { nextInsightsAt: null, insightsStatus: null },
        // Account was reconnected: resume immediately.
        { nextInsightsAt: null, insightsStatus: 'reauth', socialPage: { status: 'CONNECTED' } },
      ],
    },
    include: {
      socialPage: true,
      contentItem: {
        select: {
          brandId: true,
          publishedAt: true,
          brandProductId: true,
          discoveredProductId: true,
          contentType: true,
          channel: true,
          pillarKey: true,
        },
      },
    },
    take: deps.batch ?? INSIGHTS_BATCH(),
    orderBy: [{ nextInsightsAt: { sort: 'asc', nulls: 'first' } }, { publishedAt: 'desc' }],
  });

  // Account-level outcomes found this tick: siblings on the same page skip the API call.
  const pageBlocked = new Map<string, { kind: 'reauth' | 'rate_limited'; message: string }>();

  const save = (id: string, data: TargetUpdate) =>
    prisma.contentPublishTarget.update({ where: { id }, data });

  for (const target of targets) {
    out.checked++;
    const page = target.socialPage;
    const contentType = target.contentItem?.contentType
      ? String(target.contentItem.contentType)
      : null;
    const publishedAt = target.publishedAt ?? target.contentItem?.publishedAt ?? target.updatedAt;

    if (!target.externalPostId) {
      await save(target.id, {
        insightsStatus: 'no_external_id',
        nextInsightsAt: null,
        lastInsightsError: 'Published without a platform post id; insights cannot be fetched.',
      });
      out.skipped++;
      continue;
    }

    const network = page ? (fromSocialEnum(page.network) as SocialNetworkCode) : null;
    const adapter = network ? adapterFor(network) : null;
    if (!page || !adapter) {
      await save(target.id, {
        insightsStatus: 'reauth',
        nextInsightsAt: null,
        lastInsightsError: 'account_removed',
      });
      out.reauth++;
      continue;
    }
    if (network === 'whatsapp' || !adapter.fetchInsights) {
      await save(target.id, {
        insightsStatus: 'unsupported',
        nextInsightsAt: null,
        lastInsightsError: null,
      });
      out.skipped++;
      continue;
    }

    // A user pressed "refresh now" on the post card: fetch even if every schedule point is covered.
    const forced = target.insightsStatus === 'refresh_requested';

    // Not enrolled yet and the first point is in the future: just enroll (no API call).
    const due = nextInsightsFetchAt({
      publishedAt,
      lastFetchedAt: target.lastInsightsAt,
      contentType,
    });
    if (!forced && !target.insightsStatus && due && due.getTime() > now.getTime()) {
      await save(target.id, { insightsStatus: 'scheduled', nextInsightsAt: due });
      out.enrolled++;
      continue;
    }
    if (!forced && !due && target.lastInsightsAt) {
      await save(target.id, { insightsStatus: 'complete', nextInsightsAt: null });
      out.skipped++;
      continue;
    }

    if (page.status !== 'CONNECTED') {
      await save(target.id, {
        insightsStatus: 'reauth',
        nextInsightsAt: insightsWindowClosed({ publishedAt, contentType, now })
          ? null
          : new Date(now.getTime() + INSIGHTS_DISCONNECTED_RECHECK_MS),
        lastInsightsError: page.lastError || 'account_disconnected',
      });
      out.reauth++;
      continue;
    }

    const blocked = pageBlocked.get(page.id);
    if (blocked) {
      await save(target.id, blockedUpdate(blocked, now, target.insightsFailureCount));
      if (blocked.kind === 'reauth') out.reauth++;
      else out.rateLimited++;
      continue;
    }

    // Claim (lease) so a parallel worker skips it.
    const claim = await prisma.contentPublishTarget.updateMany({
      where: {
        id: target.id,
        nextInsightsAt: target.nextInsightsAt,
        lastInsightsAt: target.lastInsightsAt,
      },
      data: { nextInsightsAt: new Date(now.getTime() + INSIGHTS_CLAIM_LEASE_MS) },
    });
    if (claim.count !== 1) {
      out.skipped++;
      continue;
    }

    try {
      const insights = await adapter.fetchInsights(
        pageForAdapter(page, key),
        target.externalPostId,
        {
          contentType,
        },
      );
      if (!insights) {
        const failures = target.insightsFailureCount + 1;
        await save(target.id, {
          insightsStatus: 'no_data',
          lastInsightsError: 'The network returned no metrics for this post.',
          insightsFailureCount: failures,
          nextInsightsAt: retryAt(now, failures, publishedAt, contentType),
        });
        out.failed++;
        continue;
      }
      const insightsJson = JSON.stringify(insights);
      const next = nextInsightsFetchAt({ publishedAt, lastFetchedAt: now, contentType });
      await save(target.id, {
        insightsJson,
        lastInsightsAt: now,
        insightsStatus: next ? 'ok' : 'complete',
        nextInsightsAt:
          next && next.getTime() <= now.getTime() ? new Date(now.getTime() + 60_000) : next,
        lastInsightsError: null,
        insightsFailureCount: 0,
      });
      await upsertPostMetricSnapshot({
        tenantId: target.tenantId,
        brandId: target.contentItem?.brandId ?? page.brandId ?? '',
        socialPageId: target.socialPageId,
        publishTargetId: target.id,
        contentItemId: target.contentItemId,
        externalPostId: target.externalPostId,
        publishedAt,
        insightsJson,
        capturedAt: now,
        // Phase 3 attribution. The target's own network is the platform.
        attribution: {
          brandProductId: target.contentItem?.brandProductId ?? null,
          discoveredProductId: target.contentItem?.discoveredProductId ?? null,
          contentType,
          channel: network || target.contentItem?.channel || null,
          pillarKey: target.contentItem?.pillarKey ?? null,
        },
      }).catch(() => false);
      out.updated++;
    } catch (error) {
      const { kind, message } = classifyInsightsError(error);
      if (kind === 'reauth') {
        pageBlocked.set(page.id, { kind, message });
        await onReauth(page, message, now).catch(() => undefined);
        await save(target.id, blockedUpdate({ kind, message }, now, target.insightsFailureCount));
        out.reauth++;
      } else if (kind === 'rate_limited') {
        pageBlocked.set(page.id, { kind, message });
        await save(target.id, blockedUpdate({ kind, message }, now, target.insightsFailureCount));
        out.rateLimited++;
      } else {
        const failures = target.insightsFailureCount + 1;
        await save(target.id, {
          insightsStatus: kind === 'permission' ? 'permission' : 'failed',
          lastInsightsError: message,
          insightsFailureCount: failures,
          nextInsightsAt: retryAt(now, failures, publishedAt, contentType),
        });
        out.failed++;
      }
    }
  }
  return out;
}

function retryAt(now: Date, failures: number, publishedAt: Date, contentType: string | null) {
  if (failures >= 3 && insightsWindowClosed({ publishedAt, contentType, now })) return null;
  return new Date(now.getTime() + insightsRetryDelayMs(failures));
}

function blockedUpdate(
  blocked: { kind: 'reauth' | 'rate_limited'; message: string },
  now: Date,
  failures: number,
): TargetUpdate {
  if (blocked.kind === 'reauth') {
    // Resumes when the account is reconnected (catch-up query) — no polling meanwhile.
    return { insightsStatus: 'reauth', nextInsightsAt: null, lastInsightsError: blocked.message };
  }
  return {
    insightsStatus: 'rate_limited',
    lastInsightsError: blocked.message,
    insightsFailureCount: failures + 1,
    nextInsightsAt: new Date(
      now.getTime() + Math.max(INSIGHTS_RATE_LIMIT_DELAY_MS, insightsRetryDelayMs(failures + 1)),
    ),
  };
}
