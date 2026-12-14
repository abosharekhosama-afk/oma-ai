import { ForbiddenException, Injectable } from '@nestjs/common';
import { getPrisma, loadBrandOptimalTimeRows, tenantWhere } from '@oma/db';
import {
  DomainError,
  buildPlanWorkRequestDrafts,
  briefReadiness,
  catalogOfferingsFromProfileSections,
  newId,
  buildPlanRequestImpactReport,
  comparableFromStored,
  catalogOfferingsFromDiscoveryRows,
  buildCalendarSlots,
  planExpandedContentCount,
  channelsWithOptimalTimes,
  preferredTimesFromSlots,
  dueBeforePlanned,
  isDateKey,
  spreadPlannedDates,
  STRATEGY_CALENDAR_LIMITS,
  type CalendarSlot,
  briefContentFromPlanDraft,
  planDraftBriefTitle,
  briefEntityEnabled,
  pillarKeyFromSourceKey,
  emptyExecutionCounts,
  countContent,
  type PillarExecutionCounts,
  type CatalogOffering,
  type CatalogOfferingsSource,
  type PlanWorkRequestDraft,
} from '@oma/domain';
import { AuditService } from '../audit/audit.service';
import type { BriefService } from '../brief/brief.service';
import { OpsService } from '../content/ops.service';
import { parseOptionalDate } from '../content/content.service';
import { enrichCatalogOfferingsWithApprovedMedia } from '../catalog/catalog.service';
import {
  createStrategyPlanContentDraft,
  createStrategyPlanSlotContent,
  refreshStrategyPlanContentFromDraft,
} from '../content/plan-content-handoff.service';
import { brandTimezone } from '../brand/brand.service';
import { readStrategyPlan } from './strategy-plan.service';
import { loadStrategyEvidencePack } from './strategy-evidence-pack.service';
import {
  brandProductIdsForSnapshots,
  loadWeeklyPicksForPlan,
  markProductsFeatured,
  productMediaAssetIds,
  remotePreviewUrl,
} from '../catalog/weekly-picks.service';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** The work request keeps the pillar; each slot's content item gets one channel + format. */
function draftForSlot(draft: PlanWorkRequestDraft, slot: CalendarSlot): PlanWorkRequestDraft {
  return {
    ...draft,
    channels: [slot.channel],
    formats: slot.format ? [slot.format] : draft.formats,
  };
}

@Injectable()
export class StrategyPlanRequestsService {
  constructor(
    private readonly audit: AuditService,
    private readonly ops: OpsService,
    private readonly briefs?: BriefService,
  ) {}

  private async loadApprovedVersion(
    tenantId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
  ) {
    const version = await getPrisma().strategyVersion.findFirst({
      where: tenantWhere(tenantId, { id: versionId, brandId, strategyId }),
      include: {
        strategy: true,
        organicTrack: true,
        paidTrack: true,
        audiences: { orderBy: { sortOrder: 'asc' } },
      },
    });
    if (!version) {
      throw new DomainError('NOT_FOUND', 'Strategy version not found', 404, 'errors.not_found');
    }
    if (version.status !== 'APPROVED') {
      throw new DomainError(
        'CONFLICT_STATE',
        'Strategy package must be approved before converting plan to requests',
        409,
        'errors.strategy_not_approved',
      );
    }
    const brand = await getPrisma().brandWorkspace.findFirst({
      where: tenantWhere(tenantId, { id: brandId }),
      select: { currentApprovedProfileVersionId: true },
    });
    const approvedProfileId = brand?.currentApprovedProfileVersionId;
    const approvedProfile = approvedProfileId
      ? await getPrisma().profileVersion.findFirst({
          where: tenantWhere(tenantId, {
            id: approvedProfileId,
            brandId,
            status: 'APPROVED',
          }),
          select: { id: true },
        })
      : null;
    if (!approvedProfile) {
      throw new ForbiddenException({
        code: 'BRAND_PROFILE_NOT_APPROVED',
        message: 'لا يمكن بناء طلبات الخطة قبل اعتماد ملف العلامة التجارية بحالة APPROVED.',
        brand_id: brandId,
        required_status: 'APPROVED',
      });
    }
    if (version.linkedApprovedProfileVersionId) {
      const linked = await getPrisma().profileVersion.findFirst({
        where: tenantWhere(tenantId, {
          id: version.linkedApprovedProfileVersionId,
          brandId,
          status: 'APPROVED',
        }),
        select: { id: true },
      });
      if (!linked) {
        throw new ForbiddenException({
          code: 'LINKED_PROFILE_NOT_APPROVED',
          message: 'الاستراتيجية تشير إلى ملف علامة تجارية غير معتمد.',
          profile_version_id: version.linkedApprovedProfileVersionId,
          required_status: 'APPROVED',
        });
      }
    }
    return version;
  }

