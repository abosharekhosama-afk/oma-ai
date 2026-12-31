/**
 * Measurement centre service: Meta Pixel/CAPI config, unified deduplicated
 * events, tracked UTM links, coverage alerts, spend-vs-conversion summary.
 * Framework-free with injected deps (prisma, HTTP poster, clock, randomness)
 * so it is unit-testable without a database or any real Meta call.
 *
 * Safety gates for a REAL Conversions API send — ALL must hold:
 *   1. env OMA_META_CAPI_LIVE=1 (explicit live gate, default off)
 *   2. brand config enabled=true
 *   3. Meta dataset id configured
 *   4. access token present (brand token encrypted at rest, or the
 *      META_CAPI_ACCESS_TOKEN environment fallback)
 *   5. test events additionally need a test_event_code; demo never sends
 * Otherwise the payload is built and the result is a labelled simulation.
 * Tokens are never returned, logged, or included in payloads/responses.
 */
import {
  DomainError,
  assessMeasurementCoverage,
  buildMetaPixelConfig,
  buildUtmUrl,
  createMetaCapiSender,
  decryptToken,
  encryptToken,
  isHttpDestination,
  isMeasurementEventName,
  isTrackedLinkSlug,
  measurementSeenFlags,
  metaCapiLiveGateFromEnv,
  metaEventNameFor,
  newId,
  parseMeasurementConfigInput,
  parseMeasurementEventInput,
  parseTrackedLinkInput,
  summarizeMeasurement,
  tokenKeyFromEnv,
  trackedLinkSlug,
  type CapiHttpPost,
  type MeasurementEventName,
  type MeasurementSource,
} from '@oma/domain';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  count(args: Row): Promise<number>;
};

export type MeasurementPrisma = {
  brandWorkspace: Delegate;
  campaign: Delegate;
  contentItem: Delegate;
  adCampaign: Delegate;
  adMetricDaily: Delegate;
  adMeasurementConfig: Delegate;
  adMeasurementEvent: Delegate;
  adTrackedLink: Delegate;
};

export type MeasurementDeps = {
  prisma: MeasurementPrisma;
  env?: Record<string, string | undefined>;
  httpPost: CapiHttpPost;
  now?: () => Date;
  random?: () => number;
  audit?: (input: {
    tenantId: string;
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string;
    afterRef?: string;
  }) => Promise<void>;
};

function validationError(errors: unknown) {
  return new DomainError(
    'VALIDATION_FAILED',
    'Invalid measurement input',
    400,
    'errors.validation_failed',
    errors as unknown[],
  );
}
function notFound(what: string) {
  return new DomainError('NOT_FOUND', `${what} not found`, 404, 'errors.not_found');
}
function money(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}
function iso(v: unknown): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

export class MeasurementService {
  constructor(private readonly deps: MeasurementDeps) {}

