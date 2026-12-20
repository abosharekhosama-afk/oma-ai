/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory Prisma fakes */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../packages/db/src/prisma.service', () => ({
  getPrisma: () => {
    throw new Error('tests inject prisma');
  },
}));

import { syncAdAccount } from '../../packages/db/src/ads-sync';
import { AdsProviderService } from '../../apps/api/src/ads/ads-provider.service';
import { AdsProviderError, type AdsProviderAdapter } from '../../packages/domain/src/ads/provider';

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('not' in value) return row[key] !== value.not;
      return true;
    }
    if (value instanceof Date)
      return row[key] instanceof Date && row[key].getTime() === value.getTime();
    return row[key] === value;
  });
}

function makePrisma(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    adCampaign: seed.adCampaign ?? [],
    adMetricDaily: seed.adMetricDaily ?? [],
    adAccountLink: seed.adAccountLink ?? [],
    metaAdsLink: seed.metaAdsLink ?? [],
    notification: seed.notification ?? [],
    membership: seed.membership ?? [],
    brandWorkspace: seed.brandWorkspace ?? [{ id: 'b1', tenantId: 't1', name: 'Brand' }],
  };
  const delegate = (table: string) => ({
    findFirst: async ({ where }: Row) => tables[table].find((r) => matches(r, where)) ?? null,
    findMany: async ({ where = {} }: Row = {}) => tables[table].filter((r) => matches(r, where)),
    create: async ({ data }: Row) => {
      tables[table].push(data);
      return data;
    },
    update: async ({ where, data }: Row) => {
      const row = tables[table].find((r) => matches(r, where));
      if (!row) throw new Error(`not found in ${table}`);
      Object.assign(row, data);
      return row;
    },
    upsert: async ({ where, create, update }: Row) => {
      const compound = Object.values(where)[0] as Row;
      const key =
        where && typeof compound === 'object' && compound !== null && !('id' in where)
          ? compound
          : where;
      const existing = tables[table].find((r) => matches(r, key));
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      tables[table].push(create);
      return create;
    },
    createMany: async ({ data, skipDuplicates }: Row) => {
      let count = 0;
      for (const row of data) {
        if (
          skipDuplicates &&
          tables[table].some((r) => r.tenantId === row.tenantId && r.dedupeKey === row.dedupeKey)
        ) {
          continue;
        }
        tables[table].push(row);
        count += 1;
      }
      return { count };
    },
    deleteMany: async ({ where }: Row) => {
      const before = tables[table].length;
      tables[table] = tables[table].filter((r) => !matches(r, where));
      return { count: before - tables[table].length };
    },
    count: async ({ where = {} }: Row = {}) =>
      tables[table].filter((r) => matches(r, where)).length,
    aggregate: async ({ where }: Row) => ({
      _sum: {
        spend: tables[table]
          .filter((r) => matches(r, where))
          .reduce((t, r) => t + Number(r.spend ?? 0), 0),
      },
    }),
  });
  const prisma: any = Object.fromEntries(
    Object.keys(tables).map((table) => [table, delegate(table)]),
  );
  return { prisma, tables };
}

function fakeAdapter(overrides: Partial<AdsProviderAdapter> = {}): AdsProviderAdapter {
  return {
    platform: 'meta',
    configured: () => true,
    writeEnabled: () => true,
    listAccounts: async () => [{ id: 'act_1', name: 'Main', currency: 'USD', status: '1' }],
    listAssets: async () => [
      { pageId: 'p1', pageName: 'Page', igAccountId: 'ig1', igUsername: 'brand' },
    ],
    listCampaigns: async () => [
      {
        externalCampaignId: 'ext1',
        name: 'Platform campaign',
        objective: 'traffic',
        externalStatus: 'ACTIVE',
        budgetTotal: 100,
        budgetDaily: 10,
        currency: 'USD',
        startDate: '2026-12-01',
        endDate: '2027-01-31',
      },
    ],
    insights: async () => [
      {
        externalCampaignId: 'ext1',
        date: '2026-12-20',
        impressions: 1000,
        reach: 700,
        clicks: 25,
        spend: 120,
        conversions: 3,
        revenue: 90,
      },
    ],
    createCampaignPaused: async () => ({
      externalCampaignId: 'ext-new',
      externalAdSetId: 'set1',
      externalAdId: 'ad1',
      reused: false,
    }),
    setStatus: async () => undefined,
    updateBudget: async () => undefined,
    archive: async () => undefined,
    estimate: async () => ({
      available: true,
      estimateMauLower: 1000,
      estimateMauUpper: 2000,
      estimateDau: 100,
      currency: 'USD',
    }),
    ...overrides,
  };
}