  private async loadCatalogOfferings(
    tenantId: string,
    brandId: string,
    version: Awaited<ReturnType<typeof this.loadApprovedVersion>>,
    options?: { auditFallback?: boolean; actorUserId?: string; correlationId?: string },
  ): Promise<{ offerings: CatalogOffering[]; catalog_source: CatalogOfferingsSource }> {
    const tryProfile = async (profileVersionId: string | null | undefined) => {
      if (!profileVersionId) return { offerings: [] as CatalogOffering[], profile: null };
      const profile = await getPrisma().profileVersion.findFirst({
        where: tenantWhere(tenantId, { id: profileVersionId, brandId, status: 'APPROVED' }),
      });
      if (!profile?.sectionsJson) return { offerings: [], profile };
      const sections = parseJson<Record<string, unknown>>(profile.sectionsJson, {});
      const offerings = catalogOfferingsFromProfileSections(sections);
      return { offerings, profile };
    };

    const finish = async (
      offerings: CatalogOffering[],
      source: CatalogOfferingsSource,
      scanId?: string | null,
    ) => {
      const enriched = await enrichCatalogOfferingsWithApprovedMedia(tenantId, offerings);
      if (
        source === 'discovery_fallback' &&
        options?.auditFallback &&
        options.actorUserId &&
        enriched.length > 0
      ) {
        await this.audit.write({
          actorUserId: options.actorUserId,
          tenantId,
          action: 'strategy.plan.catalog_discovery_fallback',
          targetType: 'StrategyVersion',
          targetId: version.id,
          afterRef: scanId ?? undefined,
          correlationId: options.correlationId,
        });
      }
      return { offerings: enriched, catalog_source: enriched.length > 0 ? source : 'none' };
    };

    const linkedResult = await tryProfile(version.linkedApprovedProfileVersionId);
    if (linkedResult.offerings.length > 0) {
      return finish(linkedResult.offerings, 'profile_sections');
    }

    const brand = await getPrisma().brandWorkspace.findFirst({
      where: tenantWhere(tenantId, { id: brandId }),
    });
    const approvedResult = await tryProfile(brand?.currentApprovedProfileVersionId ?? null);
    if (approvedResult.offerings.length > 0) {
      return finish(approvedResult.offerings, 'profile_sections');
    }

    const profileForScan = linkedResult.profile ?? approvedResult.profile ?? null;
    const scan = profileForScan?.scanAttemptId
      ? await getPrisma().scanAttempt.findFirst({
          where: tenantWhere(tenantId, {
            id: profileForScan.scanAttemptId,
            brandId,
            status: { in: ['SUCCEEDED', 'PARTIAL'] },
          }),
        })
      : await getPrisma().scanAttempt.findFirst({
          where: tenantWhere(tenantId, {
            brandId,
            status: { in: ['SUCCEEDED', 'PARTIAL'] },
          }),
          orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
        });

    if (!scan) {
      return { offerings: [], catalog_source: 'none' };
    }

    const rows = await getPrisma().discoveredProductService.findMany({
      where: tenantWhere(tenantId, { scanAttemptId: scan.id, brandId }),
    });
    const fromDiscovery = catalogOfferingsFromDiscoveryRows(rows);
    return finish(fromDiscovery, 'discovery_fallback', scan.id);
  }

  private async buildDrafts(
    version: Awaited<ReturnType<typeof this.loadApprovedVersion>>,
    catalogOfferings: CatalogOffering[],
  ) {
    const organic = version.organicTrack;
    const paid = version.paidTrack;
    const plan =
      version.paidEnabled || version.organicEnabled
        ? await readStrategyPlan(getPrisma(), version.id)
        : null;
    const paidPlan = version.paidEnabled ? (plan?.paid ?? null) : null;
    const organicPlan = version.organicEnabled ? (plan?.organic ?? null) : null;
    const paidBudgetRaw = paid?.budgetAmount != null ? Number(paid.budgetAmount) : null;
    const paidBudgetAmount =
      paidBudgetRaw != null && Number.isFinite(paidBudgetRaw) ? paidBudgetRaw : null;
    const [weeklyPicks, evidence] = await Promise.all([
      loadWeeklyPicksForPlan(version.tenantId, version.brandId).catch((err: unknown) => {
        // Picks are an optional preference: never block plan → requests on them.
        console.warn('[plan] weekly picks unavailable', err);
        return [];
      }),
      // Phase 1: measured evidence orders the plan's formats (optional, never blocks).
      loadStrategyEvidencePack(version.tenantId, version.brandId).catch(() => null),
    ]);
    const drafts = buildPlanWorkRequestDrafts({
      weeklyPicks,
      provenFormats: (evidence?.formats.top ?? [])
        .filter((f) => f.vs_typical_pct > 0)
        .map((f) => f.key),
      strategyName: version.strategy.name,
      foundation: parseJson(version.foundationJson, {}),
      organicEnabled: version.organicEnabled,
      paidEnabled: version.paidEnabled,
      organic: organic
        ? {
            pillars: parseJson(organic.pillarsJson, []),
            channels: parseJson(organic.channelsJson, []),
            formats: parseJson(organic.formatsJson, []),
            growth_goals: organic.growthGoals,
            message_cta: organic.messageCta,
          }
        : null,
      paid: paid
        ? {
            campaign_objectives: parseJson(paid.campaignObjectivesJson, []),
            formats: parseJson(paid.formatsJson, []),
            offer_angle: paid.offerAngle,
          }
        : null,
      audiences: version.audiences.map((a) => ({ name: a.name, description: a.description })),
      catalogOfferings,
      organicPlan,
      paidPlan,
      paidBudgetAmount: Number.isFinite(paidBudgetAmount) ? paidBudgetAmount : null,
    });
    await this.attachProductRefs(version.tenantId, version.brandId, drafts).catch(
      (err: unknown) => {
        console.warn('[plan] product refs unavailable', err);
      },
    );
    return drafts;
  }

