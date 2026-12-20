/**
 * Ads & Promotion provider service: connections, import/sync, create-on-
 * provider (PAUSED first), manage, estimate, kill-switch.
 * Framework-free with injected deps so it is unit-testable with mocked
 * provider adapters / prisma; the controller wires the real deps.
 *
 * Safety: write operations require the adapter's write gate (Meta:
 * META_ADS_MODE=live + META_ADS_WRITE=1). Read-only connections can import
 * and sync metrics but can never create/pause/spend. Provider failures set
 * blockedReason and throw a stable DomainError — never silent divergence.
 */
import {
  AD_PLATFORMS,
  AdsProviderError,
  DomainError,
  gatedAdsMissingEnv,
  isAdObjective,
  isAdPlatform,
  metaAdsScopesForEnv,
  newId,
  parseStoredAdAudience,
  parseStoredAdCreative,
  type AdPlatform,
  type AdsCreateInput,
  type AdsProviderAdapter,
} from '@oma/domain';
import type { AdsConnection, AdsSyncPrisma, AdsSyncResult } from '@oma/db';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  upsert(args: Row): Promise<Row>;
  deleteMany(args: Row): Promise<{ count: number }>;
  count(args: Row): Promise<number>;
};

export type AdsServicePrisma = AdsSyncPrisma & {
  brandWorkspace: Delegate;
  adCampaign: Delegate;
};

export type AdsProviderDeps = {
  prisma: AdsServicePrisma;
  env?: NodeJS.ProcessEnv;
  adapterFor: (platform: AdPlatform) => AdsProviderAdapter;
  resolveConnection: (
    tenantId: string,
    brandId: string,
    platform: AdPlatform,
    opts?: { requireAccount?: boolean },
  ) => Promise<AdsConnection>;
  syncAccount: (
    tenantId: string,
    brandId: string,
    platform: AdPlatform,
    days?: number,
  ) => Promise<AdsSyncResult>;
  mirrorMetaLink: (metaLink: Row) => Promise<unknown>;
  /** Existing MetaAdsService flows (OAuth start / accounts / select / disconnect). */
  meta: {
    startOAuth(tenantId: string, userId: string, brandId: string): Promise<unknown>;
    listAccounts(tenantId: string, brandId: string): Promise<{ data: unknown[] }>;
    selectAccount(
      tenantId: string,
      userId: string,
      brandId: string,
      body: { ad_account_id?: unknown },
    ): Promise<unknown>;
    disconnect(tenantId: string, userId: string, brandId: string): Promise<unknown>;
  };
  audit?: (input: {
    tenantId: string;
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string;
    afterRef?: string;
  }) => Promise<void>;
};

const PROVIDER_HTTP: Record<string, number> = {
  PROVIDER_NOT_CONFIGURED: 503,
  PROVIDER_AUTH_FAILED: 409,
  PROVIDER_PERMISSION_DENIED: 403,
  PROVIDER_RATE_LIMITED: 429,
  PROVIDER_VALIDATION: 400,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_ERROR: 502,
};

export function providerDomainError(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  if (err instanceof AdsProviderError) {
    return new DomainError(
      err.code === 'PROVIDER_NOT_CONFIGURED' ? 'PROVIDER_NOT_CONFIGURED' : 'CONFLICT_STATE',
      err.message,
      PROVIDER_HTTP[err.code] ?? 502,
      `errors.ads.${err.code.toLowerCase()}`,
      [{ code: err.code, provider_code: err.providerCode }],
    );
  }
  return new DomainError(
    'CONFLICT_STATE',
    String((err as Error)?.message ?? err).slice(0, 300),
    502,
    'errors.ads.provider_error',
    [{ code: 'PROVIDER_ERROR' }],
  );
}

function notConnected(platform: string): DomainError {
  return new DomainError(
    'CONFLICT_STATE',
    `Connect a ${platform} ad account for this brand first.`,
    409,
    'errors.ads.account_not_connected',
    [{ code: 'AD_ACCOUNT_NOT_CONNECTED', platform }],
  );
}

