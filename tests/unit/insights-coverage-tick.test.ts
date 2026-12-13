/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma rows in this test */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SocialProviderError, type SocialProviderAdapter } from '@oma/domain';

const db = vi.hoisted(() => ({
  targets: [] as Array<Record<string, any>>,
  updates: [] as Array<{ id: string; data: Record<string, any> }>,
  snapshots: [] as Array<Record<string, any>>,
  claims: 0,
}));

vi.mock('@oma/db', () => ({
  getPrisma: () => ({
    contentPublishTarget: {
      findMany: async () => db.targets,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
        db.updates.push({ id: where.id, data });
        return { id: where.id, ...data };
      },
      updateMany: async () => {
        db.claims++;
        return { count: 1 };
      },
    },
  }),
  upsertPostMetricSnapshot: async (input: Record<string, any>) => {
    db.snapshots.push(input);
    return true;
  },
  writeOutbox: async () => undefined,
}));

const { runInsightsTick } = await import('../../apps/worker/src/social/fetch-insights');
const { encryptToken } = await import('@oma/domain');

const key = Buffer.alloc(32, 7);
const now = new Date('2026-12-10T12:00:00Z');
const H = 3_600_000;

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
    ...over,
  };
}

function target(id: string, over: Record<string, any> = {}) {
  return {
    id,
    tenantId: 't1',
    contentItemId: 'c-' + id,
    socialPageId: 'pg1',
    publishState: 'PUBLISHED',
    externalPostId: 'm-' + id,
    publishedAt: new Date(now.getTime() - 2 * H),
    lastInsightsAt: null,
    nextInsightsAt: null,
    insightsStatus: null,
    insightsFailureCount: 0,
    insightsJson: null,
    updatedAt: now,
    socialPage: page(),
    contentItem: {
      brandId: 'b1',
      publishedAt: null,
      brandProductId: 'bp1',
      discoveredProductId: null,
      contentType: 'REEL',
      channel: 'instagram',
      pillarKey: 'edu',
    },
    ...over,
  };
}

function adapter(fetchInsights: SocialProviderAdapter['fetchInsights']) {
  return () => ({ fetchInsights }) as unknown as SocialProviderAdapter;
}

const lastUpdate = (id: string) => [...db.updates].reverse().find((u) => u.id === id)!.data;

beforeEach(() => {
  db.targets = [];
  db.updates = [];
  db.snapshots = [];
  db.claims = 0;
});

