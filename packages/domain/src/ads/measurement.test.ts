import { describe, expect, it, vi } from 'vitest';
import {
  META_EVENT_MAP,
  assessMeasurementCoverage,
  buildMetaCapiPayload,
  buildMetaPixelConfig,
  buildUtmUrl,
  createMetaCapiSender,
  measurementSeenFlags,
  metaCapiLiveGateFromEnv,
  parseMeasurementEventInput,
  parseTrackedLinkInput,
  summarizeMeasurement,
  trackedLinkSlug,
} from './measurement';

describe('measurement event vocabulary + Meta map', () => {
  it('maps every OMA event to its Meta standard event', () => {
    expect(META_EVENT_MAP).toEqual({
      view_product: 'ViewContent',
      add_to_cart: 'AddToCart',
      begin_checkout: 'InitiateCheckout',
      purchase: 'Purchase',
      lead: 'Lead',
      whatsapp: 'Contact',
      booking: 'Schedule',
      call: 'Contact',
    });
  });

  it('parses a valid event and rejects unknown names/sources/values', () => {
    const ok = parseMeasurementEventInput({
      brand_id: 'b1',
      event_name: 'purchase',
      event_id: 'evt-1',
      source: 'server',
      value: '49.999',
      currency: 'usd',
      utm: { source: 'facebook' },
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.value).toBe(50);
      expect(ok.value.currency).toBe('USD');
      expect(ok.value.utm).toEqual({ utm_source: 'facebook' });
    }
    expect(
      parseMeasurementEventInput({ brand_id: 'b1', event_name: 'nope', event_id: 'x' }).ok,
    ).toBe(false);
    expect(
      parseMeasurementEventInput({
        brand_id: 'b1',
        event_name: 'lead',
        event_id: 'x',
        source: 'carrier-pigeon',
      }).ok,
    ).toBe(false);
    expect(
      parseMeasurementEventInput({
        brand_id: 'b1',
        event_name: 'purchase',
        event_id: 'x',
        value: -5,
      }).ok,
    ).toBe(false);
  });
});

describe('dedup flags (browser + server, same event_id = one event)', () => {
  it('browser first, then server twin merges flags and reports deduped', () => {
    const first = measurementSeenFlags(null, 'browser');
    expect(first).toEqual({ pixelSeen: true, capiSeen: false, deduped: false });
    const twin = measurementSeenFlags(first, 'server');
    expect(twin).toEqual({ pixelSeen: true, capiSeen: true, deduped: true });
  });

  it('server first, then browser twin; test/demo mark neither flag', () => {
    const first = measurementSeenFlags(null, 'server');
    expect(measurementSeenFlags(first, 'browser')).toEqual({
      pixelSeen: true,
      capiSeen: true,
      deduped: true,
    });
    expect(measurementSeenFlags(null, 'test')).toEqual({
      pixelSeen: false,
      capiSeen: false,
      deduped: false,
    });
    expect(measurementSeenFlags(null, 'demo').pixelSeen).toBe(false);
  });
});

describe('UTM builder + tracked link input', () => {
  it('appends slugified UTMs, preserves existing params, overwrites old utm_*', () => {
    const url = buildUtmUrl('https://shop.example/p?utm_source=old&ref=9', {
      source: 'Facebook',
      medium: 'Paid Social',
      campaign: 'Ramadan Sale 2026',
      content: 'post-1',
    });
    expect(url).toContain('utm_source=facebook');
    expect(url).toContain('utm_medium=paid-social');
    expect(url).toContain('utm_campaign=ramadan-sale-2026');
    expect(url).toContain('utm_content=post-1');
    expect(url).toContain('ref=9');
    expect(url).not.toContain('utm_source=old');
  });

  it('refuses non-http destinations', () => {
    expect(buildUtmUrl('javascript:alert(1)', { source: 'x' })).toBeNull();
    expect(buildUtmUrl('ftp://example.com', { source: 'x' })).toBeNull();
    expect(
      parseTrackedLinkInput({ brand_id: 'b1', destination_url: 'javascript:alert(1)' }).ok,
    ).toBe(false);
  });

  it('parses source_medium shorthand and defaults', () => {
    const parsed = parseTrackedLinkInput({
      brand_id: 'b1',
      destination_url: 'https://example.com/landing',
      source_medium: 'instagram/cpc',
      campaign_name: 'Launch',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.utm.source).toBe('instagram');
      expect(parsed.value.utm.medium).toBe('cpc');
      expect(parsed.value.utm.campaign).toBe('Launch');
    }
    const slug = trackedLinkSlug(() => 0.5);
    expect(slug).toHaveLength(8);
    expect(slug).toMatch(/^[a-z0-9]+$/);
  });
});

