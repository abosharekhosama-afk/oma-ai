import { getPrisma, upsertAccountDailySnapshot } from '@oma/db';
import {
  classifyInsightsError,
  createSocialAdapter,
  fromSocialEnum,
  INSIGHTS_RATE_LIMIT_DELAY_MS,
  insightsRetryDelayMs,
  tokenKeyFromEnv,
  type SocialNetworkCode,
} from '@oma/domain';
import { markNeedsReauth, pageForAdapter, type AdapterFactory } from './social-jobs';

/**
 * Phase 1 — daily account-level snapshots (followers, profile views, reach) per connected
 * account. Each account carries its own schedule (nextAccountInsightsAt): after a good read
 * the next one is due at 01:00 UTC the following day. The tick is a catch-up sweep (hourly +
 * shortly after boot) so a sleeping / redeploying worker never skips a day. Token errors flag
 * the account NEEDS_REAUTH (resumes on reconnect); rate limits and failures back off.
 */
export const ACCOUNT_SNAPSHOT_BATCH = () => Number(process.env.ACCOUNT_SNAPSHOT_BATCH ?? 50);
/** Lease so two worker instances do not read the same account in parallel. */
export const ACCOUNT_SNAPSHOT_LEASE_MS = 10 * 60_000;
/** Networks without an account API are rechecked weekly (adapters may gain support). */
export const ACCOUNT_SNAPSHOT_UNSUPPORTED_RECHECK_MS = 7 * 24 * 60 * 60_000;
/** Hour (UTC) of the daily read. */
export const ACCOUNT_SNAPSHOT_HOUR_UTC = 1;

export function nextDailySnapshotAt(now: Date): Date {
  const next = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      ACCOUNT_SNAPSHOT_HOUR_UTC,
    ),
  );
  return next;
}

type Deps = {
  now?: () => Date;
  adapterFor?: AdapterFactory;
  key?: Buffer | null;
  batch?: number;
  onReauth?: (
    page: { id: string; tenantId: string; brandId: string; network: string },
    message: string,
    now: Date,
  ) => Promise<unknown>;
};

export type AccountSnapshotTickResult = {
  checked: number;
  saved: number;
  unsupported: number;
  failed: number;
  reauth: number;
  rateLimited: number;
  skipped: number;
};

type PageUpdate = {
  accountInsightsStatus: string;
  nextAccountInsightsAt: Date | null;
  lastAccountInsightsAt?: Date;
  lastAccountInsightsError?: string | null;
  accountInsightsFailures?: number;
};

export async function runAccountSnapshotTick(deps: Deps = {}): Promise<AccountSnapshotTickResult> {
  const now = deps.now?.() ?? new Date();
  const key = deps.key === undefined ? tokenKeyFromEnv() : deps.key;
  const adapterFor = deps.adapterFor ?? ((n: SocialNetworkCode) => createSocialAdapter(n));
  const onReauth = deps.onReauth ?? markNeedsReauth;
  const out: AccountSnapshotTickResult = {
    checked: 0,
    saved: 0,
    unsupported: 0,
    failed: 0,
    reauth: 0,
    rateLimited: 0,
    skipped: 0,
  };
  if (!key) return out;
  const prisma = getPrisma();
  const pages = await prisma.socialPage.findMany({
    where: {
      status: 'CONNECTED',
      // Catch-up: never read (new / legacy accounts), due, or reconnected after a reauth.
      OR: [{ nextAccountInsightsAt: null }, { nextAccountInsightsAt: { lte: now } }],
    },
    orderBy: [{ nextAccountInsightsAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    take: deps.batch ?? ACCOUNT_SNAPSHOT_BATCH(),
  });
  const save = (id: string, data: PageUpdate) => prisma.socialPage.update({ where: { id }, data });

  for (const page of pages) {
    out.checked++;
    const network = fromSocialEnum(page.network) as SocialNetworkCode;
    const adapter = adapterFor(network);
    if (!adapter?.fetchAccountInsights) {
      await save(page.id, {
        accountInsightsStatus: 'unsupported',
        nextAccountInsightsAt: new Date(now.getTime() + ACCOUNT_SNAPSHOT_UNSUPPORTED_RECHECK_MS),
        lastAccountInsightsError: null,
      });
      out.unsupported++;
      continue;
    }
    const claim = await prisma.socialPage.updateMany({
      where: { id: page.id, nextAccountInsightsAt: page.nextAccountInsightsAt },
      data: { nextAccountInsightsAt: new Date(now.getTime() + ACCOUNT_SNAPSHOT_LEASE_MS) },
    });
    if (claim.count !== 1) {
      out.skipped++;
      continue;
    }
    try {
      const insights = await adapter.fetchAccountInsights(pageForAdapter(page, key));
      if (!insights) {
        await save(page.id, {
          accountInsightsStatus: 'unsupported',
          nextAccountInsightsAt: new Date(now.getTime() + ACCOUNT_SNAPSHOT_UNSUPPORTED_RECHECK_MS),
          lastAccountInsightsError: null,
          accountInsightsFailures: 0,
        });
        out.unsupported++;
        continue;
      }
      await upsertAccountDailySnapshot({
        tenantId: page.tenantId,
        brandId: page.brandId,
        socialPageId: page.id,
        network,
        insights,
        capturedAt: now,
      });
      await save(page.id, {
        accountInsightsStatus: 'ok',
        nextAccountInsightsAt: nextDailySnapshotAt(now),
        lastAccountInsightsAt: now,
        lastAccountInsightsError: null,
        accountInsightsFailures: 0,
      });
      out.saved++;
    } catch (error) {
      const { kind, message } = classifyInsightsError(error);
      const failures = page.accountInsightsFailures + 1;
      if (kind === 'reauth') {
        await onReauth(page, message, now).catch(() => undefined);
        // Resumes when the account is reconnected (status back to CONNECTED, next = null).
        await save(page.id, {
          accountInsightsStatus: 'reauth',
          nextAccountInsightsAt: null,
          lastAccountInsightsError: message,
        });
        out.reauth++;
      } else if (kind === 'rate_limited') {
        await save(page.id, {
          accountInsightsStatus: 'rate_limited',
          nextAccountInsightsAt: new Date(
            now.getTime() + Math.max(INSIGHTS_RATE_LIMIT_DELAY_MS, insightsRetryDelayMs(failures)),
          ),
          lastAccountInsightsError: message,
          accountInsightsFailures: failures,
        });
        out.rateLimited++;
      } else {
        // Permission errors (missing read_insights / r_organization_admin) retry daily.
        const retry =
          kind === 'permission'
            ? nextDailySnapshotAt(now)
            : new Date(now.getTime() + insightsRetryDelayMs(failures));
        await save(page.id, {
          accountInsightsStatus: kind === 'permission' ? 'permission' : 'failed',
          nextAccountInsightsAt: retry,
          lastAccountInsightsError: message,
          accountInsightsFailures: failures,
        });
        out.failed++;
      }
    }
  }
  return out;
}