  private get env(): Record<string, string | undefined> {
    return this.deps.env ?? process.env;
  }
  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }
  private get prisma(): MeasurementPrisma {
    return this.deps.prisma;
  }

  private async audit(
    tenantId: string,
    userId: string,
    action: string,
    targetId: string,
    afterRef?: string,
  ): Promise<void> {
    await this.deps
      .audit?.({
        tenantId,
        actorUserId: userId,
        action,
        targetType: 'AdMeasurement',
        targetId,
        afterRef,
      })
      .catch(() => undefined);
  }

  private async assertBrand(tenantId: string, brandId: string): Promise<Row> {
    const brand = await this.prisma.brandWorkspace.findFirst({
      where: { tenantId, id: brandId },
      select: { id: true, name: true },
    });
    if (!brand) throw notFound('Brand');
    return brand;
  }

  /** Optional links must belong to the same tenant AND brand (isolation). */
  private async assertLinks(
    tenantId: string,
    brandId: string,
    links: {
      contentItemId?: string | null;
      campaignId?: string | null;
      adCampaignId?: string | null;
    },
  ): Promise<{ campaignName: string | null; adCampaignName: string | null }> {
    let campaignName: string | null = null;
    let adCampaignName: string | null = null;
    if (links.contentItemId) {
      const row = await this.prisma.contentItem.findFirst({
        where: { tenantId, brandId, id: links.contentItemId },
        select: { id: true },
      });
      if (!row) throw notFound('Content item');
    }
    if (links.campaignId) {
      const row = await this.prisma.campaign.findFirst({
        where: { tenantId, brandId, id: links.campaignId },
        select: { id: true, nameEn: true, nameAr: true },
      });
      if (!row) throw notFound('Campaign');
      campaignName = (row.nameEn as string) ?? (row.nameAr as string) ?? null;
    }
    if (links.adCampaignId) {
      const row = await this.prisma.adCampaign.findFirst({
        where: { tenantId, brandId, id: links.adCampaignId },
        select: { id: true, name: true },
      });
      if (!row) throw notFound('Ad campaign');
      adCampaignName = (row.name as string) ?? null;
    }
    return { campaignName, adCampaignName };
  }

  private async configRow(tenantId: string, brandId: string): Promise<Row | null> {
    return this.prisma.adMeasurementConfig.findFirst({ where: { tenantId, brandId } });
  }

  /** Resolve the CAPI token without ever exposing it. */
  private tokenState(config: Row | null): {
    configured: boolean;
    source: 'brand_encrypted' | 'environment' | 'none';
    token: string | null;
    decryptFailed: boolean;
  } {
    const enc = (config?.capiTokenEnc as string | null) ?? null;
    if (enc) {
      const key = tokenKeyFromEnv(this.env as NodeJS.ProcessEnv);
      if (key) {
        try {
          return {
            configured: true,
            source: 'brand_encrypted',
            token: decryptToken(enc, key),
            decryptFailed: false,
          };
        } catch {
          return { configured: true, source: 'brand_encrypted', token: null, decryptFailed: true };
        }
      }
      return { configured: true, source: 'brand_encrypted', token: null, decryptFailed: true };
    }
    const envToken = (this.env.META_CAPI_ACCESS_TOKEN ?? '').trim();
    if (envToken)
      return { configured: true, source: 'environment', token: envToken, decryptFailed: false };
    return { configured: false, source: 'none', token: null, decryptFailed: false };
  }

  private serializeConfig(config: Row | null) {
    const token = this.tokenState(config);
    return {
      configured: Boolean(config),
      meta_dataset_id: (config?.metaDatasetId as string | null) ?? null,
      enabled: Boolean(config?.enabled),
      test_event_code: (config?.testEventCode as string | null) ?? null,
      token_configured: token.configured,
      token_source: token.source,
      token_note:
        'Token is write-only: stored encrypted per brand (SOCIAL_TOKEN_ENCRYPTION_KEY) or supplied via META_CAPI_ACCESS_TOKEN env; never returned.',
      live_gate: metaCapiLiveGateFromEnv(this.env),
      live_gate_note:
        'Real CAPI sends require OMA_META_CAPI_LIVE=1 plus enabled config, dataset id and token; otherwise sends are labelled simulations.',
      last_send_status: (config?.lastSendStatus as string | null) ?? null,
      last_send_error: (config?.lastSendError as string | null) ?? null,
      last_send_at: iso(config?.lastSendAt),
      last_event_at: iso(config?.lastEventAt),
      updated_at: iso(config?.updatedAt),
    };
  }

  private async coverage(tenantId: string, brandId: string, config: Row | null) {
    const now = this.now();
    const since30 = new Date(now.getTime() - 30 * 24 * 3600_000);
    const rows = await this.prisma.adMeasurementEvent.findMany({
      where: { tenantId, brandId, occurredAt: { gte: since30 } },
      orderBy: { occurredAt: 'desc' },
    });
    const real = rows.filter((r) => r.source === 'browser' || r.source === 'server');
    const since7 = now.getTime() - 7 * 24 * 3600_000;
    const real7 = real.filter(
      (r) => r.occurredAt instanceof Date && r.occurredAt.getTime() >= since7,
    );
    const paired = real7.filter((r) => r.pixelSeen && r.capiSeen).length;
    const lastFromRows = real[0]?.occurredAt instanceof Date ? (real[0].occurredAt as Date) : null;
    const lastEventAt =
      config?.lastEventAt instanceof Date ? (config.lastEventAt as Date) : lastFromRows;
    const token = this.tokenState(config);
    const assessed = assessMeasurementCoverage({
      configured: Boolean(config),
      enabled: Boolean(config?.enabled),
      datasetId: (config?.metaDatasetId as string | null) ?? null,
      tokenConfigured: token.configured && !token.decryptFailed,
      liveGate: metaCapiLiveGateFromEnv(this.env),
      lastEventAt,
      eventsLast7d: real7.length,
      pairedEvents: paired,
      totalEventsWindow: real7.length,
      lastSendStatus: (config?.lastSendStatus as string | null) ?? null,
      now,
    });
    const alerts = [...assessed.alerts];
    if (token.decryptFailed) {
      alerts.push({
        code: 'token_undecryptable',
        severity: 'critical' as const,
        message_en: 'Stored CAPI token cannot be decrypted (missing/rotated encryption key).',
        message_ar: 'تعذر فك تشفير رمز CAPI المخزن (مفتاح التشفير مفقود أو تغيّر).',
      });
    }
    return {
      status: token.decryptFailed ? ('broken' as const) : assessed.status,
      alerts,
      last_event_at: lastEventAt ? lastEventAt.toISOString() : null,
      events_last_7d: real7.length,
      events_last_30d: real.length,
      paired_pixel_capi_events_7d: paired,
      paired_pct_7d: assessed.paired_pct,
      demo_events_30d: rows.filter((r) => r.source === 'demo').length,
      test_events_30d: rows.filter((r) => r.source === 'test').length,
    };
  }

  async getMeasurement(tenantId: string, brandId: string) {
    if (!brandId) throw validationError([{ field: 'brand_id', code: 'required' }]);
    const brand = await this.assertBrand(tenantId, brandId);
    const config = await this.configRow(tenantId, brandId);
    const coverage = await this.coverage(tenantId, brandId, config);
    const data = {
      brand_id: brandId,
      brand_name: (brand.name as string) ?? null,
      config: this.serializeConfig(config),
      pixel: buildMetaPixelConfig(
        (config?.metaDatasetId as string | null) ?? null,
        Boolean(config?.enabled),
      ),
      coverage,
      alerts: coverage.alerts,
    };
    return { data, ...data };
  }

  async putConfig(tenantId: string, userId: string, body: unknown) {
    const parsed = parseMeasurementConfigInput(body ?? {});
    if (!parsed.ok) throw validationError(parsed.errors);
    const input = parsed.value;
    await this.assertBrand(tenantId, input.brandId);
    const existing = await this.configRow(tenantId, input.brandId);

    const data: Row = {};
    if (input.metaDatasetId !== undefined) data.metaDatasetId = input.metaDatasetId;
    if (input.enabled !== undefined) data.enabled = input.enabled;
    if (input.testEventCode !== undefined) data.testEventCode = input.testEventCode;
    if (input.capiToken !== undefined) {
      if (input.capiToken === null) {
        data.capiTokenEnc = null;
      } else {
        const key = tokenKeyFromEnv(this.env as NodeJS.ProcessEnv);
        if (!key) {
          throw new DomainError(
            'PROVIDER_NOT_CONFIGURED',
            'Cannot store a CAPI token: SOCIAL_TOKEN_ENCRYPTION_KEY is not configured. Set it, or supply META_CAPI_ACCESS_TOKEN via the environment instead. The token was NOT stored.',
            503,
            'errors.ads.provider_not_configured',
            [{ code: 'TOKEN_ENCRYPTION_KEY_MISSING' }],
          );
        }
        data.capiTokenEnc = encryptToken(input.capiToken, key);
      }
    }

    const row = existing
      ? await this.prisma.adMeasurementConfig.update({ where: { id: existing.id }, data })
      : await this.prisma.adMeasurementConfig.create({
          data: {
            id: newId(),
            tenantId,
            brandId: input.brandId,
            metaDatasetId: null,
            enabled: false,
            testEventCode: null,
            capiTokenEnc: null,
            createdBy: userId,
            ...data,
          },
        });
    await this.audit(
      tenantId,
      userId,
      'ads.measurement_config_updated',
      row.id as string,
      `enabled:${Boolean(row.enabled)} dataset:${row.metaDatasetId ? 'set' : 'unset'} token:${row.capiTokenEnc ? 'set' : 'unset'}`,
    );
    const coverage = await this.coverage(tenantId, input.brandId, row);
    const out = {
      brand_id: input.brandId,
      config: this.serializeConfig(row),
      pixel: buildMetaPixelConfig(
        (row.metaDatasetId as string | null) ?? null,
        Boolean(row.enabled),
      ),
      coverage,
      alerts: coverage.alerts,
    };
    return { data: out, ...out };
  }

  private serializeEvent(row: Row) {
    return {
      id: row.id,
      brand_id: row.brandId,
      event_name: row.eventName,
      meta_event_name: row.metaEventName,
      event_id: row.eventId,
      source: row.source,
      pixel_seen: Boolean(row.pixelSeen),
      capi_seen: Boolean(row.capiSeen),
      value: row.value === null || row.value === undefined ? null : money(row.value),
      currency: row.currency ?? null,
      content_id: row.contentId ?? null,
      campaign_id: row.campaignId ?? null,
      ad_campaign_id: row.adCampaignId ?? null,
      url: row.url ?? null,
      is_demo: Boolean(row.isDemo),
      is_test: Boolean(row.isTest),
      send_status: row.sendStatus,
      occurred_at: iso(row.occurredAt),
    };
  }

  /**
   * Ingest one event. Browser+server twins (same event_id) merge into one
   * row; `deduped` reports that the row already existed. A CAPI send is
   * attempted on the first server/test arrival only.
   */
  async ingestEvent(
    tenantId: string,
    userId: string,
    body: unknown,
    opts: { forceSource?: MeasurementSource } = {},
  ) {
    const parsed = parseMeasurementEventInput(body ?? {});
    if (!parsed.ok) throw validationError(parsed.errors);
    const input = parsed.value;
    if (opts.forceSource) input.source = opts.forceSource;
    await this.assertBrand(tenantId, input.brandId);
    await this.assertLinks(tenantId, input.brandId, {
      campaignId: input.campaignId,
      adCampaignId: input.adCampaignId,
    });

    const now = this.now();
    const existing = await this.prisma.adMeasurementEvent.findFirst({
      where: {
        tenantId,
        brandId: input.brandId,
        eventName: input.eventName,
        eventId: input.eventId,
      },
    });
    const flags = measurementSeenFlags(
      existing
        ? { pixelSeen: Boolean(existing.pixelSeen), capiSeen: Boolean(existing.capiSeen) }
        : null,
      input.source,
    );
    const capiAlreadySeen = Boolean(existing?.capiSeen);

    let row: Row;
    if (existing) {
      const fill: Row = { pixelSeen: flags.pixelSeen, capiSeen: flags.capiSeen };
      if (existing.value == null && input.value !== null) fill.value = input.value;
      if (!existing.currency && input.currency) fill.currency = input.currency;
      if (!existing.contentId && input.contentId) fill.contentId = input.contentId;
      if (!existing.campaignId && input.campaignId) fill.campaignId = input.campaignId;
      if (!existing.adCampaignId && input.adCampaignId) fill.adCampaignId = input.adCampaignId;
      if (!existing.url && input.url) fill.url = input.url;
      row = await this.prisma.adMeasurementEvent.update({ where: { id: existing.id }, data: fill });
    } else {
      row = await this.prisma.adMeasurementEvent.create({
        data: {
          id: newId(),
          tenantId,
          brandId: input.brandId,
          eventName: input.eventName,
          metaEventName: metaEventNameFor(input.eventName),
          eventId: input.eventId,
          source: input.source,
          pixelSeen: flags.pixelSeen,
          capiSeen: flags.capiSeen,
          value: input.value,
          currency: input.currency,
          contentId: input.contentId,
          campaignId: input.campaignId,
          adCampaignId: input.adCampaignId,
          url: input.url,
          utmJson: JSON.stringify(input.utm),
          isDemo: input.source === 'demo',
          isTest: input.source === 'test',
          sendStatus: 'not_sent',
          occurredAt: now,
        },
      });
    }

    // Config row tracks last event/send for coverage; create a minimal one
    // on first contact so broken-tracking detection has a baseline.
    let config = await this.configRow(tenantId, input.brandId);
    if (!config) {
      config = await this.prisma.adMeasurementConfig.create({
        data: {
          id: newId(),
          tenantId,
          brandId: input.brandId,
          metaDatasetId: null,
          enabled: false,
          createdBy: userId,
        },
      });
    }

    let send: {
      status: string;
      simulated: boolean;
      label: string;
      http_status?: number;
      error?: string;
      meta_payload?: Record<string, unknown>;
    };
    if (input.source === 'browser') {
      send = {
        status: 'skipped',
        simulated: false,
        label:
          'Browser/Pixel arrival recorded; CAPI send happens on the server twin with the same event_id.',
      };
    } else if (input.source === 'server' && capiAlreadySeen) {
      send = {
        status: 'skipped',
        simulated: false,
        label: 'Deduplicated: this event_id was already received from the server; not sent again.',
      };
    } else {
      const token = this.tokenState(config);
      const sender = createMetaCapiSender({
        httpPost: this.deps.httpPost,
        liveGate: metaCapiLiveGateFromEnv(this.env),
      });
      const result = await sender({
        event: {
          eventName: input.eventName,
          eventId: input.eventId,
          source: input.source,
          value: (row.value as number | null) ?? input.value,
          currency: (row.currency as string | null) ?? input.currency,
          contentId: (row.contentId as string | null) ?? input.contentId,
          url: (row.url as string | null) ?? input.url,
          occurredAt: row.occurredAt instanceof Date ? row.occurredAt : now,
        },
        datasetId: (config.metaDatasetId as string | null) ?? null,
        accessToken: token.token,
        enabled: Boolean(config.enabled),
        testEventCode: (config.testEventCode as string | null) ?? null,
      });
      send = {
        status: result.status,
        simulated: result.simulated,
        label: result.label,
        http_status: result.http_status,
        error: result.error,
        meta_payload: result.payload,
      };
      row = await this.prisma.adMeasurementEvent.update({
        where: { id: row.id },
        data: { sendStatus: result.status, sendError: result.error ?? null },
      });
      config = await this.prisma.adMeasurementConfig.update({
        where: { id: config.id },
        data: {
          lastSendStatus: result.status,
          lastSendError: result.error ?? null,
          lastSendAt: now,
        },
      });
    }

    if (input.source === 'browser' || input.source === 'server') {
      await this.prisma.adMeasurementConfig.update({
        where: { id: config.id },
        data: { lastEventAt: now },
      });
    }

    const data = { ...this.serializeEvent(row), deduped: flags.deduped, send };
    return { data, deduped: flags.deduped, send };
  }

  async testEvent(tenantId: string, userId: string, body: Record<string, unknown>) {
    const brandId = typeof body?.brand_id === 'string' ? body.brand_id : '';
    if (!brandId) throw validationError([{ field: 'brand_id', code: 'required' }]);
    const eventName: MeasurementEventName = isMeasurementEventName(body?.event_name)
      ? body.event_name
      : 'lead';
    const result = await this.ingestEvent(
      tenantId,
      userId,
      {
        brand_id: brandId,
        event_name: eventName,
        event_id: `test_${newId()}`,
        source: 'test',
        value: body?.value ?? null,
        currency: body?.currency ?? null,
        url: body?.url ?? null,
      },
      { forceSource: 'test' },
    );
    await this.audit(
      tenantId,
      userId,
      'ads.measurement_test_event',
      String(result.data.id),
      `event:${eventName} send:${result.send.status}`,
    );
    return {
      ...result,
      test: true,
      note_en:
        'Test event recorded with source=test. It reaches Meta Test Events only when the live gate, dataset, token, enabled config and a test_event_code are all present; otherwise the send is a labelled simulation.',
      note_ar:
        'سُجل حدث اختبار بمصدر test. يصل إلى Meta Test Events فقط عند توفر بوابة الإرسال الحي ومجموعة البيانات والرمز وتفعيل الإعداد وكود حدث الاختبار؛ وإلا فالإرسال محاكاة موسومة.',
    };
  }

  private serializeLink(row: Row) {
    return {
      id: row.id,
      brand_id: row.brandId,
      slug: row.slug,
      url: `/r/${row.slug}`,
      tracked_path: `/r/${row.slug}`,
      destination_url: row.finalUrl,
      destination_url_original: row.destinationUrl,
      utm: {
        utm_source: row.utmSource ?? null,
        utm_medium: row.utmMedium ?? null,
        utm_campaign: row.utmCampaign ?? null,
        utm_term: row.utmTerm ?? null,
        utm_content: row.utmContent ?? null,
      },
      content_id: row.contentItemId ?? null,
      campaign_id: row.campaignId ?? null,
      ad_campaign_id: row.adCampaignId ?? null,
      click_count: Number(row.clickCount ?? 0),
      last_clicked_at: iso(row.lastClickedAt),
      created_at: iso(row.createdAt),
    };
  }

  async createLink(tenantId: string, userId: string, body: unknown) {
    const parsed = parseTrackedLinkInput(body ?? {});
    if (!parsed.ok) throw validationError(parsed.errors);
    const input = parsed.value;
    await this.assertBrand(tenantId, input.brandId);
    const names = await this.assertLinks(tenantId, input.brandId, {
      contentItemId: input.contentItemId,
      campaignId: input.campaignId,
      adCampaignId: input.adCampaignId,
    });
    const utm = {
      source: input.utm.source,
      medium: input.utm.medium,
      campaign: input.utm.campaign ?? names.adCampaignName ?? names.campaignName,
      term: input.utm.term,
      content: input.utm.content ?? input.contentItemId,
    };
    const finalUrl = buildUtmUrl(input.destinationUrl, utm);
    if (!finalUrl) throw validationError([{ field: 'destination_url', code: 'invalid' }]);
    const finalParams = new URL(finalUrl).searchParams;

    let slug = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = trackedLinkSlug(this.deps.random);
      const clash = await this.prisma.adTrackedLink.findFirst({ where: { slug: candidate } });
      if (!clash) {
        slug = candidate;
        break;
      }
    }
    if (!slug) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Could not allocate a link slug',
        409,
        'errors.conflict',
      );
    }
    const row = await this.prisma.adTrackedLink.create({
      data: {
        id: newId(),
        tenantId,
        brandId: input.brandId,
        slug,
        destinationUrl: input.destinationUrl,
        finalUrl,
        utmSource: finalParams.get('utm_source'),
        utmMedium: finalParams.get('utm_medium'),
        utmCampaign: finalParams.get('utm_campaign'),
        utmTerm: finalParams.get('utm_term'),
        utmContent: finalParams.get('utm_content'),
        contentItemId: input.contentItemId,
        campaignId: input.campaignId,
        adCampaignId: input.adCampaignId,
        clickCount: 0,
        createdBy: userId,
      },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.measurement_link_created',
      row.id as string,
      `slug:${slug}`,
    );
    const data = this.serializeLink(row);
    return { data, slug: data.slug, url: data.url, destination_url: data.destination_url };
  }

  async listLinks(tenantId: string, brandId: string) {
    if (!brandId) throw validationError([{ field: 'brand_id', code: 'required' }]);
    await this.assertBrand(tenantId, brandId);
    const rows = await this.prisma.adTrackedLink.findMany({
      where: { tenantId, brandId },
      orderBy: { createdAt: 'desc' },
    });
    return { data: rows.map((r) => this.serializeLink(r)) };
  }

  /**
   * Public redirect resolution: only pre-registered slugs resolve, only to
   * their stored http(s) destination (re-validated), and the click counts.
   * Returns null for unknown/invalid slugs (controller answers 404).
   */
  async resolveRedirect(slug: string): Promise<string | null> {
    if (!isTrackedLinkSlug(slug)) return null;
    const row = await this.prisma.adTrackedLink.findFirst({ where: { slug } });
    if (!row) return null;
    const finalUrl = row.finalUrl as string;
    if (!isHttpDestination(finalUrl)) return null;
    await this.prisma.adTrackedLink.update({
      where: { id: row.id },
      data: { clickCount: { increment: 1 }, lastClickedAt: this.now() },
    });
    return finalUrl;
  }

  async summary(tenantId: string, brandId: string, daysRaw?: string) {
    if (!brandId) throw validationError([{ field: 'brand_id', code: 'required' }]);
    await this.assertBrand(tenantId, brandId);
    const parsedDays = Number(daysRaw ?? 30);
    const days = Number.isFinite(parsedDays)
      ? Math.min(90, Math.max(1, Math.floor(parsedDays)))
      : 30;
    const now = this.now();
    const from = new Date(now.getTime() - days * 24 * 3600_000);
    const metricFrom = new Date(
      Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()),
    );

    const campaigns = await this.prisma.adCampaign.findMany({
      where: { tenantId, brandId },
      select: { id: true },
    });
    const campaignIds = campaigns.map((c) => c.id as string);
    const metricRows = campaignIds.length
      ? await this.prisma.adMetricDaily.findMany({
          where: { tenantId, adCampaignId: { in: campaignIds }, date: { gte: metricFrom } },
        })
      : [];
    const eventRows = await this.prisma.adMeasurementEvent.findMany({
      where: { tenantId, brandId, occurredAt: { gte: from } },
    });
    const config = await this.configRow(tenantId, brandId);
    const coverage = await this.coverage(tenantId, brandId, config);

    const totals = summarizeMeasurement({
      days,
      metrics: metricRows.map((r) => ({
        spend: money(r.spend),
        conversions: Number(r.conversions ?? 0),
        revenue: money(r.revenue),
        source: String(r.source ?? ''),
      })),
      events: eventRows.map((r) => ({
        eventName: String(r.eventName),
        source: String(r.source),
        value: r.value === null || r.value === undefined ? null : money(r.value),
        pixelSeen: Boolean(r.pixelSeen),
        capiSeen: Boolean(r.capiSeen),
      })),
    });
    return {
      brand_id: brandId,
      generated_at: now.toISOString(),
      ...totals,
      coverage,
      alerts: coverage.alerts,
    };
  }
}