  /**
   * Fills stable product ids and product media for catalog lines that only carry a scan
   * snapshot id (lines that are not weekly picks, or picks without media yet).
   */
  private async attachProductRefs(
    tenantId: string,
    brandId: string,
    drafts: PlanWorkRequestDraft[],
  ): Promise<void> {
    const refs = drafts.map((d) => d.product).filter((p): p is NonNullable<typeof p> => !!p);
    const needIds = refs
      .filter((p) => p.discovered_product_id && !p.brand_product_id)
      .map((p) => p.discovered_product_id!);
    const needMedia = refs
      .filter((p) => p.discovered_product_id && !p.media_asset_ids?.length)
      .map((p) => p.discovered_product_id!);
    if (!needIds.length && !needMedia.length) return;
    const [ids, media] = await Promise.all([
      brandProductIdsForSnapshots(tenantId, brandId, needIds),
      productMediaAssetIds(tenantId, [...new Set(needMedia)]),
    ]);
    for (const ref of refs) {
      const snap = ref.discovered_product_id;
      if (!snap) continue;
      if (!ref.brand_product_id) ref.brand_product_id = ids.get(snap) ?? null;
      if (!ref.media_asset_ids?.length) {
        const refs = media.get(snap) ?? [];
        ref.media_asset_ids = refs
          .map((m) => m.mediaAssetId)
          .filter((x): x is string => Boolean(x));
        if (!ref.media_asset_ids.length && !ref.preview_media_url) {
          ref.preview_media_url = remotePreviewUrl(refs);
        }
      }
    }
  }

  async previewPlanToRequests(
    tenantId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    weeks?: number,
  ) {
    const version = await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const { offerings: catalogOfferings, catalog_source } = await this.loadCatalogOfferings(
      tenantId,
      brandId,
      version,
    );
    const drafts = await this.buildDrafts(version, catalogOfferings);
    const existing = await getPrisma().workRequest.findMany({
      where: { tenantId, strategyVersionId: versionId },
      select: { planSourceKey: true },
    });
    const existingKeys = new Set(
      existing.map((row) => row.planSourceKey).filter(Boolean) as string[],
    );
    const catalogAnchored = drafts.filter((draft) => draft.plan_source_key.includes(':catalog:'));
    const calendar = await this.calendarSummary(version, weeks);
    const slotsByPillar = calendar && 'by_pillar' in calendar ? (calendar.by_pillar ?? {}) : {};
    const previewItems = drafts.map((draft) => ({
      ...draft,
      default_selected: draft.default_selected !== false,
      already_created: existingKeys.has(draft.plan_source_key),
      // Exact expansion (OMA-006): a pillar item becomes one draft per slot.
      expanded_content_count: planExpandedContentCount(
        [
          {
            pillar_key: draft.pillar_key,
            already_created: existingKeys.has(draft.plan_source_key),
          },
        ],
        slotsByPillar,
        Boolean(calendar?.available),
      ),
      brief_ready: briefReadiness({
        objective: draft.brief.objective.en,
        audience: draft.brief.audience.en,
        keyMessage: draft.brief.keyMessage.en,
      }).ready,
    }));
    return {
      data: {
        strategy_version_id: versionId,
        strategy_id: strategyId,
        catalog_offerings_count: catalogOfferings.length,
        catalog_source,
        catalog_request_count: catalogAnchored.length,
        catalog_default_selected_count: catalogAnchored.filter((d) => d.default_selected !== false)
          .length,
        calendar,
        expanded_content_total_default_selected: previewItems
          .filter((item) => item.default_selected && !item.already_created)
          .reduce((sum, item) => sum + item.expanded_content_count, 0),
        preview: previewItems,
      },
    };
  }

  private async resolveCommitDefaults(
    tenantId: string,
    brandId: string,
    defaults?: {
      assignee_user_id?: string | null;
      due_at?: string | null;
      campaign_id?: string | null;
    },
  ) {
    if (!defaults) return {};
    let campaignId: string | null | undefined;
    if (defaults.campaign_id) {
      const campaign = await getPrisma().campaign.findFirst({
        where: { id: defaults.campaign_id, tenantId, brandId },
      });
      if (!campaign) {
        throw new DomainError('NOT_FOUND', 'Campaign not found', 404, 'errors.not_found');
      }
      campaignId = campaign.id;
    } else if (defaults.campaign_id === null) {
      campaignId = null;
    }
    const dueAt =
      defaults.due_at !== undefined
        ? parseOptionalDate(defaults.due_at as string | null, 'dueAt')
        : undefined;
    return {
      assigneeUserId:
        defaults.assignee_user_id !== undefined ? defaults.assignee_user_id : undefined,
      dueAt,
      campaignId,
    };
  }

  private createDataFromDraft(
    draft: PlanWorkRequestDraft,
    ctx: {
      tenantId: string;
      brandId: string;
      strategyId: string;
      versionId: string;
      actorUserId: string;
    },
    defaults: Awaited<ReturnType<StrategyPlanRequestsService['resolveCommitDefaults']>>,
  ) {
    const readiness = briefReadiness({
      objective: draft.brief.objective.en,
      audience: draft.brief.audience.en,
      keyMessage: draft.brief.keyMessage.en,
    });
    const assigneeUserId = defaults.assigneeUserId ?? null;
    const status = assigneeUserId ? 'ASSIGNED' : 'OPEN';
    return {
      id: newId(),
      tenantId: ctx.tenantId,
      brandId: ctx.brandId,
      strategyId: ctx.strategyId,
      strategyVersionId: ctx.versionId,
      planSourceKey: draft.plan_source_key,
      titleEn: draft.title.en,
      titleAr: draft.title.ar,
      descriptionEn: draft.description.en,
      descriptionAr: draft.description.ar,
      type: 'CONTENT' as const,
      priority: 'MEDIUM' as const,
      status: status as 'OPEN' | 'ASSIGNED',
      requesterUserId: ctx.actorUserId,
      assigneeUserId,
      dueAt: defaults.dueAt ?? null,
      campaignId: defaults.campaignId ?? null,
      channels: draft.channels,
      formats: draft.formats,
      briefObjectiveEn: draft.brief.objective.en,
      briefObjectiveAr: draft.brief.objective.ar,
      briefAudienceEn: draft.brief.audience.en,
      briefAudienceAr: draft.brief.audience.ar,
      briefKeyMessageEn: draft.brief.keyMessage.en,
      briefKeyMessageAr: draft.brief.keyMessage.ar,
      briefReadyAt: readiness.ready ? new Date() : null,
    };
  }