describe('runInsightsTick (insights coverage)', () => {
  it('fetches a due post, stores the snapshot with external id + attribution, schedules the next point', async () => {
    db.targets = [target('a')];
    const fetchInsights = vi.fn(async () => ({
      likes: 5,
      reach: 50,
      fetchedAt: now.toISOString(),
    }));
    const out = await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(out.updated).toBe(1);
    expect(fetchInsights).toHaveBeenCalledWith(expect.anything(), 'm-a', { contentType: 'REEL' });
    const u = lastUpdate('a');
    expect(u.insightsStatus).toBe('ok');
    expect(u.lastInsightsAt).toEqual(now);
    // published 2h ago → next point is 6h after publish
    expect(u.nextInsightsAt).toEqual(new Date(now.getTime() + 4 * H));
    expect(db.snapshots[0]).toMatchObject({
      publishTargetId: 'a',
      externalPostId: 'm-a',
      attribution: { brandProductId: 'bp1', channel: 'instagram', contentType: 'REEL' },
    });
  });

  it('enrolls a just-published post without calling the API', async () => {
    db.targets = [target('a', { publishedAt: new Date(now.getTime() - 5 * 60_000) })];
    const fetchInsights = vi.fn();
    const out = await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(out.enrolled).toBe(1);
    expect(fetchInsights).not.toHaveBeenCalled();
    expect(lastUpdate('a')).toMatchObject({ insightsStatus: 'scheduled' });
  });

  it('marks posts without a platform id and unsupported networks', async () => {
    db.targets = [
      target('noid', { externalPostId: null }),
      target('wa', { socialPage: page({ network: 'WHATSAPP' }) }),
    ];
    await runInsightsTick({ now: () => now, key, adapterFor: adapter(vi.fn()) });
    expect(lastUpdate('noid')).toMatchObject({
      insightsStatus: 'no_external_id',
      nextInsightsAt: null,
    });
    expect(lastUpdate('wa')).toMatchObject({ insightsStatus: 'unsupported' });
  });

  it('token error flags the account once and parks its sibling posts until reconnect', async () => {
    db.targets = [target('a'), target('b')];
    const fetchInsights = vi.fn(async () => {
      throw new SocialProviderError('instagram [190]: expired', { retryable: false, reauth: true });
    });
    const onReauth = vi.fn(async () => undefined);
    const out = await runInsightsTick({
      now: () => now,
      key,
      adapterFor: adapter(fetchInsights),
      onReauth,
    });
    expect(fetchInsights).toHaveBeenCalledTimes(1);
    expect(onReauth).toHaveBeenCalledTimes(1);
    expect(out.reauth).toBe(2);
    expect(lastUpdate('a')).toMatchObject({ insightsStatus: 'reauth', nextInsightsAt: null });
    expect(lastUpdate('b')).toMatchObject({ insightsStatus: 'reauth', nextInsightsAt: null });
  });

  it('rate limits back off instead of being swallowed', async () => {
    db.targets = [target('a'), target('b')];
    const fetchInsights = vi.fn(async () => {
      throw new SocialProviderError('limit', { retryable: true, status: 429 });
    });
    const out = await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(fetchInsights).toHaveBeenCalledTimes(1);
    expect(out.rateLimited).toBe(2);
    const u = lastUpdate('a');
    expect(u.insightsStatus).toBe('rate_limited');
    expect(u.nextInsightsAt.getTime()).toBeGreaterThanOrEqual(now.getTime() + 30 * 60_000);
  });

  it('transient failures and empty results are retried with backoff and recorded', async () => {
    db.targets = [target('a'), target('b', { insightsFailureCount: 1, insightsStatus: 'failed' })];
    const fetchInsights = vi
      .fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(null);
    await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(lastUpdate('a')).toMatchObject({
      insightsStatus: 'failed',
      insightsFailureCount: 1,
      lastInsightsError: 'socket hang up',
      nextInsightsAt: new Date(now.getTime() + 15 * 60_000),
    });
    expect(lastUpdate('b')).toMatchObject({
      insightsStatus: 'no_data',
      insightsFailureCount: 2,
      nextInsightsAt: new Date(now.getTime() + H),
    });
  });

  it('disconnected account: no API call, flagged, rechecked later', async () => {
    db.targets = [
      target('a', { socialPage: page({ status: 'NEEDS_REAUTH', lastError: 'Access expired' }) }),
    ];
    const fetchInsights = vi.fn();
    await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(fetchInsights).not.toHaveBeenCalled();
    expect(lastUpdate('a')).toMatchObject({
      insightsStatus: 'reauth',
      lastInsightsError: 'Access expired',
    });
  });

  it('final D30 read completes tracking', async () => {
    const published = new Date(now.getTime() - 30 * 24 * H - H);
    db.targets = [
      target('a', {
        publishedAt: published,
        lastInsightsAt: new Date(published.getTime() + 14 * 24 * H),
        nextInsightsAt: new Date(published.getTime() + 30 * 24 * H),
        insightsStatus: 'ok',
      }),
    ];
    const fetchInsights = vi.fn(async () => ({ likes: 9, fetchedAt: now.toISOString() }));
    await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(lastUpdate('a')).toMatchObject({ insightsStatus: 'complete', nextInsightsAt: null });
  });
  it('"refresh now" (refresh_requested) fetches even a post whose 30 day tracking is complete', async () => {
    const published = new Date(now.getTime() - 60 * 24 * H);
    db.targets = [
      target('done', {
        publishedAt: published,
        lastInsightsAt: new Date(published.getTime() + 30 * 24 * H),
        nextInsightsAt: now,
        insightsStatus: 'refresh_requested',
      }),
      // same shape without the request is just marked complete, no API call
      target('plain', {
        publishedAt: published,
        lastInsightsAt: new Date(published.getTime() + 30 * 24 * H),
        nextInsightsAt: now,
        insightsStatus: 'ok',
      }),
    ];
    const fetchInsights = vi.fn(async () => ({
      likes: 11,
      saves: 3,
      fetchedAt: now.toISOString(),
    }));
    const out = await runInsightsTick({ now: () => now, key, adapterFor: adapter(fetchInsights) });
    expect(fetchInsights).toHaveBeenCalledTimes(1);
    expect(fetchInsights).toHaveBeenCalledWith(expect.anything(), 'm-done', expect.anything());
    expect(out.updated).toBe(1);
    expect(lastUpdate('done')).toMatchObject({ insightsStatus: 'complete', nextInsightsAt: null });
    expect(JSON.parse(lastUpdate('done').insightsJson).saves).toBe(3);
    expect(lastUpdate('plain')).toMatchObject({ insightsStatus: 'complete' });
  });
});