const connection = {
  ok: true as const,
  ctx: { accessToken: 'tok', externalAccountId: 'act_1', pageId: 'p1' },
  link: { connectedBy: 'u1' },
  metaLink: null,
  currency: 'USD',
};

describe('syncAdAccount import + metrics ingest', () => {
  it('imports origin=platform, dedupes on re-sync, upserts metrics, alerts spend cap once', async () => {
    const { prisma, tables } = makePrisma({
      membership: [{ tenantId: 't1', status: 'ACTIVE', userId: 'u1' }],
    });
    const opts = {
      prisma,
      adapter: fakeAdapter(),
      connection,
      now: new Date('2026-12-20T12:00:00Z'),
      days: 7,
    };
    const first = await syncAdAccount('t1', 'b1', 'meta', opts);
    expect(first).toMatchObject({ ok: true, imported: 1, updated: 0, metricRows: 1 });
    expect(tables.adCampaign).toHaveLength(1);
    expect(tables.adCampaign[0]).toMatchObject({
      origin: 'platform',
      externalCampaignId: 'ext1',
      status: 'active',
      mode: 'live',
    });
    expect(tables.adMetricDaily[0]).toMatchObject({ source: 'platform', spend: 120 });
    // spend 120 >= budgetTotal 100 → spend-cap alert to creator/manager u1
    expect(tables.notification.map((n) => n.type)).toContain('ads.spend_cap_reached');

    const second = await syncAdAccount('t1', 'b1', 'meta', opts);
    expect(second).toMatchObject({ ok: true, imported: 0, updated: 1, metricRows: 1 });
    expect(tables.adCampaign).toHaveLength(1);
    expect(tables.adMetricDaily).toHaveLength(1);
    expect(tables.notification).toHaveLength(1);
  });

  it('provider status wins on reconciliation', async () => {
    const { prisma, tables } = makePrisma({
      adCampaign: [
        {
          id: 'c1',
          tenantId: 't1',
          brandId: 'b1',
          platform: 'meta',
          externalCampaignId: 'ext1',
          origin: 'oma',
          name: 'Mine',
          status: 'active',
          budgetTotal: 500,
          endDate: new Date('2027-01-31T00:00:00Z'),
          createdBy: 'u1',
        },
      ],
    });
    const adapter = fakeAdapter({
      listCampaigns: async () => [
        {
          externalCampaignId: 'ext1',
          name: 'Platform campaign',
          objective: 'traffic',
          externalStatus: 'PAUSED',
          budgetTotal: null,
          budgetDaily: null,
          currency: null,
          startDate: null,
          endDate: null,
        },
      ],
      insights: async () => [],
    });
    const res = await syncAdAccount('t1', 'b1', 'meta', {
      prisma,
      adapter,
      connection,
      now: new Date('2026-12-20T12:00:00Z'),
    });
    expect(res).toMatchObject({ ok: true, updated: 1 });
    expect(tables.adCampaign[0].status).toBe('paused');
    expect(tables.adCampaign[0].origin).toBe('oma');
  });

  it('gated provider refusal is recorded, not fabricated', async () => {
    const { prisma, tables } = makePrisma();
    const adapter = fakeAdapter({
      platform: 'google',
      listCampaigns: async () => {
        throw new AdsProviderError('PROVIDER_NOT_CONFIGURED', 'Google Ads is not configured');
      },
    });
    const res = await syncAdAccount('t1', 'b1', 'google', {
      prisma,
      adapter,
      connection,
      now: new Date('2026-12-20T12:00:00Z'),
    });
    expect(res).toMatchObject({ ok: false, reason: 'provider_not_configured' });
    expect(tables.adCampaign).toHaveLength(0);
    expect(tables.adAccountLink[0].lastError).toContain('not configured');
  });
});