  async commitPlanToRequests(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    input: {
      plan_source_keys?: string[];
      defaults?: {
        assignee_user_id?: string | null;
        due_at?: string | null;
        campaign_id?: string | null;
      };
      /**
       * DEC-029 4.2: spread organic work over dated calendar slots. Phase 4: slot times use the
       * brand's measured best times unless use_optimal_times is false (user override).
       */
      calendar?: { start_date?: string; weeks?: number; use_optimal_times?: boolean } | null;
      /** Exact expanded content count the user confirmed in preview (OMA-006). */
      expected_content_count?: number;
    },
    correlationId?: string,
  ) {
    const version = await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const { offerings: catalogOfferings, catalog_source } = await this.loadCatalogOfferings(
      tenantId,
      brandId,
      version,
      { auditFallback: true, actorUserId, correlationId },
    );
    const drafts = await this.buildDrafts(version, catalogOfferings);
    const defaults = await this.resolveCommitDefaults(tenantId, brandId, input.defaults);
    const selected =
      input.plan_source_keys && input.plan_source_keys.length > 0
        ? drafts.filter((d) => input.plan_source_keys!.includes(d.plan_source_key))
        : drafts.filter((d) => d.default_selected !== false);

    const schedule = await this.resolveSchedule(tenantId, brandId, version, input.calendar);
    const slotsByPillar = new Map<string, CalendarSlot[]>();
    for (const slot of schedule?.plan.slots ?? []) {
      if (!slot.pillar_key) continue;
      slotsByPillar.set(slot.pillar_key, [...(slotsByPillar.get(slot.pillar_key) ?? []), slot]);
    }
    const oneOff = selected.filter((d) => d.track === 'organic' && !d.pillar_key);
    const oneOffDates = schedule
      ? spreadPlannedDates({
          count: oneOff.length,
          startDate: schedule.plan.start_date,
          weeks: schedule.plan.weeks,
          timezone: schedule.timezone,
          taken: schedule.plan.slots.map((slot) => slot.planned_at),
        })
      : [];
    const oneOffDate = new Map(oneOff.map((d, i) => [d.plan_source_key, oneOffDates[i]!]));

    if (input.expected_content_count != null) {
      const existingRows = await getPrisma().workRequest.findMany({
        where: { tenantId, strategyVersionId: versionId },
        select: { planSourceKey: true },
      });
      const existingKeys = new Set(
        existingRows.map((r) => r.planSourceKey).filter(Boolean) as string[],
      );
      const slotsCount: Record<string, number> = {};
      for (const [key, slots] of slotsByPillar) slotsCount[key] = slots.length;
      const actual = planExpandedContentCount(
        selected.map((d) => ({
          pillar_key: d.pillar_key,
          already_created: existingKeys.has(d.plan_source_key),
        })),
        slotsCount,
        Boolean(schedule),
      );
      if (actual !== input.expected_content_count) {
        throw new DomainError(
          'VALIDATION_FAILED',
          `Plan preview is stale: expected ${input.expected_content_count} content drafts, now ${actual}. Refresh the preview and confirm again.`,
          409,
          'errors.validation_failed',
          [{ code: 'PLAN_PREVIEW_STALE', expected: input.expected_content_count, actual }],
        );
      }
    }

    const created: string[] = [];
    const featuredProducts: string[] = [];
    const createdContent: string[] = [];
    const createdBriefs: string[] = [];
    const skipped: string[] = [];
    let slotsCreated = 0;
    const cta = version.organicTrack?.messageCta ?? null;
    // DEC-029 4.4: rotate each pillar's plan keywords (highest priority first) across its posts.
    const keywordsByPillar = new Map<string, string[]>();
    if (version.organicEnabled) {
      const organic = (await readStrategyPlan(getPrisma(), version.id)).organic;
      for (const k of [...organic.seo_keywords].sort((a, b) => a.priority - b.priority)) {
        if (!k.pillar_key) continue;
        keywordsByPillar.set(k.pillar_key, [
          ...(keywordsByPillar.get(k.pillar_key) ?? []),
          k.keyword,
        ]);
      }
    }
    const keywordFor = (pillarKey: string | null | undefined, index: number) => {
      const list = pillarKey ? keywordsByPillar.get(pillarKey) : undefined;
      return list?.length ? list[index % list.length]! : null;
    };

    for (const draft of selected) {
      const existing = await getPrisma().workRequest.findFirst({
        where: {
          tenantId,
          strategyVersionId: versionId,
          planSourceKey: draft.plan_source_key,
        },
      });
      if (existing) {
        skipped.push(draft.plan_source_key);
        continue;
      }
      const slots = draft.pillar_key ? (slotsByPillar.get(draft.pillar_key) ?? []) : [];
      const firstPlanned = slots[0]?.planned_at ?? oneOffDate.get(draft.plan_source_key) ?? null;
      const dueAt =
        defaults.dueAt ??
        (firstPlanned && schedule
          ? dueBeforePlanned(firstPlanned, schedule.plan.start_date)
          : undefined);
      const anchorDraft = slots[0] ? draftForSlot(draft, slots[0]) : draft;
      const row = await getPrisma().workRequest.create({
        data: this.createDataFromDraft(
          draft,
          { tenantId, brandId, strategyId, versionId, actorUserId },
          { ...defaults, dueAt },
        ),
      });
      created.push(row.id);
      await this.audit.write({
        actorUserId,
        tenantId,
        action: 'request.created_from_strategy',
        targetType: 'WorkRequest',
        targetId: row.id,
        afterRef: `${strategyId}:${versionId}:${draft.plan_source_key}`,
        correlationId,
      });
      const draftContentIds: string[] = [];
      const content = await createStrategyPlanContentDraft(
        this.audit,
        {
          tenantId,
          brandId,
          actorUserId,
          requestId: row.id,
          strategyId,
          strategyVersionId: versionId,
          correlationId,
        },
        anchorDraft,
        {
          campaignId: defaults.campaignId,
          dueAt: firstPlanned ? new Date(firstPlanned) : (defaults.dueAt ?? null),
          targetKeyword: keywordFor(draft.pillar_key, 0),
          planSlotKey: slots[0]?.slot_key ?? null,
        },
      );
      if (content?.created) {
        createdContent.push(content.contentId);
        draftContentIds.push(content.contentId);
      }
      for (const [slotIndex, slot] of slots.slice(1).entries()) {
        const slotContent = await createStrategyPlanSlotContent(
          this.audit,
          {
            tenantId,
            brandId,
            actorUserId,
            requestId: row.id,
            strategyId,
            strategyVersionId: versionId,
            correlationId,
          },
          draftForSlot(draft, slot),
          {
            campaignId: defaults.campaignId ?? null,
            plannedAt: new Date(slot.planned_at),
            slot,
            slotIndex,
            targetKeyword: keywordFor(slot.pillar_key, slotIndex + 1),
          },
        );
        createdContent.push(slotContent.contentId);
        draftContentIds.push(slotContent.contentId);
        slotsCreated += 1;
      }
      if (slots.length && content?.created) slotsCreated += 1;
      const brief = await this.briefs?.createForPlanRequest(
        { tenantId, userId: actorUserId, correlationId },
        brandId,
        {
          requestId: row.id,
          title: planDraftBriefTitle(draft, version.strategy.name),
          content: briefContentFromPlanDraft(draft, { slots, dueAt: row.dueAt, cta }),
          strategyId,
          strategyVersionId: versionId,
        },
      );
      if (brief?.created) createdBriefs.push(brief.id);
      if (brief?.id && draftContentIds.length) {
        await getPrisma().contentItem.updateMany({
          where: { tenantId, brandId, id: { in: draftContentIds }, briefId: null },
          data: { briefId: brief.id },
        });
      }
      if (draftContentIds.length && draft.product?.brand_product_id) {
        featuredProducts.push(draft.product.brand_product_id);
      }
    }
    // Freshness: featured products drop in next weeks' picks; this week's picks become USED.
    await markProductsFeatured(tenantId, brandId, featuredProducts).catch((err: unknown) => {
      console.warn('[plan] mark featured failed', err);
    });

    return {
      data: {
        created_request_ids: created,
        created_content_ids: createdContent,
        created_brief_ids: createdBriefs,
        skipped_plan_source_keys: skipped,
        strategy_version_id: versionId,
        catalog_source,
        calendar: schedule
          ? {
              start_date: schedule.plan.start_date,
              weeks: schedule.plan.weeks,
              timezone: schedule.timezone,
              planned_slots: schedule.plan.slots.length,
              slots_created: slotsCreated,
              truncated: schedule.plan.truncated,
              optimal_times_used: schedule.optimalUsed,
              optimal_slots: schedule.plan.slots.filter((s) => s.time_source === 'optimal').length,
            }
          : null,
      },
    };
  }

