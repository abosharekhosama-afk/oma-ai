/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory Prisma fakes */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MeasurementService } from '../../apps/api/src/ads/measurement.service';
import {
  ROUTE_REQUIREMENTS,
  matchRequirements,
} from '../../packages/domain/src/authz/route-requirements';

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('in' in value) return (value.in as unknown[]).includes(row[key]);
      if ('gte' in value) return row[key] instanceof Date && row[key] >= value.gte;
      if ('not' in value) return row[key] !== value.not;
      return true;
    }
    return row[key] === value;
  });
}

function makePrisma(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    brandWorkspace: seed.brandWorkspace ?? [
      { id: 'b1', tenantId: 't1', name: 'Brand One' },
      { id: 'b2', tenantId: 't1', name: 'Brand Two' },
      { id: 'bX', tenantId: 't2', name: 'Other Tenant Brand' },
    ],
    campaign: seed.campaign ?? [{ id: 'camp1', tenantId: 't1', brandId: 'b1', nameEn: 'Spring' }],
    contentItem: seed.contentItem ?? [
      { id: 'post1', tenantId: 't1', brandId: 'b1' },
      { id: 'post2', tenantId: 't1', brandId: 'b2' },
    ],
    adCampaign: seed.adCampaign ?? [
      { id: 'ad1', tenantId: 't1', brandId: 'b1', name: 'Meta Sales' },
      { id: 'ad2', tenantId: 't1', brandId: 'b2', name: 'Other Brand Ad' },
    ],
    adMetricDaily: seed.adMetricDaily ?? [],
    adMeasurementConfig: seed.adMeasurementConfig ?? [],
    adMeasurementEvent: seed.adMeasurementEvent ?? [],
    adTrackedLink: seed.adTrackedLink ?? [],
  };
  const delegate = (table: string) => ({
    findFirst: async ({ where }: Row) => tables[table]!.find((r) => matches(r, where)) ?? null,
    findMany: async ({ where = {}, orderBy }: Row = {}) => {
      const rows = tables[table]!.filter((r) => matches(r, where));
      if (orderBy?.occurredAt === 'desc') {
        rows.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
      }
      if (orderBy?.createdAt === 'desc') {
        rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      }
      return rows;
    },
    create: async ({ data }: Row) => {
      const row = { createdAt: new Date(), updatedAt: new Date(), ...data };
      tables[table]!.push(row);
      return row;
    },
    update: async ({ where, data }: Row) => {
      const row = tables[table]!.find((r) => matches(r, where));
      if (!row) throw new Error(`not found in ${table}`);
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as Row)) {
          row[k] = Number(row[k] ?? 0) + Number((v as Row).increment);
        } else row[k] = v;
      }
      row.updatedAt = new Date();
      return row;
    },
    count: async ({ where = {} }: Row = {}) =>
      tables[table]!.filter((r) => matches(r, where)).length,
  });
  const prisma: any = Object.fromEntries(
    Object.keys(tables).map((table) => [table, delegate(table)]),
  );
  return { prisma, tables };
}

const NOW = new Date('2026-12-30T12:00:00Z');
// 32-byte hex key for the existing token crypto (test-only value).
const ENC_KEY = 'a'.repeat(64);

function makeService(opts: { env?: Record<string, string>; seed?: Record<string, Row[]> } = {}) {
  const { prisma, tables } = makePrisma(opts.seed);
  const httpPost = vi.fn(async () => ({ status: 200, body: { events_received: 1 } }));
  let tick = 0;
  const service = new MeasurementService({
    prisma,
    env: opts.env ?? {},
    httpPost,
    now: () => NOW,
    random: () => {
      tick += 0.137;
      return tick % 1;
    },
  });
  return { service, tables, httpPost };
}