function makeService(prisma: any, adapter: AdsProviderAdapter, env: NodeJS.ProcessEnv = {}) {
  return new AdsProviderService({
    prisma,
    env,
    adapterFor: () => adapter,
    resolveConnection: async () => connection,
    syncAccount: async () => ({
      ok: true,
      platform: 'meta',
      imported: 0,
      updated: 1,
      metricRows: 1,
      alerts: 0,
      days: 28,
    }),
    mirrorMetaLink: async () => undefined,
    meta: {
      startOAuth: async () => ({ data: { authorize_url: 'https://example.com/oauth' } }),
      listAccounts: async () => ({ data: [{ id: 'act_1' }] }),
      selectAccount: async () => ({ data: { status: 'CONNECTED' } }),
      disconnect: async () => ({ data: { disconnected: true } }),
    },
  });
}

const campaignRow = {
  id: 'c1',
  tenantId: 't1',
  brandId: 'b1',
  platform: 'meta',
  objective: 'traffic',
  name: 'Spring',
  status: 'paused',
  mode: null,
  budgetTotal: 500,
  budgetDaily: 50,
  currency: 'USD',
  startDate: new Date('2026-12-21T00:00:00Z'),
  endDate: new Date('2026-12-31T00:00:00Z'),
  audienceJson: '{}',
  creativeJson: '{}',
  destinationType: 'url',
  destinationUrl: 'https://example.com',
  whatsappNumber: null,
  externalCampaignId: null,
  idempotencyKey: null,
  createdBy: 'u1',
};

