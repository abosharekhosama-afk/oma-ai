import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getPrisma, tenantWhere } from '@oma/db';
import {
  DemoAdProviderAdapter,
  DomainError,
  LiveAdProviderAdapter,
  adActiveLimitForPlan,
  adCampaignEditable,
  adTransitionTarget,
  aggregateAdMetrics,
  deriveAdMetrics,
  isAdCampaignStatus,
  isAdDateString,
  isAdMode,
  isAdPlatform,
  isAdTransitionAction,
  newId,
  parseAdCampaignInput,
  parseStoredAdAudience,
  parseStoredAdCreative,
  type AdCampaignInput,
  type AdCampaignStatus,
  type AdMetricRow,
  type AdMode,
  type AdPlatform,
} from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { billingService } from '../billing/billing.service';

const audit = new AuditService();
const demoAdapter = new DemoAdProviderAdapter();

type CampaignRow = {
  id: string;
  tenantId: string;
  brandId: string;
  contentItemId: string | null;
  name: string;
  platform: string;
  objective: string;
  status: string;
  mode: string | null;
  budgetTotal: unknown;
  budgetDaily: unknown;
  currency: string;
  startDate: Date;
  endDate: Date;
  audienceJson: string;
  creativeJson: string;
  destinationUrl: string | null;
  blockedReason: string | null;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type MetricRow = {
  id: string;
  tenantId: string;
  adCampaignId: string;
  date: Date;
  impressions: number;
  reach: number;
  clicks: number;
  spend: unknown;
  conversions: number;
  revenue: unknown;
  source: string;
};

function money(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function dateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function toMetricRow(row: MetricRow): AdMetricRow {
  return {
    date: dateOnly(row.date),
    impressions: row.impressions,
    reach: row.reach,
    clicks: row.clicks,
    spend: money(row.spend),
    conversions: row.conversions,
    revenue: money(row.revenue),
    source: row.source,
  };
}

function serializeDaily(row: AdMetricRow) {
  const derived = deriveAdMetrics(row);
  return {
    date: row.date,
    impressions: row.impressions,
    reach: row.reach,
    clicks: row.clicks,
    ctr: derived.ctr,
    cpc: derived.cpc,
    cpm: derived.cpm,
    spend: derived.spend,
    conversions: row.conversions,
    revenue: derived.revenue,
    roas: derived.roas,
    source: row.source,
  };
}

function serializeCampaign(row: CampaignRow, brandName: string | null, metrics: AdMetricRow[]) {
  const audience = parseStoredAdAudience(row.audienceJson);
  const creative = parseStoredAdCreative(row.creativeJson);
  return {
    id: row.id,
    brand_id: row.brandId,
    brand_name: brandName,
    content_item_id: row.contentItemId,
    name: row.name,
    platform: row.platform,
    objective: row.objective,
    status: row.status,
    mode: row.mode,
    budget_total: money(row.budgetTotal),
    budget_daily: row.budgetDaily == null ? null : money(row.budgetDaily),
    currency: row.currency,
    start_date: dateOnly(row.startDate),
    end_date: dateOnly(row.endDate),
    audience: {
      locations: audience.locations,
      age_min: audience.ageMin,
      age_max: audience.ageMax,
      genders: audience.genders,
      interests: audience.interests,
      languages: audience.languages,
    },
    destination_url: row.destinationUrl,
    creative: {
      title: creative.title,
      caption: creative.caption,
      image_url: creative.imageUrl,
    },
    blocked_reason: row.blockedReason,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    metrics_summary: aggregateAdMetrics(metrics),
  };
}

function validationError(errors: unknown) {
  return new DomainError(
    'VALIDATION_FAILED',
    'Invalid ad campaign',
    400,
    'errors.validation_failed',
    errors as unknown[],
  );
}

function notFound(what: string) {
  return new DomainError('NOT_FOUND', `${what} not found`, 404, 'errors.not_found');
}

/**
 * Ads & Promotion. Tenant-scoped from the session, gated on tenant.manage
 * (same capability as automation/workspace settings) plus the
 * ads_promotion plan feature on create/activate. Live activation refuses
 * honestly (409 AD_ACCOUNT_NOT_CONNECTED) until a connected ad account
 * exists; demo mode simulates deterministic metrics and never spends.
 */
@Controller('api/v1/ads')
@UseGuards(AuthGuard)
export class AdsController {
  private ctx(req: Request) {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    if (!req.oma.userId) {
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    }
    return { tenantId: req.oma.tenantId, userId: req.oma.userId };
  }

  private async planInfo(tenantId: string) {
    const { planCode, enabled } = await billingService.featureAccess(tenantId, 'ads_promotion');
    return {
      ads_enabled: enabled,
      plan_code: planCode,
      active_limit: adActiveLimitForPlan(planCode),
    };
  }

  private async assertAdsFeature(tenantId: string) {
    await billingService.assertFeature(tenantId, 'ads_promotion');
  }

  private async loadCampaign(tenantId: string, id: string): Promise<CampaignRow> {
    const row = (await getPrisma().adCampaign.findFirst({
      where: tenantWhere(tenantId, { id }),
    })) as CampaignRow | null;
    if (!row) throw notFound('Ad campaign');
    return row;
  }

  private async brandNames(tenantId: string, brandIds: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(brandIds)];
    if (!unique.length) return new Map();
    const brands = await getPrisma().brandWorkspace.findMany({
      where: tenantWhere(tenantId, { id: { in: unique } }),
      select: { id: true, name: true },
    });
    return new Map(brands.map((b: { id: string; name: string }) => [b.id, b.name]));
  }

  private async metricsFor(campaignIds: string[]): Promise<Map<string, AdMetricRow[]>> {
    const grouped = new Map<string, AdMetricRow[]>();
    if (!campaignIds.length) return grouped;
    const rows = (await getPrisma().adMetricDaily.findMany({
      where: { adCampaignId: { in: campaignIds } },
      orderBy: { date: 'asc' },
    })) as MetricRow[];
    for (const row of rows) {
      const list = grouped.get(row.adCampaignId) ?? [];
      list.push(toMetricRow(row));
      grouped.set(row.adCampaignId, list);
    }
    return grouped;
  }

  /**
   * Validate brand + optional content ownership (tenant-scoped; content must
   * belong to the same brand) and snapshot creative from the content item
   * when the caller did not supply explicit creative fields.
   */
  private async resolveOwnership(
    tenantId: string,
    input: AdCampaignInput,
  ): Promise<{ brandName: string; creative: AdCampaignInput['creative'] }> {
    const prisma = getPrisma();
    const brand = await prisma.brandWorkspace.findFirst({
      where: tenantWhere(tenantId, { id: input.brandId }),
      select: { id: true, name: true },
    });
    if (!brand) throw notFound('Brand');
    let creative = input.creative;
    if (input.contentItemId) {
      const item = await prisma.contentItem.findFirst({
        where: tenantWhere(tenantId, { id: input.contentItemId, brandId: input.brandId }),
        select: {
          id: true,
          titleEn: true,
          titleAr: true,
          captionEn: true,
          captionAr: true,
          previewAssetUrl: true,
        },
      });
      if (!item) throw notFound('Content item');
      creative = {
        title: creative.title ?? item.titleEn ?? item.titleAr ?? null,
        caption: creative.caption ?? item.captionEn ?? item.captionAr ?? null,
        imageUrl: creative.imageUrl ?? item.previewAssetUrl ?? null,
      };
    }
    return { brandName: brand.name, creative };
  }

  private campaignData(
    tenantId: string,
    userId: string,
    input: AdCampaignInput,
    creative: AdCampaignInput['creative'],
  ) {
    return {
      tenantId,
      brandId: input.brandId,
      contentItemId: input.contentItemId,
      name: input.name,
      platform: input.platform,
      objective: input.objective,
      budgetTotal: input.budgetTotal,
      budgetDaily: input.budgetDaily,
      currency: input.currency,
      startDate: new Date(`${input.startDate}T00:00:00.000Z`),
      endDate: new Date(`${input.endDate}T00:00:00.000Z`),
      audienceJson: JSON.stringify(input.audience),
      creativeJson: JSON.stringify(creative),
      destinationUrl: input.destinationUrl,
      createdBy: userId,
    };
  }

  /** Replace demo metric rows with the deterministic set through min(today, end). */
  private async regenerateDemoMetrics(tenantId: string, row: CampaignRow): Promise<AdMetricRow[]> {
    const end = dateOnly(row.endDate);
    const through = todayUtc() < end ? todayUtc() : end;
    const result = await demoAdapter.syncMetrics(
      {
        campaignId: row.id,
        platform: row.platform as AdPlatform,
        objective: row.objective as AdCampaignInput['objective'],
        budgetTotal: money(row.budgetTotal),
        budgetDaily: row.budgetDaily == null ? null : money(row.budgetDaily),
        startDate: dateOnly(row.startDate),
        endDate: dateOnly(row.endDate),
      },
      through,
    );
    const metrics = result.ok ? result.metrics : [];
    const prisma = getPrisma();
    await prisma.adMetricDaily.deleteMany({
      where: { tenantId, adCampaignId: row.id, source: 'demo' },
    });
    if (metrics.length) {
      await prisma.adMetricDaily.createMany({
        data: metrics.map((m) => ({
          id: newId(),
          tenantId,
          adCampaignId: row.id,
          date: new Date(`${m.date}T00:00:00.000Z`),
          impressions: m.impressions,
          reach: m.reach,
          clicks: m.clicks,
          spend: m.spend,
          conversions: m.conversions,
          revenue: m.revenue,
          source: 'demo',
        })),
      });
    }
    return metrics;
  }

  /**
   * Whether a live ad account is connected for this brand/platform. Meta is
   * the only platform with a link model today (MetaAdsLink CONNECTED);
   * FIXTURE/PENDING_ACCOUNT never count as connected. Other platforms have
   * no account model yet, so live honestly reports not connected.
   */
  private async liveAccountConnected(
    tenantId: string,
    brandId: string,
    platform: string,
  ): Promise<boolean> {
    if (platform !== 'meta') return false;
    const link = await getPrisma().metaAdsLink.findFirst({
      where: tenantWhere(tenantId, { brandId }),
      select: { status: true },
    });
    return link?.status === 'CONNECTED';
  }

  private liveRefusal(
    code: 'AD_ACCOUNT_NOT_CONNECTED' | 'AD_PROVIDER_NOT_CONFIGURED',
    message: string,
  ) {
    return new DomainError(
      code,
      message,
      409,
      code === 'AD_ACCOUNT_NOT_CONNECTED'
        ? 'errors.ads.account_not_connected'
        : 'errors.ads.provider_not_configured',
    );
  }

  @Get('campaigns')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async listCampaigns(
    @Req() req: Request,
    @Query('brand_id') brandId?: string,
    @Query('status') status?: string,
    @Query('platform') platform?: string,
    @Query('q') q?: string,
  ) {
    const { tenantId } = this.ctx(req);
    const where: Record<string, unknown> = {};
    if (brandId) where.brandId = brandId;
    if (status && isAdCampaignStatus(status)) where.status = status;
    if (platform && isAdPlatform(platform)) where.platform = platform;
    if (q?.trim()) where.name = { contains: q.trim(), mode: 'insensitive' };
    const rows = (await getPrisma().adCampaign.findMany({
      where: tenantWhere(tenantId, where),
      orderBy: { createdAt: 'desc' },
    })) as CampaignRow[];
    const [names, metricsByCampaign, plan] = await Promise.all([
      this.brandNames(
        tenantId,
        rows.map((r) => r.brandId),
      ),
      this.metricsFor(rows.map((r) => r.id)),
      this.planInfo(tenantId),
    ]);
    const allMetrics = rows.flatMap((r) => metricsByCampaign.get(r.id) ?? []);
    const totals = aggregateAdMetrics(allMetrics);
    return {
      data: rows.map((row) =>
        serializeCampaign(row, names.get(row.brandId) ?? null, metricsByCampaign.get(row.id) ?? []),
      ),
      summary: {
        campaigns: rows.length,
        active: rows.filter((r) => r.status === 'active').length,
        spend: totals.spend,
        impressions: totals.impressions,
        clicks: totals.clicks,
        conversions: totals.conversions,
        ctr: totals.ctr,
        cpc: totals.cpc,
        roas: totals.roas,
      },
      plan,
    };
  }

  @Post('campaigns')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async createCampaign(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    await this.assertAdsFeature(tenantId);
    const parsed = parseAdCampaignInput(body ?? {});
    if (!parsed.ok) throw validationError(parsed.errors);
    const { brandName, creative } = await this.resolveOwnership(tenantId, parsed.value);
    const row = (await getPrisma().adCampaign.create({
      data: {
        id: newId(),
        status: 'draft',
        ...this.campaignData(tenantId, userId, parsed.value, creative),
      },
    })) as CampaignRow;
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'ads.campaign_created',
      targetType: 'AdCampaign',
      targetId: row.id,
      afterRef: `status:draft platform:${row.platform}`,
      correlationId: req.oma?.correlationId,
    });
    return { data: serializeCampaign(row, brandName, []) };
  }

  @Get('summary')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async summary(
    @Req() req: Request,
    @Query('brand_id') brandId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const { tenantId } = this.ctx(req);
    const campaignWhere: Record<string, unknown> = {};
    if (brandId) campaignWhere.brandId = brandId;
    const campaigns = (await getPrisma().adCampaign.findMany({
      where: tenantWhere(tenantId, campaignWhere),
      select: { id: true, platform: true },
    })) as { id: string; platform: string }[];
    const platformByCampaign = new Map(campaigns.map((c) => [c.id, c.platform]));

    const metricWhere: Record<string, unknown> = {
      adCampaignId: { in: campaigns.map((c) => c.id) },
    };
    const dateFilter: Record<string, Date> = {};
    if (from && isAdDateString(from)) dateFilter.gte = new Date(`${from}T00:00:00.000Z`);
    if (to && isAdDateString(to)) dateFilter.lte = new Date(`${to}T00:00:00.000Z`);
    if (Object.keys(dateFilter).length) metricWhere.date = dateFilter;
    const rows = campaigns.length
      ? ((await getPrisma().adMetricDaily.findMany({
          where: tenantWhere(tenantId, metricWhere),
          orderBy: { date: 'asc' },
        })) as MetricRow[])
      : [];

    const byDate = new Map<string, AdMetricRow[]>();
    const byPlatform = new Map<string, AdMetricRow[]>();
    for (const row of rows) {
      const metric = toMetricRow(row);
      const dateList = byDate.get(metric.date) ?? [];
      dateList.push(metric);
      byDate.set(metric.date, dateList);
      const platform = platformByCampaign.get(row.adCampaignId) ?? 'unknown';
      const platformList = byPlatform.get(platform) ?? [];
      platformList.push(metric);
      byPlatform.set(platform, platformList);
    }
    const pick = (list: AdMetricRow[]) => {
      const totals = aggregateAdMetrics(list);
      return {
        spend: totals.spend,
        impressions: totals.impressions,
        clicks: totals.clicks,
        conversions: totals.conversions,
      };
    };
    return {
      summary: aggregateAdMetrics(rows.map(toMetricRow)),
      series: [...byDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, list]) => ({ date, ...pick(list) })),
      by_platform: [...byPlatform.entries()].map(([platform, list]) => ({
        platform,
        ...pick(list),
      })),
    };
  }

  @Get('campaigns/:id')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async getCampaign(@Req() req: Request, @Param('id') id: string) {
    const { tenantId } = this.ctx(req);
    const row = await this.loadCampaign(tenantId, id);
    const [names, metricsByCampaign] = await Promise.all([
      this.brandNames(tenantId, [row.brandId]),
      this.metricsFor([row.id]),
    ]);
    const metrics = metricsByCampaign.get(row.id) ?? [];
    return {
      data: serializeCampaign(row, names.get(row.brandId) ?? null, metrics),
      metrics: metrics.map(serializeDaily),
      summary: aggregateAdMetrics(metrics),
    };
  }

  @Patch('campaigns/:id')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async updateCampaign(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    const current = await this.loadCampaign(tenantId, id);
    if (!adCampaignEditable(current.status as AdCampaignStatus)) {
      throw new DomainError(
        'CONFLICT_STATE',
        `Ad campaign in status ${current.status} cannot be edited`,
        409,
        'errors.ads.not_editable',
      );
    }
    const audience = parseStoredAdAudience(current.audienceJson);
    const creative = parseStoredAdCreative(current.creativeJson);
    // Merge with current values so partial PATCH bodies validate as a whole.
    const parsed = parseAdCampaignInput({
      brand_id: body?.brand_id ?? current.brandId,
      content_item_id:
        body?.content_item_id === undefined ? current.contentItemId : body.content_item_id,
      name: body?.name ?? current.name,
      platform: body?.platform ?? current.platform,
      objective: body?.objective ?? current.objective,
      budget_total: body?.budget_total ?? money(current.budgetTotal),
      budget_daily:
        body?.budget_daily === undefined
          ? current.budgetDaily == null
            ? null
            : money(current.budgetDaily)
          : body.budget_daily,
      currency: body?.currency ?? current.currency,
      start_date: body?.start_date ?? dateOnly(current.startDate),
      end_date: body?.end_date ?? dateOnly(current.endDate),
      audience: body?.audience ?? {
        locations: audience.locations,
        age_min: audience.ageMin,
        age_max: audience.ageMax,
        genders: audience.genders,
        interests: audience.interests,
        languages: audience.languages,
      },
      destination_url:
        body?.destination_url === undefined ? current.destinationUrl : body.destination_url,
      creative: body?.creative ?? {
        title: creative.title,
        caption: creative.caption,
        image_url: creative.imageUrl,
      },
    });
    if (!parsed.ok) throw validationError(parsed.errors);
    const { brandName, creative: resolvedCreative } = await this.resolveOwnership(
      tenantId,
      parsed.value,
    );
    const {
      tenantId: _tenantId,
      createdBy: _createdBy,
      ...data
    } = this.campaignData(tenantId, userId, parsed.value, resolvedCreative);
    const row = (await getPrisma().adCampaign.update({
      where: { id: current.id },
      data,
    })) as CampaignRow;
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'ads.campaign_updated',
      targetType: 'AdCampaign',
      targetId: row.id,
      afterRef: `status:${row.status}`,
      correlationId: req.oma?.correlationId,
    });
    const metrics = (await this.metricsFor([row.id])).get(row.id) ?? [];
    return { data: serializeCampaign(row, brandName, metrics) };
  }

  @Post('campaigns/:id/transition')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async transition(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    const action = body?.action;
    if (!isAdTransitionAction(action)) {
      throw validationError([{ field: 'action', code: 'invalid' }]);
    }
    const modeRaw = body?.mode;
    if (modeRaw !== undefined && modeRaw !== null && !isAdMode(modeRaw)) {
      throw validationError([{ field: 'mode', code: 'invalid' }]);
    }
    const current = await this.loadCampaign(tenantId, id);
    const target = adTransitionTarget(current.status as AdCampaignStatus, action);
    if (!target) {
      throw new DomainError(
        'CONFLICT_STATE',
        `Cannot ${action} an ad campaign in status ${current.status}`,
        409,
        'errors.ads.invalid_transition',
      );
    }
    const prisma = getPrisma();
    const names = await this.brandNames(tenantId, [current.brandId]);
    const brandName = names.get(current.brandId) ?? null;

    if (action === 'duplicate') {
      const copy = (await prisma.adCampaign.create({
        data: {
          id: newId(),
          tenantId,
          brandId: current.brandId,
          contentItemId: current.contentItemId,
          name: `${current.name} (copy)`.slice(0, 160),
          platform: current.platform,
          objective: current.objective,
          status: 'draft',
          mode: null,
          budgetTotal: money(current.budgetTotal),
          budgetDaily: current.budgetDaily == null ? null : money(current.budgetDaily),
          currency: current.currency,
          startDate: current.startDate,
          endDate: current.endDate,
          audienceJson: current.audienceJson,
          creativeJson: current.creativeJson,
          destinationUrl: current.destinationUrl,
          blockedReason: null,
          createdBy: userId,
        },
      })) as CampaignRow;
      await audit.write({
        actorUserId: userId,
        tenantId,
        action: 'ads.campaign_duplicated',
        targetType: 'AdCampaign',
        targetId: copy.id,
        beforeRef: `source:${current.id}`,
        afterRef: 'status:draft',
        correlationId: req.oma?.correlationId,
      });
      return { data: serializeCampaign(copy, brandName, []) };
    }

    if (action === 'activate' || action === 'resume') {
      await this.assertAdsFeature(tenantId);
      const mode: AdMode = isAdMode(modeRaw)
        ? modeRaw
        : ((current.mode as AdMode | null) ?? 'demo');
      // Plan active-campaign limit (this campaign is not active yet).
      const plan = await this.planInfo(tenantId);
      if (plan.active_limit !== null) {
        const activeCount = await prisma.adCampaign.count({
          where: tenantWhere(tenantId, { status: 'active' }),
        });
        if (activeCount >= plan.active_limit) {
          throw new DomainError(
            'PLAN_LIMIT_REACHED',
            `Active ad campaign limit reached for your plan (${plan.active_limit}). Pause or complete a campaign, or upgrade.`,
            402,
            'errors.plan_limit.ads_active_campaigns',
            [{ limit: plan.active_limit, used: activeCount, plan_code: plan.plan_code }],
          );
        }
      }
      if (mode === 'live') {
        const connected = await this.liveAccountConnected(
          tenantId,
          current.brandId,
          current.platform,
        );
        const adapter = new LiveAdProviderAdapter({
          accountConnected: connected,
          // No live provider env is wired in this phase (DEC-016); even a
          // connected account cannot spend until integration lands.
          providerConfigured: false,
        });
        const result = await adapter.activate(
          {
            campaignId: current.id,
            platform: current.platform as AdPlatform,
            objective: current.objective as AdCampaignInput['objective'],
            budgetTotal: money(current.budgetTotal),
            budgetDaily: current.budgetDaily == null ? null : money(current.budgetDaily),
            startDate: dateOnly(current.startDate),
            endDate: dateOnly(current.endDate),
          },
          todayUtc(),
        );
        if (!result.ok) {
          // Campaign stays paused; the reason is visible on the record.
          await prisma.adCampaign.update({
            where: { id: current.id },
            data: { status: 'paused', blockedReason: result.message },
          });
          await audit.write({
            actorUserId: userId,
            tenantId,
            action: 'ads.campaign_activation_blocked',
            targetType: 'AdCampaign',
            targetId: current.id,
            afterRef: `mode:live code:${result.code}`,
            correlationId: req.oma?.correlationId,
          });
          throw this.liveRefusal(result.code, result.message);
        }
      }
      const row = (await prisma.adCampaign.update({
        where: { id: current.id },
        data: { status: 'active', mode, blockedReason: null },
      })) as CampaignRow;
      const metrics =
        mode === 'demo'
          ? await this.regenerateDemoMetrics(tenantId, row)
          : ((await this.metricsFor([row.id])).get(row.id) ?? []);
      await audit.write({
        actorUserId: userId,
        tenantId,
        action: action === 'activate' ? 'ads.campaign_activated' : 'ads.campaign_resumed',
        targetType: 'AdCampaign',
        targetId: row.id,
        afterRef: `status:active mode:${mode}`,
        correlationId: req.oma?.correlationId,
      });
      return { data: serializeCampaign(row, brandName, metrics) };
    }

    const data: Record<string, unknown> = { status: target };
    if (action === 'approve') {
      data.approvedBy = userId;
      data.approvedAt = new Date();
      data.blockedReason = null;
    }
    if (action === 'reject' || action === 'submit') {
      data.approvedBy = null;
      data.approvedAt = null;
    }
    const row = (await prisma.adCampaign.update({
      where: { id: current.id },
      data,
    })) as CampaignRow;
    const auditAction: Record<string, string> = {
      submit: 'ads.campaign_submitted',
      approve: 'ads.campaign_approved',
      reject: 'ads.campaign_rejected',
      pause: 'ads.campaign_paused',
      complete: 'ads.campaign_completed',
    };
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: auditAction[action] ?? `ads.campaign_${action}`,
      targetType: 'AdCampaign',
      targetId: row.id,
      beforeRef: `status:${current.status}`,
      afterRef: `status:${row.status}`,
      correlationId: req.oma?.correlationId,
    });
    const metrics = (await this.metricsFor([row.id])).get(row.id) ?? [];
    return { data: serializeCampaign(row, brandName, metrics) };
  }

  @Post('campaigns/:id/metrics/sync')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async syncMetrics(@Req() req: Request, @Param('id') id: string) {
    const { tenantId, userId } = this.ctx(req);
    const current = await this.loadCampaign(tenantId, id);
    const names = await this.brandNames(tenantId, [current.brandId]);
    const brandName = names.get(current.brandId) ?? null;

    if (current.mode === 'live') {
      const connected = await this.liveAccountConnected(
        tenantId,
        current.brandId,
        current.platform,
      );
      const adapter = new LiveAdProviderAdapter({
        accountConnected: connected,
        providerConfigured: false,
      });
      const result = await adapter.syncMetrics(
        {
          campaignId: current.id,
          platform: current.platform as AdPlatform,
          objective: current.objective as AdCampaignInput['objective'],
          budgetTotal: money(current.budgetTotal),
          budgetDaily: current.budgetDaily == null ? null : money(current.budgetDaily),
          startDate: dateOnly(current.startDate),
          endDate: dateOnly(current.endDate),
        },
        todayUtc(),
      );
      if (!result.ok) throw this.liveRefusal(result.code, result.message);
    }

    // Demo (or not-yet-activated) campaigns regenerate deterministic rows;
    // sync alone never changes status/mode — activation owns that.
    const metrics = await this.regenerateDemoMetrics(tenantId, current);
    const row = current;
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'ads.metrics_synced',
      targetType: 'AdCampaign',
      targetId: row.id,
      afterRef: `mode:demo rows:${metrics.length}`,
      correlationId: req.oma?.correlationId,
    });
    return {
      data: serializeCampaign(row, brandName, metrics),
      metrics: metrics.map(serializeDaily),
      summary: aggregateAdMetrics(metrics),
    };
  }

  @Get('campaigns/:id/export.csv')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async exportCsv(@Req() req: Request, @Param('id') id: string, @Res() res: Response) {
    const { tenantId } = this.ctx(req);
    const row = await this.loadCampaign(tenantId, id);
    const metrics = (await this.metricsFor([row.id])).get(row.id) ?? [];
    const header =
      'date,impressions,reach,clicks,ctr,cpc,cpm,spend,conversions,revenue,roas,source';
    const lines = metrics.map((m) => {
      const d = serializeDaily(m);
      return [
        d.date,
        d.impressions,
        d.reach,
        d.clicks,
        d.ctr,
        d.cpc,
        d.cpm,
        d.spend,
        d.conversions,
        d.revenue,
        d.roas,
        d.source,
      ].join(',');
    });
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="ad-campaign-${row.id}-metrics.csv"`)
      .setHeader('Cache-Control', 'no-store')
      .send([header, ...lines].join('\n') + '\n');
  }
}