function writeNotEnabled(platform: string): DomainError {
  return new DomainError(
    'PROVIDER_NOT_CONFIGURED',
    platform === 'meta'
      ? 'Meta Ads write access is not enabled (META_ADS_MODE=live and META_ADS_WRITE=1, with ads_management approved). The connection is read-only.'
      : `${platform} Ads write access is not enabled yet.`,
    503,
    'errors.ads.provider_not_configured',
    [{ code: 'PROVIDER_NOT_CONFIGURED', platform, write_enabled: false }],
  );
}

function money(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function dateOnly(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10);
}

export class AdsProviderService {
  constructor(private readonly deps: AdsProviderDeps) {}

  private get env(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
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
        targetType: 'AdCampaign',
        targetId,
        afterRef,
      })
      .catch(() => undefined);
  }

  private async assertBrand(tenantId: string, brandId: string): Promise<void> {
    const brand = await this.deps.prisma.brandWorkspace.findFirst({
      where: { tenantId, id: brandId },
      select: { id: true },
    });
    if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
  }

  assertPlatform(platform: string): AdPlatform {
    if (!isAdPlatform(platform)) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Invalid platform',
        400,
        'errors.validation_failed',
        [{ field: 'platform', code: 'invalid' }],
      );
    }
    return platform;
  }

  /** Connection status per platform for one brand (all four platforms, always). */
  async connections(tenantId: string, brandId: string) {
    await this.assertBrand(tenantId, brandId);
    const [links, metaLink] = await Promise.all([
      this.deps.prisma.adAccountLink.findMany({ where: { tenantId, brandId } }),
      this.deps.prisma.metaAdsLink.findFirst({ where: { tenantId, brandId } }),
    ]);
    const byPlatform = new Map(links.map((l) => [String(l.platform), l]));
    return {
      data: AD_PLATFORMS.map((platform) => {
        const adapter = this.deps.adapterFor(platform);
        const link = byPlatform.get(platform) ?? null;
        const meta = platform === 'meta' ? metaLink : null;
        const status = String(meta?.status ?? link?.status ?? 'NOT_CONNECTED');
        return {
          platform,
          brand_id: brandId,
          status,
          connected: status === 'CONNECTED',
          configured: adapter.configured(this.env),
          write_enabled: adapter.writeEnabled(this.env),
          missing_env: platform === 'meta' ? [] : gatedAdsMissingEnv(platform, this.env),
          scopes: platform === 'meta' ? metaAdsScopesForEnv(this.env) : [],
          external_account_id:
            (meta?.adAccountId as string | null) ??
            (link?.externalAccountId as string | null) ??
            null,
          external_account_name:
            (meta?.adAccountName as string | null) ??
            (link?.externalAccountName as string | null) ??
            null,
          currency: (meta?.currency as string | null) ?? (link?.currency as string | null) ?? null,
          page_id: (meta?.pageId as string | null) ?? (link?.pageId as string | null) ?? null,
          ig_account_id:
            (meta?.igAccountId as string | null) ?? (link?.igAccountId as string | null) ?? null,
          whatsapp_number:
            (meta?.whatsappNumber as string | null) ??
            (link?.whatsappNumber as string | null) ??
            null,
          token_expires_at:
            ((meta?.tokenExpiresAt ?? link?.tokenExpiresAt) as Date | null)?.toISOString() ?? null,
          last_sync_at:
            ((link?.lastSyncAt ?? meta?.lastSyncAt) as Date | null)?.toISOString() ?? null,
          last_error:
            (link?.lastError as string | null) ?? (meta?.lastError as string | null) ?? null,
        };
      }),
    };
  }

  /** Start OAuth. Meta reuses the existing flow (write scopes only when gated on). */
  async connectStart(tenantId: string, userId: string, brandId: string, platform: AdPlatform) {
    await this.assertBrand(tenantId, brandId);
    if (platform === 'meta') return this.deps.meta.startOAuth(tenantId, userId, brandId);
    const missing = gatedAdsMissingEnv(platform, this.env);
    throw new DomainError(
      'PROVIDER_NOT_CONFIGURED',
      missing.length
        ? `${platform} Ads is not configured (missing ${missing.join(', ')}).`
        : `${platform} Ads live connection is not enabled yet (pending live verification).`,
      503,
      'errors.ads.provider_not_configured',
      [{ code: 'PROVIDER_NOT_CONFIGURED', platform, missing_env: missing }],
    );
  }

  async listAccounts(tenantId: string, brandId: string, platform: AdPlatform) {
    await this.assertBrand(tenantId, brandId);
    if (platform === 'meta') return this.deps.meta.listAccounts(tenantId, brandId);
    const connection = await this.deps.resolveConnection(tenantId, brandId, platform, {
      requireAccount: false,
    });
    if (!connection.ok) throw notConnected(platform);
    try {
      return { data: await this.deps.adapterFor(platform).listAccounts(connection.ctx) };
    } catch (err) {
      throw providerDomainError(err);
    }
  }

  /** Pages + linked IG accounts available to the connected token (Meta). */
  async listAssets(tenantId: string, brandId: string, platform: AdPlatform) {
    await this.assertBrand(tenantId, brandId);
    const connection = await this.deps.resolveConnection(tenantId, brandId, platform, {
      requireAccount: false,
    });
    if (!connection.ok) {
      if (connection.reason === 'disabled' || connection.reason === 'provider_not_configured') {
        throw writeNotEnabled(platform);
      }
      throw notConnected(platform);
    }
    try {
      return { data: await this.deps.adapterFor(platform).listAssets(connection.ctx) };
    } catch (err) {
      throw providerDomainError(err);
    }
  }

  /**
   * Select ad account and/or assets (page / IG / WhatsApp number).
   * Meta account selection reuses MetaAdsService (validates against the
   * provider list); assets are stored on MetaAdsLink + mirrored.
   */
  async select(tenantId: string, userId: string, brandId: string, platform: AdPlatform, body: Row) {
    await this.assertBrand(tenantId, brandId);
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const pageId = str(body.page_id);
    const igAccountId = str(body.ig_account_id);
    let whatsappNumber = str(body.whatsapp_number);
    if (whatsappNumber) {
      const digits = whatsappNumber.replace(/[^0-9]/g, '');
      if (digits.length < 7 || digits.length > 15) {
        throw new DomainError(
          'VALIDATION_FAILED',
          'Invalid WhatsApp number',
          400,
          'errors.validation_failed',
          [{ field: 'whatsapp_number', code: 'invalid' }],
        );
      }
      whatsappNumber = digits;
    }
    const assets: Row = {};
    if (pageId !== undefined) assets.pageId = pageId;
    if (igAccountId !== undefined) assets.igAccountId = igAccountId;
    if (whatsappNumber !== undefined) assets.whatsappNumber = whatsappNumber;

    if (platform === 'meta') {
      if (body.ad_account_id !== undefined && body.ad_account_id !== null) {
        await this.deps.meta.selectAccount(tenantId, userId, brandId, {
          ad_account_id: body.ad_account_id,
        });
      }
      const metaLink = await this.deps.prisma.metaAdsLink.findFirst({
        where: { tenantId, brandId },
      });
      if (!metaLink) throw notConnected(platform);
      const updated = Object.keys(assets).length
        ? await this.deps.prisma.metaAdsLink.update({ where: { id: metaLink.id }, data: assets })
        : metaLink;
      await this.deps.mirrorMetaLink(updated).catch(() => undefined);
      await this.audit(
        tenantId,
        userId,
        'ads.connection_assets_selected',
        brandId,
        'platform:meta',
      );
      return (await this.connections(tenantId, brandId)).data.find((c) => c.platform === 'meta');
    }

    const link = await this.deps.prisma.adAccountLink.findFirst({
      where: { tenantId, brandId, platform },
    });
    if (!link) throw notConnected(platform);
    const data: Row = { ...assets };
    if (str(body.ad_account_id)) data.externalAccountId = str(body.ad_account_id);
    await this.deps.prisma.adAccountLink.update({ where: { id: link.id }, data });
    await this.audit(
      tenantId,
      userId,
      'ads.connection_assets_selected',
      brandId,
      `platform:${platform}`,
    );
    return (await this.connections(tenantId, brandId)).data.find((c) => c.platform === platform);
  }

  async disconnect(tenantId: string, userId: string, brandId: string, platform: AdPlatform) {
    await this.assertBrand(tenantId, brandId);
    if (platform === 'meta') {
      const res = await this.deps.meta.disconnect(tenantId, userId, brandId);
      await this.audit(tenantId, userId, 'ads.connection_disconnected', brandId, 'platform:meta');
      return res;
    }
    await this.deps.prisma.adAccountLink.upsert({
      where: { tenantId_brandId_platform: { tenantId, brandId, platform } },
      create: { id: newId(), tenantId, brandId, platform, status: 'NOT_CONNECTED' },
      update: {
        status: 'NOT_CONNECTED',
        externalAccountId: null,
        externalAccountName: null,
        pageId: null,
        igAccountId: null,
        whatsappNumber: null,
        tokenEnc: null,
        tokenExpiresAt: null,
        lastError: null,
      },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.connection_disconnected',
      brandId,
      `platform:${platform}`,
    );
    return { data: { disconnected: true, platform } };
  }

  /** Import provider campaigns + ingest metrics for one connection. */
  async syncConnection(
    tenantId: string,
    userId: string,
    brandId: string,
    platform: AdPlatform,
    days?: number,
  ) {
    await this.assertBrand(tenantId, brandId);
    const res = await this.deps.syncAccount(tenantId, brandId, platform, days);
    if (!res.ok) {
      throw new DomainError(
        res.reason === 'provider_not_configured' || res.reason === 'disabled'
          ? 'PROVIDER_NOT_CONFIGURED'
          : 'CONFLICT_STATE',
        res.message,
        res.reason === 'not_connected' ? 409 : 502,
        res.reason === 'not_connected'
          ? 'errors.ads.account_not_connected'
          : 'errors.ads.provider_error',
        [{ code: res.code ?? res.reason.toUpperCase(), platform }],
      );
    }
    await this.audit(
      tenantId,
      userId,
      'ads.connection_synced',
      brandId,
      `platform:${platform} imported:${res.imported} updated:${res.updated} metrics:${res.metricRows}`,
    );
    return { data: res };
  }

  private createInput(row: Row, idempotencyKey: string): AdsCreateInput {
    return {
      campaignId: String(row.id),
      idempotencyKey,
      name: String(row.name),
      objective: isAdObjective(row.objective) ? row.objective : 'traffic',
      budgetTotal: money(row.budgetTotal),
      budgetDaily: row.budgetDaily == null ? null : money(row.budgetDaily),
      currency: String(row.currency ?? 'USD'),
      startDate: dateOnly(row.startDate),
      endDate: dateOnly(row.endDate),
      audience: parseStoredAdAudience(String(row.audienceJson ?? '{}')),
      creative: parseStoredAdCreative(String(row.creativeJson ?? '{}')),
      destinationType: row.destinationType === 'whatsapp' ? 'whatsapp' : 'url',
      destinationUrl: (row.destinationUrl as string | null) ?? null,
      whatsappNumber: (row.whatsappNumber as string | null) ?? null,
    };
  }

  /**
   * Create the provider objects PAUSED (or reuse via idempotency key).
   * Returns the updated row; status stays 'paused' — resume goes live.
   */
  async createOnProvider(tenantId: string, userId: string, row: Row): Promise<Row> {
    const platform = this.assertPlatform(String(row.platform));
    if (row.externalCampaignId) return row;
    const adapter = this.deps.adapterFor(platform);
    if (!adapter.writeEnabled(this.env)) {
      const err = writeNotEnabled(platform);
      await this.markBlocked(row, err.message);
      throw err;
    }
    const connection = await this.deps.resolveConnection(tenantId, String(row.brandId), platform);
    if (!connection.ok) {
      const err = notConnected(platform);
      await this.markBlocked(row, connection.message);
      throw err;
    }
    const idempotencyKey = String(row.idempotencyKey ?? `ad-${row.id}`);
    if (!row.idempotencyKey) {
      await this.deps.prisma.adCampaign.update({
        where: { id: row.id },
        data: { idempotencyKey },
      });
    }
    try {
      const created = await adapter.createCampaignPaused(
        connection.ctx,
        this.createInput(row, idempotencyKey),
      );
      const updated = await this.deps.prisma.adCampaign.update({
        where: { id: row.id },
        data: {
          externalCampaignId: created.externalCampaignId,
          externalAdSetId: created.externalAdSetId,
          externalAdId: created.externalAdId,
          externalStatus: 'PAUSED',
          status: 'paused',
          mode: 'live',
          blockedReason: null,
          lastSyncedAt: new Date(),
        },
      });
      await this.audit(
        tenantId,
        userId,
        'ads.campaign_provider_created',
        String(row.id),
        `platform:${platform} external:${created.externalCampaignId} reused:${created.reused}`,
      );
      return updated;
    } catch (err) {
      const domainErr = providerDomainError(err);
      await this.markBlocked(row, domainErr.message);
      throw domainErr;
    }
  }

  private async markBlocked(row: Row, message: string): Promise<void> {
    await this.deps.prisma.adCampaign
      .update({ where: { id: row.id }, data: { blockedReason: message.slice(0, 500) } })
      .catch(() => undefined);
  }

  private async writeConnection(tenantId: string, row: Row) {
    const platform = this.assertPlatform(String(row.platform));
    const adapter = this.deps.adapterFor(platform);
    if (!adapter.writeEnabled(this.env)) throw writeNotEnabled(platform);
    const connection = await this.deps.resolveConnection(tenantId, String(row.brandId), platform);
    if (!connection.ok) throw notConnected(platform);
    return { platform, adapter, ctx: connection.ctx };
  }

  /** Push a manage action to the provider (external rows), then update locally. */
  async manageExternal(
    tenantId: string,
    userId: string,
    row: Row,
    action: 'pause' | 'resume' | 'archive' | 'budget' | 'end_date',
    body: Row = {},
  ): Promise<Row> {
    if (!row.externalCampaignId) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Campaign is not on the provider yet; activate it first.',
        409,
        'errors.ads.not_on_provider',
        [{ code: 'AD_NOT_ON_PROVIDER' }],
      );
    }
    const { platform, adapter, ctx } = await this.writeConnection(tenantId, row).catch(
      async (err: unknown) => {
        await this.markBlocked(row, (err as Error).message);
        throw err;
      },
    );
    const ref = {
      externalCampaignId: String(row.externalCampaignId),
      externalAdSetId: (row.externalAdSetId as string | null) ?? null,
      externalAdId: (row.externalAdId as string | null) ?? null,
    };
    const local: Row = { blockedReason: null, lastSyncedAt: new Date() };
    try {
      if (action === 'pause') {
        await adapter.setStatus(ctx, ref, 'PAUSED');
        local.status = 'paused';
        local.externalStatus = 'PAUSED';
      } else if (action === 'resume') {
        await adapter.setStatus(ctx, ref, 'ACTIVE');
        local.status = 'active';
        local.mode = 'live';
        local.externalStatus = 'ACTIVE';
      } else if (action === 'archive') {
        await adapter.archive(ctx, ref.externalCampaignId);
        local.status = 'archived';
        local.externalStatus = 'ARCHIVED';
        local.archivedAt = new Date();
      } else {
        const budgetTotal = body.budget_total !== undefined ? money(body.budget_total) : undefined;
        const budgetDaily =
          body.budget_daily !== undefined
            ? body.budget_daily === null
              ? null
              : money(body.budget_daily)
            : undefined;
        const endDate =
          action === 'end_date' || body.end_date !== undefined
            ? String(body.end_date ?? '')
            : undefined;
        if (budgetTotal !== undefined && budgetTotal <= 0) {
          throw new DomainError(
            'VALIDATION_FAILED',
            'budget_total must be positive',
            400,
            'errors.validation_failed',
            [{ field: 'budget_total', code: 'must_be_positive' }],
          );
        }
        if (budgetDaily != null && budgetDaily <= 0) {
          throw new DomainError(
            'VALIDATION_FAILED',
            'budget_daily must be positive',
            400,
            'errors.validation_failed',
            [{ field: 'budget_daily', code: 'must_be_positive' }],
          );
        }
        if (endDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
          throw new DomainError(
            'VALIDATION_FAILED',
            'end_date must be YYYY-MM-DD',
            400,
            'errors.validation_failed',
            [{ field: 'end_date', code: 'invalid' }],
          );
        }
        await adapter.updateBudget(ctx, ref, { budgetTotal, budgetDaily, endDate });
        if (budgetTotal !== undefined) local.budgetTotal = budgetTotal;
        if (budgetDaily !== undefined) local.budgetDaily = budgetDaily;
        if (endDate) local.endDate = new Date(`${endDate}T00:00:00.000Z`);
      }
    } catch (err) {
      const domainErr = providerDomainError(err);
      await this.markBlocked(row, domainErr.message);
      throw domainErr;
    }
    const updated = await this.deps.prisma.adCampaign.update({
      where: { id: row.id },
      data: local,
    });
    await this.audit(
      tenantId,
      userId,
      `ads.campaign_${action === 'end_date' ? 'end_date_updated' : action === 'budget' ? 'budget_updated' : `${action}d`}`,
      String(row.id),
      `platform:${platform} external:${ref.externalCampaignId}`,
    );
    return updated;
  }

  /** Delivery estimate; honest unavailable when not connected/configured. */
  async estimate(tenantId: string, brandId: string, platform: AdPlatform, input: Row) {
    await this.assertBrand(tenantId, brandId);
    const adapter = this.deps.adapterFor(platform);
    if (!adapter.configured(this.env)) {
      return { data: { available: false, reason: 'provider_not_configured', platform } };
    }
    const connection = await this.deps.resolveConnection(tenantId, brandId, platform);
    if (!connection.ok) {
      return {
        data: {
          available: false,
          reason:
            connection.reason === 'not_connected' ? 'account_not_connected' : connection.reason,
          platform,
        },
      };
    }
    try {
      const estimate = await adapter.estimate(connection.ctx, {
        objective: isAdObjective(input.objective) ? input.objective : 'traffic',
        budgetTotal: money(input.budget_total),
        budgetDaily: input.budget_daily == null ? null : money(input.budget_daily),
        currency: String(input.currency ?? connection.currency ?? 'USD'),
        startDate: String(input.start_date ?? ''),
        endDate: String(input.end_date ?? ''),
        audience: parseStoredAdAudience(
          JSON.stringify({
            locations: (input.audience as Row | undefined)?.locations ?? [],
            ageMin: (input.audience as Row | undefined)?.age_min ?? 18,
            ageMax: (input.audience as Row | undefined)?.age_max ?? 65,
            genders: (input.audience as Row | undefined)?.genders ?? ['all'],
            interests: (input.audience as Row | undefined)?.interests ?? [],
            languages: (input.audience as Row | undefined)?.languages ?? [],
          }),
        ),
        destinationType: input.destination_type === 'whatsapp' ? 'whatsapp' : 'url',
        destinationUrl: (input.destination_url as string | null) ?? null,
        whatsappNumber: (input.whatsapp_number as string | null) ?? null,
      });
      return { data: { ...estimate, platform } };
    } catch (err) {
      throw providerDomainError(err);
    }
  }

  /** Kill-switch: pause every active campaign (provider first when external). */
  async killSwitch(tenantId: string, userId: string, brandId?: string) {
    const where: Row = { tenantId, status: 'active' };
    if (brandId) where.brandId = brandId;
    const rows = await this.deps.prisma.adCampaign.findMany({ where });
    const paused: string[] = [];
    const failed: Array<{ id: string; code: string; message: string }> = [];
    for (const row of rows) {
      try {
        if (row.externalCampaignId) {
          await this.manageExternal(tenantId, userId, row, 'pause');
        } else {
          await this.deps.prisma.adCampaign.update({
            where: { id: row.id },
            data: { status: 'paused' },
          });
        }
        paused.push(String(row.id));
      } catch (err) {
        const domainErr = providerDomainError(err);
        failed.push({
          id: String(row.id),
          code: String((domainErr.details as Array<Row> | undefined)?.[0]?.code ?? domainErr.code),
          message: domainErr.message,
        });
      }
    }
    await this.audit(
      tenantId,
      userId,
      'ads.kill_switch',
      brandId ?? tenantId,
      `paused:${paused.length} failed:${failed.length}`,
    );
    return { data: { paused, failed } };
  }
}
