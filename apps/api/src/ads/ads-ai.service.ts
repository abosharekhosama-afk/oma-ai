/**
 * Ads AI Intelligence API service.
 *
 * Deterministic engine first (@oma/domain intelligence + @oma/db recompute);
 * an AI provider may only enrich narrative/copy when available, and every
 * provider failure is reported honestly (ai_error_code) while the
 * deterministic result is still served. Applying a warning action requires
 * an ads.manage human (enforced by the controller guard) and only ever runs
 * a safe plan from planAdsAiAction: pause, reduce daily budget, or create a
 * draft. It can never resume delivery or increase spend.
 */
import {
  DomainError,
  adBenchmarkFor,
  aggregateAdMetrics,
  detectAdAnomalies,
  generateCopyVariants,
  isAdObjective,
  isAdPlatform,
  newId,
  parseStoredAdAudience,
  parseStoredAdCreative,
  planAdsAiAction,
  rankCopyVariants,
  type AdCopyVariantDraft,
  type AdMetricRow,
  type CampaignForAnalysis,
} from '@oma/domain';
import {
  loadBrandVoice,
  loadListeningContext,
  type AdsAiPrisma,
  type AdsAiRecomputeResult,
} from '@oma/db';

type Row = Record<string, unknown>;

export type AdsAiEnrichNarrative = (input: {
  tenantId: string;
  userId: string;
  brandId: string;
  narrativeEn: string;
  narrativeAr: string;
  bulletsEn: string[];
}) => Promise<{ narrative_en: string; narrative_ar: string; model: string; provider: string }>;

export type AdsAiEnrichVariants = (input: {
  tenantId: string;
  userId: string;
  brandId: string;
  campaignId: string;
  brandName: string;
  baseTitle: string | null;
  baseCaption: string | null;
  objective: string;
  platform: string;
  language: 'en' | 'ar';
  count: number;
  toneOfVoice: string;
  messaging: string;
}) => Promise<AdCopyVariantDraft[]>;

export type AdsAiServiceDeps = {
  prisma: AdsAiPrisma;
  recompute: (tenantId: string, brandId?: string) => Promise<AdsAiRecomputeResult>;
  manageExternal: (
    tenantId: string,
    userId: string,
    row: Row,
    action: 'pause' | 'budget',
    body?: Row,
  ) => Promise<Row>;
  aiStatus: () => Record<string, unknown>;
  enrichNarrative?: AdsAiEnrichNarrative;
  enrichVariants?: AdsAiEnrichVariants;
  audit?: (input: {
    tenantId: string;
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string;
    afterRef?: string;
  }) => Promise<void>;
  now?: () => Date;
};

const STALE_MS = 6 * 60 * 60 * 1000;
const MAX_VARIANTS_PER_CAMPAIGN = 24;