describe('AdsProviderService', () => {
  it('connections lists all platforms with honest gated state', async () => {
    const { prisma } = makePrisma({
      metaAdsLink: [
        {
          id: 'm1',
          tenantId: 't1',
          brandId: 'b1',
          status: 'CONNECTED',
          adAccountId: 'act_1',
          adAccountName: 'Main',
          currency: 'USD',
          pageId: 'p1',
        },
      ],
    });
    const service = makeService(prisma, fakeAdapter());
    const { data } = await service.connections('t1', 'b1');
    expect(data.map((c) => c.platform)).toEqual(['meta', 'google', 'tiktok', 'linkedin']);
    expect(data[0]).toMatchObject({ connected: true, external_account_id: 'act_1', page_id: 'p1' });
    expect(data[1].missing_env).toContain('GOOGLE_ADS_DEVELOPER_TOKEN');
  });

  it('create-on-provider is PAUSED, persists idempotency key, and is retry-safe', async () => {
    const { prisma, tables } = makePrisma({ adCampaign: [{ ...campaignRow }] });
    let creates = 0;
    const adapter = fakeAdapter({
      createCampaignPaused: async (_ctx, input) => {
        creates += 1;
        expect(input.idempotencyKey).toBe('ad-c1');
        return {
          externalCampaignId: 'ext-new',
          externalAdSetId: 'set1',
          externalAdId: 'ad1',
          reused: false,
        };
      },
    });
    const service = makeService(prisma, adapter);
    const created = await service.createOnProvider('t1', 'u1', tables.adCampaign[0]);
    expect(created).toMatchObject({
      externalCampaignId: 'ext-new',
      status: 'paused',
      mode: 'live',
      idempotencyKey: 'ad-c1',
    });
    const again = await service.createOnProvider('t1', 'u1', tables.adCampaign[0]);
    expect(again.externalCampaignId).toBe('ext-new');
    expect(creates).toBe(1);
  });

  it('write gate off refuses create and records blockedReason', async () => {
    const { prisma, tables } = makePrisma({ adCampaign: [{ ...campaignRow }] });
    const service = makeService(prisma, fakeAdapter({ writeEnabled: () => false }));
    await expect(service.createOnProvider('t1', 'u1', tables.adCampaign[0])).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      status: 503,
    });
    expect(tables.adCampaign[0].blockedReason).toContain('META_ADS_WRITE');
    expect(tables.adCampaign[0].externalCampaignId).toBeNull();
  });

  it('manage pause/budget/archive push to provider; failure keeps local state', async () => {
    const row = {
      ...campaignRow,
      status: 'active',
      mode: 'live',
      externalCampaignId: 'ext1',
      externalAdSetId: 'set1',
      externalAdId: 'ad1',
    };
    const { prisma, tables } = makePrisma({ adCampaign: [row] });
    const calls: string[] = [];
    const adapter = fakeAdapter({
      setStatus: async (_ctx, _ref, status) => {
        calls.push(`status:${status}`);
      },
      updateBudget: async (_ctx, _ref, input) => {
        calls.push(`budget:${input.budgetDaily}`);
      },
      archive: async () => {
        calls.push('archive');
      },
    });
    const service = makeService(prisma, adapter);
    await service.manageExternal('t1', 'u1', tables.adCampaign[0], 'budget', {
      budget_daily: 75,
    });
    expect(tables.adCampaign[0].budgetDaily).toBe(75);
    await service.manageExternal('t1', 'u1', tables.adCampaign[0], 'pause');
    expect(tables.adCampaign[0].status).toBe('paused');
    await service.manageExternal('t1', 'u1', tables.adCampaign[0], 'archive');
    expect(tables.adCampaign[0].status).toBe('archived');
    expect(calls).toEqual(['budget:75', 'status:PAUSED', 'archive']);

    const failing = makeService(
      prisma,
      fakeAdapter({
        setStatus: async () => {
          throw new AdsProviderError('PROVIDER_UNAVAILABLE', 'Meta down');
        },
      }),
    );
    tables.adCampaign[0].status = 'active';
    await expect(
      failing.manageExternal('t1', 'u1', tables.adCampaign[0], 'pause'),
    ).rejects.toMatchObject({ status: 502 });
    expect(tables.adCampaign[0].status).toBe('active');
    expect(tables.adCampaign[0].blockedReason).toContain('Meta down');
  });

  it('estimate is honest unavailable when gated/not connected', async () => {
    const { prisma } = makePrisma();
    const gated = makeService(prisma, fakeAdapter({ platform: 'google', configured: () => false }));
    await expect(
      gated.estimate('t1', 'b1', 'google', { objective: 'traffic', budget_total: 100 }),
    ).resolves.toEqual({
      data: { available: false, reason: 'provider_not_configured', platform: 'google' },
    });
    const service = makeService(prisma, fakeAdapter());
    const res = await service.estimate('t1', 'b1', 'meta', {
      objective: 'traffic',
      budget_total: 500,
      budget_daily: 50,
      audience: { locations: ['PS'], age_min: 18, age_max: 44 },
    });
    expect(res.data).toMatchObject({ available: true, estimateMauLower: 1000 });
  });

  it('kill-switch pauses active local + external, reports failures', async () => {
    const { prisma, tables } = makePrisma({
      adCampaign: [
        { ...campaignRow, id: 'demo1', status: 'active', mode: 'demo' },
        {
          ...campaignRow,
          id: 'ext-c',
          status: 'active',
          mode: 'live',
          externalCampaignId: 'ext1',
        },
        { ...campaignRow, id: 'paused1', status: 'paused' },
      ],
    });
    const service = makeService(prisma, fakeAdapter());
    const res = await service.killSwitch('t1', 'u1');
    expect(res.data.paused.sort()).toEqual(['demo1', 'ext-c']);
    expect(res.data.failed).toEqual([]);
    expect(tables.adCampaign.find((c) => c.id === 'paused1')?.status).toBe('paused');
  });

  it('gated connect start refuses with missing env', async () => {
    const { prisma } = makePrisma();
    const service = makeService(prisma, fakeAdapter());
    await expect(service.connectStart('t1', 'u1', 'b1', 'tiktok')).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      status: 503,
    });
    await expect(service.connectStart('t1', 'u1', 'b1', 'meta')).resolves.toMatchObject({
      data: { authorize_url: expect.stringContaining('oauth') },
    });
  });
});
