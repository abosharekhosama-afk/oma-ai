/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SocialProviderError, type SocialProviderAdapter } from '@oma/domain';

const db = vi.hoisted(() => ({
  pages: [] as Array<Record<string, any>>,
  updates: [] as Array<{ id: string; data: Record<string, any> }>,
  snapshots: [] as Array<Record<string, any>>,
  claimOk: true,
}));

vi.mock('@oma/db', () => ({
  getPrisma: () => ({
    socialPage: {
      findMany: async () => db.pages,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
        db.updates.push({ id: where.id, data });
        return { id: where.id, ...data };
      },
      updateMany: async () => ({ count: db.claimOk ? 1 : 0 }),
    },
  }),
  upsertAccountDailySnapshot: async (input: Record<string, any>) => {
    db.snapshots.push(input);
    return input.capturedAt.toISOString().slice(0, 10);
  },
  writeOutbox: async () => undefined,
}));

const { runAccountSnapshotTick, nextDailySnapshotAt } =
  await import('../../apps/worker/src/social/account-snapshots');
const { encryptToken } = await import('@oma/domain');

const key = Buffer.alloc(32, 9);
const now = new Date('2026-12-13T15:00:00Z');

function page(over: Record<string, any> = {}) {
  return {
    id: 'pg1',
    tenantId: 't1',
    brandId: 'b1',
    network: 'INSTAGRAM',
    externalId: 'ig1',
    name: 'IG',
    status: 'CONNECTED',
    accessTokenEnc: encryptToken('tok', key),
    refreshTokenEnc: null,
    metaJson: '{}',
    scopes: [],
    lastError: null,
    nextAccountInsightsAt: null,
    accountInsightsFailures: 0,
    ...over,
  };
}

const adapter = (fetchAccountInsights?: SocialProviderAdapter['fetchAccountInsights']) => () =>
  ({ fetchAccountInsights }) as unknown as SocialProviderAdapter;

beforeEach(() => {
  db.pages = [];
  db.updates = [];
  db.snapshots = [];
  db.claimOk = true;
});

describe('daily account snapshot tick', () => {
  it('saves a snapshot and schedules the next read for 01:00 UTC tomorrow', async () => {
    db.pages = [page()];
    const r = await runAccountSnapshotTick({
      now: () => now,
      key,
      adapterFor: adapter(async () => ({
        followers: 1234,
        reach: 99,
        fetchedAt: now.toISOString(),
      })),
    });
    expect(r.saved).toBe(1);
    expect(db.snapshots[0]).toMatchObject({ socialPageId: 'pg1', network: 'instagram' });
    expect(db.snapshots[0]!.insights.followers).toBe(1234);
    const last = db.updates.at(-1)!;
    expect(last.data.accountInsightsStatus).toBe('ok');
    expect(last.data.nextAccountInsightsAt.toISOString()).toBe('2026-12-14T01:00:00.000Z');
    expect(nextDailySnapshotAt(now).toISOString()).toBe('2026-12-14T01:00:00.000Z');
  });

  it('marks networks without an account API unsupported and rechecks weekly', async () => {
    db.pages = [page({ network: 'X' })];
    const r = await runAccountSnapshotTick({ now: () => now, key, adapterFor: adapter(undefined) });
    expect(r.unsupported).toBe(1);
    expect(db.updates[0]!.data.accountInsightsStatus).toBe('unsupported');
    expect(db.updates[0]!.data.nextAccountInsightsAt.getTime()).toBe(
      now.getTime() + 7 * 86_400_000,
    );
  });

  it('expired token flags the account (reauth) and stops polling until reconnect', async () => {
    db.pages = [page()];
    const reauth = vi.fn(async () => undefined);
    const r = await runAccountSnapshotTick({
      now: () => now,
      key,
      onReauth: reauth,
      adapterFor: adapter(async () => {
        throw new SocialProviderError('expired', { retryable: false, reauth: true });
      }),
    });
    expect(r.reauth).toBe(1);
    expect(reauth).toHaveBeenCalledOnce();
    const last = db.updates.at(-1)!;
    expect(last.data).toMatchObject({
      accountInsightsStatus: 'reauth',
      nextAccountInsightsAt: null,
    });
  });

  it('rate limits back off at least the insights rate-limit delay', async () => {
    db.pages = [page({ accountInsightsFailures: 1 })];
    const r = await runAccountSnapshotTick({
      now: () => now,
      key,
      adapterFor: adapter(async () => {
        throw new SocialProviderError('limit', { retryable: true, status: 429 });
      }),
    });
    expect(r.rateLimited).toBe(1);
    const last = db.updates.at(-1)!;
    expect(last.data.accountInsightsStatus).toBe('rate_limited');
    expect(last.data.accountInsightsFailures).toBe(2);
    expect(last.data.nextAccountInsightsAt.getTime()).toBeGreaterThan(now.getTime() + 10 * 60_000);
  });

  it('skips pages another worker already claimed and does nothing without a token key', async () => {
    db.pages = [page()];
    db.claimOk = false;
    const r = await runAccountSnapshotTick({
      now: () => now,
      key,
      adapterFor: adapter(async () => ({ followers: 1, fetchedAt: '' })),
    });
    expect(r.skipped).toBe(1);
    expect(db.snapshots).toHaveLength(0);
    const none = await runAccountSnapshotTick({ now: () => now, key: null });
    expect(none.checked).toBe(0);
  });
});