describe('Meta Pixel snippet/config', () => {
  it('includes dataset init + eventID dedup guidance; null snippet without dataset', () => {
    const cfg = buildMetaPixelConfig('1234567890', true);
    expect(cfg.snippet).toContain('fbq("init","1234567890")');
    expect(cfg.snippet).toContain('eventID');
    expect(cfg.events).toHaveLength(8);
    expect(buildMetaPixelConfig(null, false).snippet).toBeNull();
  });
});

describe('Conversions API payload + sender gates', () => {
  const event = {
    eventName: 'purchase' as const,
    eventId: 'evt-9',
    source: 'server' as const,
    value: 120,
    currency: 'USD',
    contentId: 'sku-1',
    url: 'https://shop.example/checkout',
    occurredAt: new Date('2026-12-30T10:00:00Z'),
  };

  it('builds a Meta payload with dedup event_id and custom_data', () => {
    const payload = buildMetaCapiPayload(event, { testEventCode: 'TEST123' });
    expect(payload.test_event_code).toBe('TEST123');
    const data = (payload.data as Record<string, unknown>[])[0]!;
    expect(data.event_name).toBe('Purchase');
    expect(data.event_id).toBe('evt-9');
    expect(data.action_source).toBe('website');
    expect(data.custom_data).toMatchObject({
      value: 120,
      currency: 'USD',
      content_ids: ['sku-1'],
    });
    expect(buildMetaCapiPayload({ ...event, eventName: 'whatsapp' }).data).toBeTruthy();
    const wa = buildMetaCapiPayload({ ...event, eventName: 'whatsapp' });
    expect((wa.data as Record<string, unknown>[])[0]!.action_source).toBe('chat');
  });

  it('simulates (labelled, no HTTP) unless every live gate holds', async () => {
    const httpPost = vi.fn(async () => ({ status: 200 }));
    const sender = createMetaCapiSender({ httpPost, liveGate: false });
    const simulated = await sender({
      event,
      datasetId: '123',
      accessToken: 'tok',
      enabled: true,
    });
    expect(simulated.status).toBe('simulated');
    expect(simulated.simulated).toBe(true);
    expect(simulated.label).toContain('SIMULATED');
    expect(httpPost).not.toHaveBeenCalled();
    expect(metaCapiLiveGateFromEnv({})).toBe(false);
    expect(metaCapiLiveGateFromEnv({ OMA_META_CAPI_LIVE: '1' })).toBe(true);
  });

  it('posts once when gate+dataset+token+enabled; demo never posts', async () => {
    const httpPost = vi.fn(async () => ({ status: 200, body: { events_received: 1 } }));
    const sender = createMetaCapiSender({ httpPost, liveGate: true });
    const sent = await sender({ event, datasetId: '123', accessToken: 'tok', enabled: true });
    expect(sent.status).toBe('sent');
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(httpPost.mock.calls[0]![0]).toContain('/123/events');
    const demo = await sender({
      event: { ...event, source: 'demo' },
      datasetId: '123',
      accessToken: 'tok',
      enabled: true,
    });
    expect(demo.status).toBe('simulated');
    expect(httpPost).toHaveBeenCalledTimes(1);
    const failed = await createMetaCapiSender({
      httpPost: async () => ({ status: 400 }),
      liveGate: true,
    })({ event, datasetId: '123', accessToken: 'tok', enabled: true });
    expect(failed.status).toBe('failed');
  });
});