  /** Undo a whole plan commit batch: archive its draft content, cancel its open requests. */
  async undoPlanCommit(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    input: { request_ids?: string[]; content_ids?: string[] },
    correlationId?: string,
  ) {
    await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const prisma = getPrisma();
    const contentIds = (input.content_ids ?? []).slice(0, 500);
    const requestIds = (input.request_ids ?? []).slice(0, 500);
    const archived = contentIds.length
      ? await prisma.contentItem.updateMany({
          where: {
            tenantId,
            brandId,
            id: { in: contentIds },
            status: 'DRAFT',
            scheduleState: 'UNSCHEDULED',
            archivedAt: null,
            labels: { has: `strategy-version:${versionId}` },
          },
          data: { archivedAt: new Date() },
        })
      : { count: 0 };
    const cancelled = requestIds.length
      ? await prisma.workRequest.updateMany({
          where: {
            tenantId,
            brandId,
            strategyVersionId: versionId,
            id: { in: requestIds },
            status: { in: ['OPEN', 'ASSIGNED'] },
          },
          data: { status: 'CANCELLED' },
        })
      : { count: 0 };
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'strategy.plan_commit.undone',
      targetType: 'StrategyVersion',
      targetId: versionId,
      afterRef: `archived:${archived.count};cancelled:${cancelled.count}`,
      correlationId,
    });
    return {
      data: { archived_content_count: archived.count, cancelled_request_count: cancelled.count },
    };
  }

  /** DEC-029 4.3: execution status per pillar (requests → briefs → tasks → content). */
  async executionStatus(tenantId: string, brandId: string, strategyId: string, versionId: string) {
    const version = await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const plan = await readStrategyPlan(getPrisma(), version.id);
    const pillarKeys = plan.organic.pillars.map((p) => p.key);
    const requests = await getPrisma().workRequest.findMany({
      where: { tenantId, brandId, strategyVersionId: versionId },
      select: { id: true, planSourceKey: true, contentId: true },
    });
    const requestIds = requests.map((r) => r.id);
    const [briefs, tasks] = await Promise.all([
      getPrisma().brief.findMany({
        where: { tenantId, requestId: { in: requestIds } },
        select: { id: true, requestId: true, status: true },
      }),
      getPrisma().workTask.findMany({
        where: { tenantId, requestId: { in: requestIds } },
        select: { requestId: true, status: true },
      }),
    ]);
    const sourceKeys = requests.map((r) => r.planSourceKey).filter(Boolean) as string[];
    const contents = sourceKeys.length
      ? await getPrisma().contentItem.findMany({
          where: {
            tenantId,
            brandId,
            archivedAt: null,
            OR: [
              { id: { in: requests.map((r) => r.contentId).filter(Boolean) as string[] } },
              { labels: { has: `strategy-version:${versionId}` } },
            ],
          },
          select: {
            labels: true,
            status: true,
            scheduleState: true,
            publishedAt: true,
            plannedAt: true,
          },
        })
      : [];
    const groupOf = (sourceKey: string | null) => {
      if (!sourceKey) return 'other';
      const pillar = pillarKeyFromSourceKey(sourceKey, pillarKeys);
      if (pillar) return `pillar:${pillar}`;
      if (sourceKey.includes(':catalog:')) return 'catalog';
      if (sourceKey.startsWith('paid:')) return 'paid';
      return 'other';
    };
    const groups = new Map<string, PillarExecutionCounts>();
    const get = (key: string) => {
      if (!groups.has(key)) groups.set(key, emptyExecutionCounts());
      return groups.get(key)!;
    };
    const groupByRequest = new Map<string, string>();
    for (const r of requests) {
      const g = groupOf(r.planSourceKey);
      groupByRequest.set(r.id, g);
      get(g).requests += 1;
    }
    for (const b of briefs) {
      const c = get(groupByRequest.get(b.requestId ?? '') ?? 'other');
      c.briefs[b.status] = (c.briefs[b.status] ?? 0) + 1;
    }
    for (const t of tasks) {
      const c = get(groupByRequest.get(t.requestId ?? '') ?? 'other');
      if (t.status === 'DONE') c.tasks.done += 1;
      else if (t.status !== 'CANCELLED') c.tasks.open += 1;
    }
    const keyToGroup = new Map(requests.map((r) => [r.planSourceKey, groupOf(r.planSourceKey)]));
    for (const item of contents) {
      const key = item.labels.find((l) => keyToGroup.has(l));
      if (!key) continue;
      countContent(get(keyToGroup.get(key)!), item);
    }
    const publishedTotal = plan.organic.pillars.reduce(
      (sum, p) => sum + (groups.get(`pillar:${p.key}`)?.content.published ?? 0),
      0,
    );
    const plannedTotal = plan.organic.pillars.reduce(
      (sum, p) => sum + (groups.get(`pillar:${p.key}`)?.content.planned ?? 0),
      0,
    );
    return {
      data: {
        strategy_version_id: versionId,
        pillars: plan.organic.pillars.map((p) => {
          const c = groups.get(`pillar:${p.key}`) ?? emptyExecutionCounts();
          return {
            key: p.key,
            name_en: p.name_en,
            name_ar: p.name_ar,
            share_target_pct: p.share_target_pct ?? null,
            planned_share_pct: plannedTotal
              ? Math.round((c.content.planned / plannedTotal) * 100)
              : null,
            published_share_pct: publishedTotal
              ? Math.round((c.content.published / publishedTotal) * 100)
              : null,
            ...c,
          };
        }),
        catalog: groups.get('catalog') ?? emptyExecutionCounts(),
        paid: groups.get('paid') ?? emptyExecutionCounts(),
        other: groups.get('other') ?? emptyExecutionCounts(),
        totals: {
          requests: requests.length,
          briefs: briefs.length,
          briefs_approved: briefs.filter((b) => ['APPROVED', 'CONVERTED'].includes(b.status))
            .length,
          tasks_open: tasks.filter((t) => !['DONE', 'CANCELLED'].includes(t.status)).length,
          tasks_done: tasks.filter((t) => t.status === 'DONE').length,
          content_planned: plannedTotal,
          content_published: publishedTotal,
        },
      },
    };
  }

  /** Cadence + pillar share → dated slots. Null when the plan has no active cadence. */
  private async resolveSchedule(
    tenantId: string,
    brandId: string,
    version: Awaited<ReturnType<typeof this.loadApprovedVersion>>,
    calendar:
      { start_date?: string; weeks?: number; use_optimal_times?: boolean } | null | undefined,
  ) {
    if (calendar === null || !version.organicEnabled) return null;
    const plan = await readStrategyPlan(getPrisma(), version.id);
    const cadence = (plan.organic.cadence ?? []).filter((c) => c.posts_per_week > 0);
    if (!cadence.length || !plan.organic.pillars.length) return null;
    const startDate =
      calendar?.start_date ?? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (!isDateKey(startDate)) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Invalid calendar start date',
        400,
        'errors.validation',
        [{ path: 'calendar.start_date', code: 'DATE', message: 'Use YYYY-MM-DD' }],
      );
    }
    const weeks = calendar?.weeks ?? STRATEGY_CALENDAR_LIMITS.defaultWeeks;
    if (
      !Number.isInteger(weeks) ||
      weeks < STRATEGY_CALENDAR_LIMITS.minWeeks ||
      weeks > STRATEGY_CALENDAR_LIMITS.maxWeeks
    ) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Invalid calendar weeks',
        400,
        'errors.validation',
        [{ path: 'calendar.weeks', code: 'RANGE', message: 'weeks must be 1–12' }],
      );
    }
    const timezone = await brandTimezone(tenantId, brandId);
    // Phase 4: measured best times by default; `use_optimal_times: false` keeps the default hours.
    const preferredTimes =
      calendar?.use_optimal_times === false
        ? null
        : preferredTimesFromSlots(await loadBrandOptimalTimeRows(tenantId, brandId));
    const optimalUsed = channelsWithOptimalTimes(preferredTimes).length > 0;
    return {
      timezone,
      optimalUsed,
      plan: buildCalendarSlots({
        cadence,
        pillars: plan.organic.pillars,
        startDate,
        weeks,
        timezone,
        preferredTimes: optimalUsed ? preferredTimes : null,
      }),
    };
  }

  /** What a default 4-week calendar would contain (preview only, nothing written). */
  private async calendarSummary(
    version: Awaited<ReturnType<typeof this.loadApprovedVersion>>,
    requestedWeeks?: number,
  ) {
    if (!version.organicEnabled) return null;
    const plan = await readStrategyPlan(getPrisma(), version.id);
    const cadence = (plan.organic.cadence ?? []).filter((c) => c.posts_per_week > 0);
    const posts_per_week = cadence.reduce((sum, c) => sum + c.posts_per_week, 0);
    if (!cadence.length || !plan.organic.pillars.length) {
      return {
        available: false,
        posts_per_week,
        default_weeks: STRATEGY_CALENDAR_LIMITS.defaultWeeks,
      };
    }
    const weeks =
      requestedWeeks != null &&
      Number.isInteger(requestedWeeks) &&
      requestedWeeks >= STRATEGY_CALENDAR_LIMITS.minWeeks &&
      requestedWeeks <= STRATEGY_CALENDAR_LIMITS.maxWeeks
        ? requestedWeeks
        : STRATEGY_CALENDAR_LIMITS.defaultWeeks;
    const sample = buildCalendarSlots({
      cadence,
      pillars: plan.organic.pillars,
      startDate: '2026-01-05',
      weeks,
      timezone: 'UTC',
    });
    const by_pillar: Record<string, number> = {};
    for (const slot of sample.slots) {
      if (slot.pillar_key) by_pillar[slot.pillar_key] = (by_pillar[slot.pillar_key] ?? 0) + 1;
    }
    return {
      available: true,
      posts_per_week,
      default_weeks: STRATEGY_CALENDAR_LIMITS.defaultWeeks,
      max_weeks: STRATEGY_CALENDAR_LIMITS.maxWeeks,
      slots_in_default: sample.slots.length,
      weeks,
      by_pillar,
      // Phase 4: channels whose slots will use the brand's measured best times by default.
      optimal_time_channels: channelsWithOptimalTimes(
        preferredTimesFromSlots(await loadBrandOptimalTimeRows(version.tenantId, version.brandId)),
      ),
      channels: cadence.map((c) => ({ channel: c.channel, posts_per_week: c.posts_per_week })),
    };
  }

  async convertLinkedRequestsToTasks(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    correlationId?: string,
  ) {
    await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const requests = await getPrisma().workRequest.findMany({
      where: { tenantId, brandId, strategyVersionId: versionId },
      orderBy: { createdAt: 'asc' },
    });
    const created: string[] = [];
    const skipped: Array<{ request_id: string; reason: string }> = [];
    const briefRows = briefEntityEnabled()
      ? await getPrisma().brief.findMany({
          where: { tenantId, requestId: { in: requests.map((r) => r.id) } },
          select: { id: true, requestId: true, status: true },
        })
      : [];
    const briefByRequest = new Map(briefRows.map((b) => [b.requestId, b]));
    for (const request of requests) {
      // DEC-029 4.3: plan work goes through its brief (approve → convert creates the tasks).
      const brief = briefByRequest.get(request.id);
      if (brief) {
        skipped.push({
          request_id: request.id,
          reason: brief.status === 'CONVERTED' ? 'brief_converted' : 'brief_route',
          brief_id: brief.id,
          brief_status: brief.status,
        } as { request_id: string; reason: string });
        continue;
      }
      const existing = await getPrisma().workTask.findFirst({
        where: { tenantId, requestId: request.id },
      });
      if (existing) {
        skipped.push({ request_id: request.id, reason: 'task_exists' });
        continue;
      }
      try {
        const result = await this.ops.convertRequestToTask(
          tenantId,
          actorUserId,
          request.id,
          correlationId,
        );
        created.push(result.data.id);
      } catch (err) {
        const message = err instanceof DomainError ? err.code : 'convert_failed';
        skipped.push({ request_id: request.id, reason: message });
      }
    }
    return {
      data: {
        created_task_ids: created,
        skipped,
        strategy_version_id: versionId,
      },
    };
  }

  async planRequestImpact(
    tenantId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
  ) {
    const version = await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const { offerings: catalogOfferings } = await this.loadCatalogOfferings(
      tenantId,
      brandId,
      version,
    );
    const drafts = await this.buildDrafts(version, catalogOfferings);
    const prior = await getPrisma().workRequest.findMany({
      where: {
        tenantId,
        brandId,
        strategyId,
        planSourceKey: { not: null },
        strategyVersionId: { not: versionId },
      },
      include: { tasks: { select: { id: true, status: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const report = buildPlanRequestImpactReport({
      drafts,
      prior_requests: prior.map((row) => ({
        id: row.id,
        strategy_version_id: row.strategyVersionId ?? versionId,
        plan_source_key: row.planSourceKey ?? '',
        comparable: comparableFromStored({
          planSourceKey: row.planSourceKey ?? '',
          titleEn: row.titleEn,
          titleAr: row.titleAr,
          descriptionEn: row.descriptionEn,
          descriptionAr: row.descriptionAr,
          channels: row.channels,
          formats: row.formats,
          briefObjectiveEn: row.briefObjectiveEn,
          briefAudienceEn: row.briefAudienceEn,
          briefKeyMessageEn: row.briefKeyMessageEn,
        }),
        has_open_task: row.tasks.some((t) => !['DONE', 'CANCELLED'].includes(String(t.status))),
      })),
    });
    const actionable = report.filter((r) => r.status === 'drifted' || r.status === 'orphaned');
    return {
      data: {
        strategy_version_id: versionId,
        impact: report,
        needs_decision: actionable.length > 0,
        drifted_count: report.filter((r) => r.status === 'drifted').length,
        orphaned_count: report.filter((r) => r.status === 'orphaned').length,
      },
    };
  }

  async syncPlanRequestsFromVersion(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    versionId: string,
    input: { request_ids: string[] },
    correlationId?: string,
  ) {
    if (!input.request_ids?.length) {
      throw new DomainError('VALIDATION_FAILED', 'request_ids required', 400, 'errors.validation');
    }
    const version = await this.loadApprovedVersion(tenantId, brandId, strategyId, versionId);
    const { offerings: catalogOfferings } = await this.loadCatalogOfferings(
      tenantId,
      brandId,
      version,
    );
    const drafts = await this.buildDrafts(version, catalogOfferings);
    const draftByKey = new Map(drafts.map((d) => [d.plan_source_key, d]));
    const impact = await this.planRequestImpact(tenantId, brandId, strategyId, versionId);
    const driftedIds = new Set(
      impact.data.impact.filter((r) => r.status === 'drifted').map((r) => r.request_id),
    );
    const updated: string[] = [];
    const skipped: Array<{ request_id: string; reason: string }> = [];
    for (const requestId of input.request_ids) {
      if (!driftedIds.has(requestId)) {
        skipped.push({ request_id: requestId, reason: 'not_drifted' });
        continue;
      }
      const request = await getPrisma().workRequest.findFirst({
        where: tenantWhere(tenantId, { id: requestId, brandId, strategyId }),
      });
      if (!request?.planSourceKey) {
        skipped.push({ request_id: requestId, reason: 'not_found' });
        continue;
      }
      const draft = draftByKey.get(request.planSourceKey);
      if (!draft) {
        skipped.push({ request_id: requestId, reason: 'orphaned' });
        continue;
      }
      const readiness = briefReadiness({
        objective: draft.brief.objective.en,
        audience: draft.brief.audience.en,
        keyMessage: draft.brief.keyMessage.en,
      });
      await getPrisma().workRequest.update({
        where: { id: requestId },
        data: {
          titleEn: draft.title.en,
          titleAr: draft.title.ar,
          descriptionEn: draft.description.en,
          descriptionAr: draft.description.ar,
          channels: draft.channels,
          formats: draft.formats,
          briefObjectiveEn: draft.brief.objective.en,
          briefObjectiveAr: draft.brief.objective.ar,
          briefAudienceEn: draft.brief.audience.en,
          briefAudienceAr: draft.brief.audience.ar,
          briefKeyMessageEn: draft.brief.keyMessage.en,
          briefKeyMessageAr: draft.brief.keyMessage.ar,
          briefReadyAt: readiness.ready ? new Date() : null,
          strategyVersionId: versionId,
        },
      });
      updated.push(requestId);
      await this.audit.write({
        actorUserId,
        tenantId,
        action: 'request.synced_from_strategy',
        targetType: 'WorkRequest',
        targetId: requestId,
        afterRef: `${strategyId}:${versionId}:${request.planSourceKey}`,
        correlationId,
      });
      if (request.contentId) {
        await refreshStrategyPlanContentFromDraft(
          this.audit,
          {
            tenantId,
            brandId,
            actorUserId,
            requestId,
            strategyId,
            strategyVersionId: versionId,
            correlationId,
          },
          draft,
          request.contentId,
        );
      } else {
        await createStrategyPlanContentDraft(
          this.audit,
          {
            tenantId,
            brandId,
            actorUserId,
            requestId,
            strategyId,
            strategyVersionId: versionId,
            correlationId,
          },
          draft,
          { campaignId: request.campaignId, dueAt: request.dueAt },
        );
      }
    }
    return {
      data: {
        updated_request_ids: updated,
        skipped,
        strategy_version_id: versionId,
      },
    };
  }
}