function money(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function notFound(what: string): DomainError {
  return new DomainError('NOT_FOUND', `${what} not found`, 404, 'errors.not_found');
}

function validation(field: string, code = 'invalid'): DomainError {
  return new DomainError('VALIDATION_FAILED', `Invalid ${field}`, 400, 'errors.validation_failed', [
    { field, code },
  ]);
}

function providerErrorCode(err: unknown): string {
  if (err instanceof DomainError) {
    const detail = (err.details as Row[] | undefined)?.[0];
    if (detail && typeof detail.code === 'string') return detail.code;
    return err.code;
  }
  return 'PROVIDER_ERROR';
}

export function serializeSuggestion(row: Row, now: Date) {
  const signals = parseJson<Row>(row.signalsJson, {});
  const snoozedUntil = row.snoozedUntil ? new Date(row.snoozedUntil as string).toISOString() : null;
  let status = String(row.status ?? 'active');
  if (status === 'snoozed' && snoozedUntil && new Date(snoozedUntil).getTime() <= now.getTime()) {
    status = 'active';
  }
  return {
    id: row.id,
    brand_id: row.brandId,
    content_item_id: row.contentItemId,
    score: Number(row.score ?? 0),
    status,
    snoozed_until: snoozedUntil,
    dismissed_at: row.dismissedAt ? new Date(row.dismissedAt as string).toISOString() : null,
    data_source: row.dataSource ?? 'organic',
    source: 'organic',
    components: signals.components ?? null,
    organic: signals.organic ?? null,
    content: signals.content ?? null,
    reasons: parseJson(row.reasonsJson, []),
    suggested: parseJson(row.suggestedJson, {}),
    computed_at: row.computedAt ? new Date(row.computedAt as string).toISOString() : null,
  };
}

export function serializeWarning(row: Row) {
  const metrics = parseJson<Row>(row.metricsJson, {});
  return {
    id: row.id,
    brand_id: row.brandId,
    campaign_id: row.adCampaignId,
    code: row.code,
    severity: row.severity,
    status: row.status,
    signals: parseJson(row.signalsJson, []),
    recommended_actions: parseJson(row.actionsJson, []),
    metrics_summary: metrics.summary ?? null,
    campaign: metrics.campaign ?? null,
    analysis_en: metrics.analysis_en ?? null,
    analysis_ar: metrics.analysis_ar ?? null,
    benchmark_basis: metrics.benchmark_basis ?? null,
    first_seen_at: row.firstSeenAt ? new Date(row.firstSeenAt as string).toISOString() : null,
    last_seen_at: row.lastSeenAt ? new Date(row.lastSeenAt as string).toISOString() : null,
    acknowledged_at: row.acknowledgedAt
      ? new Date(row.acknowledgedAt as string).toISOString()
      : null,
    applied_action: row.appliedAction ?? null,
    applied_at: row.appliedAt ? new Date(row.appliedAt as string).toISOString() : null,
    applied_result: parseJson(row.appliedResultJson, null),
  };
}

export function serializeVariant(row: Row) {
  const impressions = Number(row.impressions ?? 0);
  const clicks = Number(row.clicks ?? 0);
  const spend = money(row.spend);
  const conversions = Number(row.conversions ?? 0);
  const revenue = money(row.revenue);
  return {
    id: row.id,
    campaign_id: row.adCampaignId,
    brand_id: row.brandId,
    content_item_id: row.contentItemId ?? null,
    label: row.label,
    angle: row.angle,
    headline: row.headline,
    primary_text: row.primaryText,
    cta: row.cta,
    language: row.language,
    source: row.source,
    status: row.status,
    is_winner: Boolean(row.isWinner),
    performance: {
      impressions,
      clicks,
      spend,
      conversions,
      revenue,
      ctr: impressions > 0 ? Math.round((clicks / impressions) * 1e6) / 1e6 : 0,
      cpc: clicks > 0 ? Math.round((spend / clicks) * 10000) / 10000 : 0,
      roas: spend > 0 ? Math.round((revenue / spend) * 10000) / 10000 : 0,
      conversion_rate: clicks > 0 ? Math.round((conversions / clicks) * 1e6) / 1e6 : 0,
      has_data: impressions > 0 || clicks > 0 || spend > 0,
    },
    created_at: row.createdAt ? new Date(row.createdAt as string).toISOString() : null,
  };
}

export class AdsAiService {
  constructor(private readonly deps: AdsAiServiceDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private aiMeta() {
    const status = this.deps.aiStatus();
    return {
      available: status.availability === 'AVAILABLE',
      availability: status.availability ?? null,
      reason: status.reason ?? null,
      provider: status.ai_provider ?? status.provider ?? null,
      mode: status.mode ?? null,
      missing_config: status.missing_config ?? [],
    };
  }

  private async audit(
    tenantId: string,
    userId: string,
    action: string,
    targetType: string,
    targetId: string,
    afterRef?: string,
  ) {
    await this.deps.audit?.({
      tenantId,
      actorUserId: userId,
      action,
      targetType,
      targetId,
      afterRef,
    });
  }

  private async assertBrand(tenantId: string, brandId: string): Promise<Row> {
    const brand = await this.deps.prisma.brandWorkspace.findFirst({
      where: { id: brandId, tenantId, deletedAt: null },
    });
    if (!brand) throw notFound('Brand');
    return brand;
  }

  /** Lazy first compute / refresh so the UI never shows an empty shell. */
  private async ensureComputed(tenantId: string, brandId?: string): Promise<void> {
    if (!brandId) return;
    const insight = await this.deps.prisma.adAiInsight.findFirst({
      where: { tenantId, brandId },
    });
    const stale =
      !insight?.computedAt ||
      this.now().getTime() - new Date(insight.computedAt as string).getTime() > STALE_MS;
    if (stale) {
      await this.deps.recompute(tenantId, brandId).catch(() => undefined);
    }
  }

  async suggestions(
    tenantId: string,
    opts: { brandId?: string; includeDismissed?: boolean; limit?: number },
  ) {
    if (opts.brandId) {
      await this.assertBrand(tenantId, opts.brandId);
      await this.ensureComputed(tenantId, opts.brandId);
    }
    const where: Row = { tenantId };
    if (opts.brandId) where.brandId = opts.brandId;
    const rows = await this.deps.prisma.adAiSuggestion.findMany({
      where,
      orderBy: { score: 'desc' },
    });
    const now = this.now();
    const serialized = rows
      .map((r) => serializeSuggestion(r, now))
      .filter((s) => (opts.includeDismissed ? s.status !== 'expired' : s.status === 'active'))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(50, Math.max(1, opts.limit ?? 20)));
    return { data: serialized, ai: this.aiMeta() };
  }

  private async loadSuggestion(tenantId: string, id: string): Promise<Row> {
    const row = await this.deps.prisma.adAiSuggestion.findFirst({
      where: { id, tenantId },
    });
    if (!row) throw notFound('Suggestion');
    return row;
  }

  async dismissSuggestion(tenantId: string, userId: string, id: string) {
    const row = await this.loadSuggestion(tenantId, id);
    const now = this.now();
    const updated = await this.deps.prisma.adAiSuggestion.update({
      where: { id: row.id },
      data: { status: 'dismissed', dismissedBy: userId, dismissedAt: now, snoozedUntil: null },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.ai_suggestion_dismissed',
      'AdAiSuggestion',
      String(row.id),
    );
    return { data: serializeSuggestion(updated, now) };
  }

  async snoozeSuggestion(tenantId: string, userId: string, id: string, body: Row) {
    const row = await this.loadSuggestion(tenantId, id);
    const now = this.now();
    let until: Date;
    if (typeof body?.until === 'string' && body.until) {
      until = new Date(body.until);
      if (Number.isNaN(until.getTime()) || until.getTime() <= now.getTime()) {
        throw validation('until');
      }
    } else {
      const daysRaw = Number(body?.days ?? 7);
      const days = Number.isFinite(daysRaw) ? Math.min(30, Math.max(1, Math.round(daysRaw))) : 7;
      until = new Date(now.getTime() + days * 86_400_000);
    }
    const updated = await this.deps.prisma.adAiSuggestion.update({
      where: { id: row.id },
      data: { status: 'snoozed', snoozedUntil: until },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.ai_suggestion_snoozed',
      'AdAiSuggestion',
      String(row.id),
      `until:${until.toISOString()}`,
    );
    return { data: serializeSuggestion(updated, now) };
  }

  async warnings(tenantId: string, opts: { brandId?: string; status?: string; severity?: string }) {
    if (opts.brandId) {
      await this.assertBrand(tenantId, opts.brandId);
      await this.ensureComputed(tenantId, opts.brandId);
    }
    const where: Row = { tenantId };
    if (opts.brandId) where.brandId = opts.brandId;
    if (opts.status) where.status = opts.status;
    if (opts.severity) where.severity = opts.severity;
    const rows = await this.deps.prisma.adAiWarning.findMany({
      where,
      orderBy: { lastSeenAt: 'desc' },
    });
    const rank: Record<string, number> = { severe: 0, warning: 1, info: 2 };
    const data = rows
      .map(serializeWarning)
      .sort((a, b) => (rank[String(a.severity)] ?? 3) - (rank[String(b.severity)] ?? 3));
    return {
      data,
      summary: {
        open: data.filter((w) => w.status === 'open').length,
        severe: data.filter((w) => w.severity === 'severe' && w.status === 'open').length,
      },
      ai: this.aiMeta(),
    };
  }

  private async loadWarning(tenantId: string, id: string): Promise<Row> {
    const row = await this.deps.prisma.adAiWarning.findFirst({
      where: { id, tenantId },
    });
    if (!row) throw notFound('Warning');
    return row;
  }

  async acknowledgeWarning(tenantId: string, userId: string, id: string) {
    const row = await this.loadWarning(tenantId, id);
    if (row.status === 'resolved') {
      throw new DomainError(
        'CONFLICT_STATE',
        'This warning is already resolved.',
        409,
        'errors.ads.ai_warning_resolved',
        [{ code: 'AI_WARNING_RESOLVED' }],
      );
    }
    if (row.status === 'acknowledged' || row.status === 'applied') {
      return { data: serializeWarning(row) };
    }
    const updated = await this.deps.prisma.adAiWarning.update({
      where: { id: row.id },
      data: { status: 'acknowledged', acknowledgedBy: userId, acknowledgedAt: this.now() },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.ai_warning_acknowledged',
      'AdAiWarning',
      String(row.id),
    );
    return { data: serializeWarning(updated) };
  }

  private async loadCampaign(tenantId: string, id: string): Promise<Row> {
    const row = await this.deps.prisma.adCampaign.findFirst({
      where: { id, tenantId },
    });
    if (!row) throw notFound('Ad campaign');
    return row;
  }

  private campaignForAnalysis(row: Row): CampaignForAnalysis {
    return {
      id: String(row.id),
      platform: isAdPlatform(row.platform) ? row.platform : 'meta',
      objective: isAdObjective(row.objective) ? row.objective : 'traffic',
      status: String(row.status ?? 'draft'),
      mode: (row.mode as string | null) ?? null,
      budgetTotal: money(row.budgetTotal),
      budgetDaily: row.budgetDaily == null ? null : money(row.budgetDaily),
      currency: String(row.currency ?? 'USD'),
      startDate: new Date(row.startDate as string).toISOString().slice(0, 10),
      endDate: new Date(row.endDate as string).toISOString().slice(0, 10),
      audience: parseStoredAdAudience(String(row.audienceJson ?? '{}')),
      creative: parseStoredAdCreative(String(row.creativeJson ?? '{}')),
    };
  }

  private async metricsFor(tenantId: string, campaignId: string): Promise<AdMetricRow[]> {
    const rows = await this.deps.prisma.adMetricDaily.findMany({
      where: { tenantId, adCampaignId: campaignId },
      orderBy: { date: 'asc' },
    });
    return rows.map((r) => ({
      date: new Date(r.date as string).toISOString().slice(0, 10),
      impressions: Number(r.impressions ?? 0),
      reach: Number(r.reach ?? 0),
      clicks: Number(r.clicks ?? 0),
      spend: money(r.spend),
      conversions: Number(r.conversions ?? 0),
      revenue: money(r.revenue),
      source: String(r.source ?? 'demo'),
    }));
  }

  /**
   * Apply one approve-to-apply action. Only safe plans execute; anything
   * that would resume delivery or increase spend is refused before touching
   * the campaign or the provider.
   */
  async applyWarning(tenantId: string, userId: string, id: string, body: Row) {
    const warning = await this.loadWarning(tenantId, id);
    if (warning.status === 'resolved' || warning.status === 'applied') {
      throw new DomainError(
        'CONFLICT_STATE',
        warning.status === 'applied'
          ? 'This warning action was already applied.'
          : 'This warning is already resolved.',
        409,
        'errors.ads.ai_warning_resolved',
        [{ code: warning.status === 'applied' ? 'AI_WARNING_APPLIED' : 'AI_WARNING_RESOLVED' }],
      );
    }
    const action = typeof body?.action === 'string' ? body.action : '';
    if (!action) throw validation('action', 'required');
    const campaignRow = await this.loadCampaign(tenantId, String(warning.adCampaignId));
    const campaign = this.campaignForAnalysis(campaignRow);
    const metrics = await this.metricsFor(tenantId, campaign.id);
    const spent = aggregateAdMetrics(metrics).spend;
    const plan = planAdsAiAction({ action, campaign, spentSoFar: spent });
    if (!plan.ok) {
      throw new DomainError(
        plan.code === 'unsafe_action' ? 'VALIDATION_FAILED' : 'CONFLICT_STATE',
        plan.message_en,
        plan.code === 'unsafe_action' ? 400 : 409,
        'errors.ads.ai_action_not_safe',
        [{ code: plan.code.toUpperCase(), message_ar: plan.message_ar }],
      );
    }

    const result: Row = { kind: plan.kind, action };
    if (plan.kind === 'pause') {
      if (campaignRow.externalCampaignId) {
        await this.deps.manageExternal(tenantId, userId, campaignRow, 'pause');
      } else {
        await this.deps.prisma.adCampaign.update({
          where: { id: campaign.id },
          data: { status: 'paused' },
        });
      }
      result.campaign_id = campaign.id;
      result.status = 'paused';
    } else if (plan.kind === 'reduce_daily_budget') {
      if (campaignRow.externalCampaignId) {
        await this.deps.manageExternal(tenantId, userId, campaignRow, 'budget', {
          budget_daily: plan.new_daily_budget,
        });
      } else {
        await this.deps.prisma.adCampaign.update({
          where: { id: campaign.id },
          data: { budgetDaily: plan.new_daily_budget },
        });
      }
      result.campaign_id = campaign.id;
      result.previous_daily_budget = plan.previous_daily_budget;
      result.new_daily_budget = plan.new_daily_budget;
      result.budget_total_unchanged = campaign.budgetTotal;
    } else if (plan.kind === 'create_variant_draft') {
      const variant = await this.createVariantDrafts(tenantId, userId, campaignRow, {
        count: 1,
        angle: plan.angle,
        ai: false,
      });
      result.variant_id = variant.data[0]?.id ?? null;
      result.variant = variant.data[0] ?? null;
    } else if (plan.kind === 'create_audience_draft') {
      const today = this.now().toISOString().slice(0, 10);
      const startDate = campaign.startDate > today ? campaign.startDate : today;
      const endDate =
        campaign.endDate >= startDate
          ? campaign.endDate
          : new Date(new Date(`${startDate}T00:00:00.000Z`).getTime() + 6 * 86_400_000)
              .toISOString()
              .slice(0, 10);
      const draft = await this.deps.prisma.adCampaign.create({
        data: {
          id: newId(),
          tenantId,
          brandId: campaignRow.brandId,
          contentItemId: campaignRow.contentItemId ?? null,
          name: `${String(campaignRow.name ?? 'Campaign')} (AI draft)`.slice(0, 160),
          platform: campaign.platform,
          objective: campaign.objective,
          status: 'draft',
          mode: null,
          budgetTotal: plan.budget_total,
          budgetDaily: plan.budget_daily,
          currency: campaign.currency,
          startDate: new Date(`${startDate}T00:00:00.000Z`),
          endDate: new Date(`${endDate}T00:00:00.000Z`),
          audienceJson: JSON.stringify(plan.audience),
          creativeJson: String(campaignRow.creativeJson ?? '{}'),
          destinationUrl: campaignRow.destinationUrl ?? null,
          destinationType: campaignRow.destinationType ?? 'url',
          whatsappNumber: campaignRow.whatsappNumber ?? null,
          origin: 'oma',
          blockedReason: null,
          createdBy: userId,
        },
      });
      result.draft_campaign_id = draft.id;
      result.budget_total = plan.budget_total;
      result.audience = {
        locations: plan.audience.locations,
        age_min: plan.audience.ageMin,
        age_max: plan.audience.ageMax,
        genders: plan.audience.genders,
        interests: plan.audience.interests,
        languages: plan.audience.languages,
      };
      result.note_en =
        'Draft only: it cannot spend until it goes through the normal approval and activation flow.';
      result.note_ar = 'مسودة فقط: لا يمكنها الإنفاق حتى تمر باعتماد وتفعيل طبيعيين.';
    }

    const updated = await this.deps.prisma.adAiWarning.update({
      where: { id: warning.id },
      data: {
        status: 'applied',
        appliedAction: action,
        appliedBy: userId,
        appliedAt: this.now(),
        appliedResultJson: JSON.stringify(result),
      },
    });
    await this.audit(
      tenantId,
      userId,
      'ads.ai_warning_applied',
      'AdAiWarning',
      String(warning.id),
      `action:${action} campaign:${campaign.id}`,
    );
    return { data: serializeWarning(updated), result };
  }

  async insights(tenantId: string, brandId?: string) {
    if (!brandId) {
      const first = await this.deps.prisma.brandWorkspace.findFirst({
        where: { tenantId, deletedAt: null },
      });
      if (!first) throw notFound('Brand');
      brandId = String(first.id);
    }
    await this.assertBrand(tenantId, brandId);
    await this.ensureComputed(tenantId, brandId);
    const row = await this.deps.prisma.adAiInsight.findFirst({
      where: { tenantId, brandId },
    });
    if (!row) {
      // Recompute produced nothing (brand vanished mid-flight): honest empty.
      throw notFound('Insights');
    }
    const payload = parseJson<Row>(row.payloadJson, {});
    return {
      data: {
        ...payload,
        ai: {
          ...this.aiMeta(),
          enriched: Boolean(row.aiEnriched),
          error_code: row.aiErrorCode ?? null,
        },
      },
    };
  }

  async listeningAlerts(tenantId: string, brandId?: string) {
    const now = this.now();
    if (brandId) {
      await this.assertBrand(tenantId, brandId);
      const context = await loadListeningContext(this.deps.prisma, tenantId, brandId, now);
      return {
        data: context.alerts.map((a) => ({ ...a, brand_id: brandId })),
        brand_sentiment: context.brand_sentiment,
        competitor_sentiment: context.competitor_sentiment,
        trends: context.trends,
        ai: this.aiMeta(),
      };
    }
    const brands = await this.deps.prisma.brandWorkspace.findMany({
      where: { tenantId, deletedAt: null },
      take: 20,
    });
    const all: Row[] = [];
    for (const brand of brands) {
      const context = await loadListeningContext(this.deps.prisma, tenantId, String(brand.id), now);
      all.push(...context.alerts.map((a) => ({ ...a, brand_id: String(brand.id) }) as Row));
    }
    return { data: all, ai: this.aiMeta() };
  }

  async campaignAnalysis(tenantId: string, campaignId: string) {
    const row = await this.loadCampaign(tenantId, campaignId);
    const campaign = this.campaignForAnalysis(row);
    const metrics = await this.metricsFor(tenantId, campaignId);
    const summary = aggregateAdMetrics(metrics);
    const benchmark = adBenchmarkFor(campaign.platform, campaign.objective);
    const sources = [...new Set(metrics.map((m) => m.source))];
    const [warningRows, listening, variantRows] = await Promise.all([
      this.deps.prisma.adAiWarning.findMany({
        where: { tenantId, adCampaignId: campaignId },
      }),
      loadListeningContext(this.deps.prisma, tenantId, String(row.brandId), this.now()),
      this.deps.prisma.adCopyVariant.findMany({
        where: { tenantId, adCampaignId: campaignId },
      }),
    ]);
    const anomalies = detectAdAnomalies({
      metrics,
      budgetTotal: campaign.budgetTotal,
      endDate: campaign.endDate,
      status: campaign.status,
      now: this.now(),
    });
    const winner = rankCopyVariants(
      variantRows.map((v) => ({
        id: String(v.id),
        impressions: Number(v.impressions ?? 0),
        clicks: Number(v.clicks ?? 0),
        spend: money(v.spend),
        conversions: Number(v.conversions ?? 0),
        revenue: money(v.revenue),
      })),
    );
    return {
      data: {
        campaign_id: campaign.id,
        brand_id: row.brandId,
        name: row.name ?? null,
        platform: campaign.platform,
        objective: campaign.objective,
        status: campaign.status,
        mode: campaign.mode,
        origin: row.origin ?? 'oma',
        data_source: sources.length === 0 ? 'none' : sources.length > 1 ? 'mixed' : sources[0],
        metrics_summary: summary,
        benchmark: {
          ctr: benchmark.ctr,
          cpc: benchmark.cpc,
          cpm: benchmark.cpm,
          conversion_rate: benchmark.conversionRate,
          roas: benchmark.roas,
          basis: 'objective_reference',
        },
        vs_benchmark: {
          ctr_ratio:
            benchmark.ctr > 0 ? Math.round((summary.ctr / benchmark.ctr) * 100) / 100 : null,
          cpc_ratio:
            benchmark.cpc > 0 ? Math.round((summary.cpc / benchmark.cpc) * 100) / 100 : null,
          cpm_ratio:
            benchmark.cpm > 0 ? Math.round((summary.cpm / benchmark.cpm) * 100) / 100 : null,
          roas_ratio:
            benchmark.roas > 0 ? Math.round((summary.roas / benchmark.roas) * 100) / 100 : null,
        },
        spend_pace: {
          budget_total: campaign.budgetTotal,
          budget_daily: campaign.budgetDaily,
          spent: summary.spend,
          spend_pct:
            campaign.budgetTotal > 0
              ? Math.round((summary.spend / campaign.budgetTotal) * 1000) / 10
              : null,
          start_date: campaign.startDate,
          end_date: campaign.endDate,
        },
        anomalies,
        warnings: warningRows.filter((w) => w.status !== 'resolved').map(serializeWarning),
        listening: {
          brand_sentiment: listening.brand_sentiment,
          competitor_sentiment: listening.competitor_sentiment,
          negative_wave: listening.brand_sentiment.negative_wave,
          negative_wave_warning_en: listening.brand_sentiment.negative_wave
            ? 'Negative mention wave around the brand: review sentiment before increasing promotion.'
            : null,
          negative_wave_warning_ar: listening.brand_sentiment.negative_wave
            ? 'موجة إشارات سلبية حول العلامة: راجع المشاعر قبل زيادة الترويج.'
            : null,
          alerts: listening.alerts,
        },
        variants: {
          count: variantRows.length,
          winner_id: winner.winner_id,
          winner_confidence: winner.confidence,
        },
      },
      ai: this.aiMeta(),
    };
  }

  private async createVariantDrafts(
    tenantId: string,
    userId: string,
    campaignRow: Row,
    opts: { count: number; language?: 'en' | 'ar'; ai?: boolean; angle?: string },
  ) {
    const campaign = this.campaignForAnalysis(campaignRow);
    const existing = await this.deps.prisma.adCopyVariant.findMany({
      where: { tenantId, adCampaignId: campaign.id },
    });
    if (existing.length + opts.count > MAX_VARIANTS_PER_CAMPAIGN) {
      throw new DomainError(
        'CONFLICT_STATE',
        `Variant limit reached for this campaign (${MAX_VARIANTS_PER_CAMPAIGN}). Archive old drafts first.`,
        409,
        'errors.ads.ai_variant_limit',
        [{ code: 'AI_VARIANT_LIMIT', limit: MAX_VARIANTS_PER_CAMPAIGN }],
      );
    }
    const voice = await loadBrandVoice(this.deps.prisma, tenantId, String(campaignRow.brandId));
    const creative = campaign.creative;
    let baseTitle = creative.title;
    let baseCaption = creative.caption;
    if ((!baseTitle || !baseCaption) && campaignRow.contentItemId) {
      const content = await this.deps.prisma.contentItem.findFirst({
        where: { id: campaignRow.contentItemId, tenantId, brandId: campaignRow.brandId },
      });
      if (content) {
        baseTitle = baseTitle ?? (content.titleEn as string) ?? (content.titleAr as string) ?? null;
        baseCaption =
          baseCaption ?? (content.captionEn as string) ?? (content.captionAr as string) ?? null;
      }
    }
    const language: 'en' | 'ar' =
      opts.language ??
      (/[\u0600-\u06FF]/.test(`${baseTitle ?? ''} ${baseCaption ?? ''}`)
        ? 'ar'
        : (voice?.languages[0] ?? 'en'));
    const destinationType = campaignRow.destinationType === 'whatsapp' ? 'whatsapp' : 'url';
    let drafts = generateCopyVariants({
      brandName: voice?.brandName ?? 'Brand',
      baseTitle,
      baseCaption,
      objective: campaign.objective,
      destinationType,
      language,
      count: opts.count,
      toneOfVoice: voice?.toneOfVoice,
      messaging: voice?.messaging,
    });
    if (opts.angle) {
      drafts = drafts.map((d) => ({ ...d, angle: opts.angle as AdCopyVariantDraft['angle'] }));
    }

    let aiEnriched = false;
    let aiErrorCode: string | null = null;
    const wantAi = opts.ai === true || (opts.ai === undefined && this.aiMeta().available);
    if (wantAi && this.deps.enrichVariants) {
      try {
        const enriched = await this.deps.enrichVariants({
          tenantId,
          userId,
          brandId: String(campaignRow.brandId),
          campaignId: campaign.id,
          brandName: voice?.brandName ?? 'Brand',
          baseTitle,
          baseCaption,
          objective: campaign.objective,
          platform: campaign.platform,
          language,
          count: opts.count,
          toneOfVoice: voice?.toneOfVoice ?? '',
          messaging: voice?.messaging ?? '',
        });
        if (enriched.length) {
          drafts = enriched.slice(0, opts.count);
          aiEnriched = true;
        }
      } catch (err) {
        // Honest fallback: deterministic templates, provider error reported.
        aiErrorCode = providerErrorCode(err);
      }
    } else if (opts.ai === true && !this.deps.enrichVariants) {
      aiErrorCode = 'NOT_CONFIGURED';
    }

    const created: Row[] = [];
    for (const [index, draft] of drafts.entries()) {
      const label =
        String.fromCharCode(65 + ((existing.length + index) % 26)) +
        (existing.length + index >= 26 ? String(Math.floor((existing.length + index) / 26)) : '');
      const row = await this.deps.prisma.adCopyVariant.create({
        data: {
          id: newId(),
          tenantId,
          brandId: campaignRow.brandId,
          adCampaignId: campaign.id,
          contentItemId: campaignRow.contentItemId ?? null,
          label,
          angle: draft.angle,
          headline: draft.headline,
          primaryText: draft.primary_text,
          cta: draft.cta,
          language: draft.language,
          source: draft.source,
          status: 'draft',
          impressions: 0,
          clicks: 0,
          spend: 0,
          conversions: 0,
          revenue: 0,
          isWinner: false,
          createdBy: userId,
        },
      });
      created.push(row);
    }
    return {
      data: created.map(serializeVariant),
      ai_enriched: aiEnriched,
      ai_error_code: aiErrorCode,
    };
  }

  async generateVariants(tenantId: string, userId: string, campaignId: string, body: Row) {
    const campaignRow = await this.loadCampaign(tenantId, campaignId);
    const countRaw = Number(body?.count ?? 3);
    const count = Number.isFinite(countRaw) ? Math.min(6, Math.max(1, Math.round(countRaw))) : 3;
    const language =
      body?.language === 'ar' || body?.language === 'en'
        ? (body.language as 'en' | 'ar')
        : undefined;
    const ai = typeof body?.ai === 'boolean' ? body.ai : undefined;
    const result = await this.createVariantDrafts(tenantId, userId, campaignRow, {
      count,
      language,
      ai,
    });
    await this.audit(
      tenantId,
      userId,
      'ads.ai_variants_generated',
      'AdCampaign',
      campaignId,
      `count:${result.data.length} source:${result.ai_enriched ? 'ai' : 'template'}`,
    );
    return { ...result, ai: this.aiMeta() };
  }

  async listVariants(tenantId: string, campaignId: string) {
    await this.loadCampaign(tenantId, campaignId);
    const rows = await this.deps.prisma.adCopyVariant.findMany({
      where: { tenantId, adCampaignId: campaignId },
      orderBy: { createdAt: 'asc' },
    });
    const ranking = rankCopyVariants(
      rows.map((v) => ({
        id: String(v.id),
        impressions: Number(v.impressions ?? 0),
        clicks: Number(v.clicks ?? 0),
        spend: money(v.spend),
        conversions: Number(v.conversions ?? 0),
        revenue: money(v.revenue),
      })),
    );
    // Persist winner flag (display only; selecting a variant stays human).
    for (const row of rows) {
      const isWinner = ranking.winner_id === String(row.id);
      if (Boolean(row.isWinner) !== isWinner) {
        await this.deps.prisma.adCopyVariant.update({
          where: { id: row.id },
          data: { isWinner },
        });
        row.isWinner = isWinner;
      }
    }
    return {
      data: rows.map(serializeVariant),
      winner: {
        winner_id: ranking.winner_id,
        confidence: ranking.confidence,
        reason_en: ranking.reason_en,
        reason_ar: ranking.reason_ar,
        ranking: ranking.ranking,
      },
      ai: this.aiMeta(),
    };
  }

  async recompute(tenantId: string, userId: string, body: Row) {
    const brandId =
      typeof body?.brand_id === 'string' && body.brand_id
        ? body.brand_id
        : typeof body?.brandId === 'string' && body.brandId
          ? body.brandId
          : undefined;
    if (brandId) await this.assertBrand(tenantId, brandId);
    const result = await this.deps.recompute(tenantId, brandId);
    await this.audit(
      tenantId,
      userId,
      'ads.ai_recomputed',
      'AdAiInsight',
      brandId ?? tenantId,
      `suggestions:${result.suggestions} warnings:${result.warnings} severe:${result.severe_warnings}`,
    );

    const wantAi =
      body?.ai_enrich === true || (body?.ai_enrich === undefined && this.aiMeta().available);
    let aiEnriched = false;
    let aiError: string | null = null;
    if (wantAi) {
      const brandIds = brandId
        ? [brandId]
        : (
            await this.deps.prisma.brandWorkspace.findMany({
              where: { tenantId, deletedAt: null },
              take: 20,
            })
          ).map((b) => String(b.id));
      for (const id of brandIds) {
        const outcome = await this.enrichInsightNarrative(tenantId, userId, id);
        if (outcome.enriched) aiEnriched = true;
        if (outcome.error_code) aiError = outcome.error_code;
      }
    } else if (body?.ai_enrich === true) {
      aiError = 'NOT_CONFIGURED';
    }
    return {
      data: result,
      ai_enriched: aiEnriched,
      ai_error_code: aiError,
      ai: this.aiMeta(),
    };
  }

  private async enrichInsightNarrative(
    tenantId: string,
    userId: string,
    brandId: string,
  ): Promise<{ enriched: boolean; error_code: string | null }> {
    const row = await this.deps.prisma.adAiInsight.findFirst({
      where: { tenantId, brandId },
    });
    if (!row) return { enriched: false, error_code: null };
    const payload = parseJson<Row>(row.payloadJson, {});
    const narrative = (payload.narrative as Row | undefined) ?? {};
    if (!this.deps.enrichNarrative) {
      const code = 'NOT_CONFIGURED';
      await this.persistEnrichment(row, payload, null, code);
      return { enriched: false, error_code: code };
    }
    try {
      const enriched = await this.deps.enrichNarrative({
        tenantId,
        userId,
        brandId,
        narrativeEn: String(narrative.en ?? ''),
        narrativeAr: String(narrative.ar ?? ''),
        bulletsEn: Array.isArray(narrative.bullets_en) ? narrative.bullets_en.map(String) : [],
      });
      await this.persistEnrichment(
        row,
        payload,
        {
          en: enriched.narrative_en,
          ar: enriched.narrative_ar,
          model: enriched.model,
          provider: enriched.provider,
        },
        null,
      );
      return { enriched: true, error_code: null };
    } catch (err) {
      const code = providerErrorCode(err);
      await this.persistEnrichment(row, payload, null, code);
      return { enriched: false, error_code: code };
    }
  }

  private async persistEnrichment(
    row: Row,
    payload: Row,
    aiNarrative: { en: string; ar: string; model: string; provider: string } | null,
    errorCode: string | null,
  ) {
    const narrative = { ...((payload.narrative as Row | undefined) ?? {}) };
    narrative.ai_enriched = Boolean(aiNarrative);
    narrative.ai_error_code = errorCode;
    narrative.narrative_ai = aiNarrative
      ? {
          en: aiNarrative.en,
          ar: aiNarrative.ar,
          model: aiNarrative.model,
          provider: aiNarrative.provider,
        }
      : null;
    payload.narrative = narrative;
    await this.deps.prisma.adAiInsight.update({
      where: { id: row.id },
      data: {
        payloadJson: JSON.stringify(payload),
        aiEnriched: Boolean(aiNarrative),
        aiErrorCode: errorCode,
      },
    });
  }
}