describe('measurement config + token handling', () => {
  it('stores the token encrypted, never returns it, and reports token_source', async () => {
    const { service, tables } = makeService({ env: { SOCIAL_TOKEN_ENCRYPTION_KEY: ENC_KEY } });
    const res = await service.putConfig('t1', 'u1', {
      brand_id: 'b1',
      meta_dataset_id: '123456',
      enabled: true,
      test_event_code: 'TEST42',
      meta_capi_token: 'secret-token-value',
    });
    expect(res.config.token_configured).toBe(true);
    expect(res.config.token_source).toBe('brand_encrypted');
    expect(JSON.stringify(res)).not.toContain('secret-token-value');
    expect(tables.adMeasurementConfig[0]!.capiTokenEnc).toBeTruthy();
    expect(tables.adMeasurementConfig[0]!.capiTokenEnc).not.toContain('secret-token-value');
    expect(res.pixel.snippet).toContain('fbq("init","123456")');
  });

  it('refuses to store a token without an encryption key (no plaintext fallback)', async () => {
    const { service, tables } = makeService({ env: {} });
    await expect(
      service.putConfig('t1', 'u1', { brand_id: 'b1', meta_capi_token: 'tok' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    expect(tables.adMeasurementConfig).toHaveLength(0);
  });

  it('rejects brands from another tenant', async () => {
    const { service } = makeService();
    await expect(service.getMeasurement('t1', 'bX')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.putConfig('t1', 'u1', { brand_id: 'bX', enabled: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('event ingestion, dedup, send gates', () => {
  it('browser + server with same event_id merge into one row with both flags', async () => {
    const { service, tables, httpPost } = makeService();
    const browser = await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'evt-1',
      source: 'browser',
      value: 80,
      currency: 'USD',
    });
    expect(browser.deduped).toBe(false);
    expect(browser.data.pixel_seen).toBe(true);
    expect(browser.send.status).toBe('skipped');

    const server = await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'evt-1',
      source: 'server',
      value: 80,
      currency: 'USD',
    });
    expect(server.deduped).toBe(true);
    expect(server.data.pixel_seen).toBe(true);
    expect(server.data.capi_seen).toBe(true);
    expect(tables.adMeasurementEvent).toHaveLength(1);
    // No live gate/config: labelled simulation, zero HTTP.
    expect(server.send.status).toBe('simulated');
    expect(server.send.label).toContain('SIMULATED');
    expect(httpPost).not.toHaveBeenCalled();

    const again = await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'evt-1',
      source: 'server',
    });
    expect(again.deduped).toBe(true);
    expect(again.send.status).toBe('skipped');
    expect(tables.adMeasurementEvent).toHaveLength(1);
  });

  it('sends live only with gate+enabled+dataset+token; test event carries test_event_code', async () => {
    const { service, httpPost } = makeService({
      env: { SOCIAL_TOKEN_ENCRYPTION_KEY: ENC_KEY, OMA_META_CAPI_LIVE: '1' },
    });
    await service.putConfig('t1', 'u1', {
      brand_id: 'b1',
      meta_dataset_id: '999',
      enabled: true,
      test_event_code: 'TEST42',
      meta_capi_token: 'tok-abc',
    });
    const res = await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'lead',
      event_id: 'evt-live',
      source: 'server',
    });
    expect(res.send.status).toBe('sent');
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(httpPost.mock.calls[0]![0]).toContain('/999/events');
    expect(JSON.stringify(res)).not.toContain('tok-abc');

    const test = await service.testEvent('t1', 'u1', { brand_id: 'b1', event_name: 'lead' });
    expect(test.send.status).toBe('sent');
    expect(test.send.meta_payload?.test_event_code).toBe('TEST42');
    expect(httpPost).toHaveBeenCalledTimes(2);
  });

  it('validates campaign/ad-campaign isolation on ingest', async () => {
    const { service } = makeService();
    await expect(
      service.ingestEvent('t1', 'u1', {
        brand_id: 'b1',
        event_name: 'lead',
        event_id: 'e1',
        source: 'server',
        ad_campaign_id: 'ad2', // belongs to b2
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('tracked links + public redirect', () => {
  it('creates UTM link, counts clicks, unknown slug resolves null', async () => {
    const { service, tables } = makeService();
    const created = await service.createLink('t1', 'u1', {
      brand_id: 'b1',
      destination_url: 'https://shop.example/landing?ref=1',
      source_medium: 'facebook/cpc',
      campaign_name: 'Ramadan Sale',
      content_id: 'post1',
      ad_campaign_id: 'ad1',
    });
    expect(created.slug).toMatch(/^[a-z0-9]{8}$/);
    expect(created.url).toBe(`/r/${created.slug}`);
    expect(created.destination_url).toContain('utm_source=facebook');
    expect(created.destination_url).toContain('utm_medium=cpc');
    expect(created.destination_url).toContain('utm_campaign=ramadan-sale');
    expect(created.destination_url).toContain('ref=1');

    const target = await service.resolveRedirect(created.slug);
    expect(target).toBe(created.destination_url);
    await service.resolveRedirect(created.slug);
    expect(tables.adTrackedLink[0]!.clickCount).toBe(2);
    expect(await service.resolveRedirect('doesnotexist')).toBeNull();
    expect(await service.resolveRedirect('../etc')).toBeNull();

    const list = await service.listLinks('t1', 'b1');
    expect(list.data).toHaveLength(1);
    expect(list.data[0]!.click_count).toBe(2);
  });

  it('rejects cross-brand content links and non-http destinations', async () => {
    const { service } = makeService();
    await expect(
      service.createLink('t1', 'u1', {
        brand_id: 'b1',
        destination_url: 'https://example.com',
        content_id: 'post2', // b2's content
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.createLink('t1', 'u1', {
        brand_id: 'b1',
        destination_url: 'javascript:alert(1)',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('summary: spend vs OMA conversions with attribution gap', () => {
  it('aggregates AdMetricDaily against OMA events and labels demo', async () => {
    const { service } = makeService({
      seed: {
        adMetricDaily: [
          {
            id: 'm1',
            tenantId: 't1',
            adCampaignId: 'ad1',
            date: new Date('2026-12-29T00:00:00Z'),
            spend: 300,
            conversions: 12,
            revenue: 900,
            source: 'platform',
          },
          {
            id: 'm2',
            tenantId: 't1',
            adCampaignId: 'ad2', // other brand: must not leak in
            date: new Date('2026-12-29T00:00:00Z'),
            spend: 9999,
            conversions: 99,
            revenue: 9999,
            source: 'platform',
          },
        ],
      },
    });
    await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'p1',
      source: 'server',
      value: 150,
      currency: 'USD',
    });
    await service.ingestEvent('t1', 'u1', {
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'p-demo',
      source: 'demo',
      value: 500,
    });
    const summary = await service.summary('t1', 'b1', '30');
    expect(summary.spend).toBe(300);
    expect(summary.platform_conversions).toBe(12);
    expect(summary.oma_conversions).toBe(1);
    expect(summary.oma_revenue).toBe(150);
    expect(summary.attribution_gap.conversions).toBe(11);
    expect(summary.demo.labelled).toBe(true);
    expect(summary.coverage).toBeTruthy();
    expect(Array.isArray(summary.alerts)).toBe(true);
  });
});

describe('route requirements: measurement is ads.manage, /r stays public', () => {
  const routes = [
    'GET /api/v1/ads/measurement',
    'PUT /api/v1/ads/measurement/config',
    'POST /api/v1/ads/measurement/events',
    'POST /api/v1/ads/measurement/test-event',
    'POST /api/v1/ads/measurement/links',
    'GET /api/v1/ads/measurement/links',
    'GET /api/v1/ads/measurement/summary',
  ];
  it('every measurement route requires exactly ads.manage', () => {
    for (const route of routes) {
      expect(ROUTE_REQUIREMENTS[route], route).toEqual(['ads.manage']);
      const [method, path] = route.split(' ');
      expect(matchRequirements(method!, path!), route).toEqual(['ads.manage']);
    }
    expect(ROUTE_REQUIREMENTS['GET /r/:slug']).toBeUndefined();
  });

  it('controller decorators all require ads.manage and redirect has no capability guard', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'apps/api/src/ads/measurement.controller.ts'),
      'utf8',
    );
    const decorators = src.match(/@RequireCapabilities\('([^']+)'\)/g) ?? [];
    expect(decorators).toHaveLength(7);
    for (const d of decorators) expect(d).toBe("@RequireCapabilities('ads.manage')");
    const redirectPart = src.split("Controller('r')")[1] ?? '';
    expect(redirectPart).not.toContain('RequireCapabilities');
    expect(redirectPart).not.toContain('AuthGuard');
  });
});