describe('coverage + broken-tracking alerts', () => {
  const now = new Date('2026-12-30T12:00:00Z');
  it('flags no-recent-events and send failure as broken', () => {
    const stale = assessMeasurementCoverage({
      configured: true,
      enabled: true,
      datasetId: '123',
      tokenConfigured: true,
      liveGate: true,
      lastEventAt: new Date('2026-12-20T12:00:00Z'),
      eventsLast7d: 0,
      pairedEvents: 0,
      totalEventsWindow: 0,
      lastSendStatus: 'sent',
      now,
    });
    expect(stale.status).toBe('broken');
    expect(stale.alerts.map((a) => a.code)).toContain('no_recent_events');

    const failed = assessMeasurementCoverage({
      configured: true,
      enabled: true,
      datasetId: '123',
      tokenConfigured: true,
      liveGate: true,
      lastEventAt: now,
      eventsLast7d: 4,
      pairedEvents: 2,
      totalEventsWindow: 4,
      lastSendStatus: 'failed',
      now,
    });
    expect(failed.status).toBe('broken');
    expect(failed.paired_pct).toBe(50);
  });

  it('healthy when recent paired events and sends ok; not_configured without dataset', () => {
    const healthy = assessMeasurementCoverage({
      configured: true,
      enabled: true,
      datasetId: '123',
      tokenConfigured: true,
      liveGate: true,
      lastEventAt: now,
      eventsLast7d: 10,
      pairedEvents: 9,
      totalEventsWindow: 10,
      lastSendStatus: 'sent',
      now,
    });
    expect(healthy.status).toBe('healthy');
    const bare = assessMeasurementCoverage({
      configured: false,
      enabled: false,
      datasetId: null,
      tokenConfigured: false,
      liveGate: false,
      lastEventAt: null,
      eventsLast7d: 0,
      pairedEvents: 0,
      totalEventsWindow: 0,
      lastSendStatus: null,
      now,
    });
    expect(bare.status).toBe('not_configured');
  });
});

describe('spend vs conversion summary + attribution gap', () => {
  it('compares platform metrics with OMA events and labels demo data', () => {
    const summary = summarizeMeasurement({
      days: 30,
      metrics: [
        { spend: 200, conversions: 10, revenue: 500, source: 'platform' },
        { spend: 50, conversions: 2, revenue: 0, source: 'demo' },
      ],
      events: [
        { eventName: 'purchase', source: 'server', value: 120, pixelSeen: true, capiSeen: true },
        { eventName: 'purchase', source: 'browser', value: 80, pixelSeen: true, capiSeen: false },
        { eventName: 'lead', source: 'server', value: null, pixelSeen: false, capiSeen: true },
        {
          eventName: 'view_product',
          source: 'browser',
          value: null,
          pixelSeen: true,
          capiSeen: false,
        },
        { eventName: 'purchase', source: 'demo', value: 999, pixelSeen: false, capiSeen: false },
        { eventName: 'lead', source: 'test', value: null, pixelSeen: false, capiSeen: false },
      ],
    });
    expect(summary.spend).toBe(250);
    expect(summary.platform_conversions).toBe(12);
    expect(summary.oma_events).toBe(4);
    expect(summary.oma_conversions).toBe(3);
    expect(summary.oma_revenue).toBe(200);
    expect(summary.attribution_gap.conversions).toBe(9);
    expect(summary.attribution_gap.revenue).toBe(300);
    expect(summary.demo.labelled).toBe(true);
    expect(summary.demo.demo_events).toBe(1);
    expect(summary.demo.test_events).toBe(1);
  });
});
