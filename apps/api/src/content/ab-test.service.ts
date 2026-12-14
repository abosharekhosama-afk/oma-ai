import {
  getPrisma,
  linkVariantGroup,
  listVariantGroups,
  loadBrandHookStats,
  loadVariantGroupForContent,
  tagContentItem,
  tenantWhere,
} from '@oma/db';
import {
  DomainError,
  abHookGuidance,
  applyAiOutput,
  classifyHook,
  pickDistinctHookVariants,
  planAbHooks,
  planVariantB,
  type HookType,
} from '@oma/domain';
import { generateBrandContent } from '../ai/content-generation.service';
import { contentService } from '../container';

type Lang = 'ar' | 'en';

const captionPatch = (lang: Lang, text: string) =>
  lang === 'ar' ? { captionAr: text } : { captionEn: text };

/** API view of a variant group (post card analytics tab + "A/B tests" list). */
export function variantGroupView(
  g: NonNullable<Awaited<ReturnType<typeof loadVariantGroupForContent>>>,
) {
  return {
    id: g.id,
    status: g.status,
    mode: g.mode,
    created_at: g.createdAt.toISOString(),
    decided_at: g.decidedAt?.toISOString() ?? null,
    winner_content_id: g.winnerContentId,
    winner_label: g.winnerLabel,
    winner_hook: g.winnerHook,
    margin: g.margin,
    variants: g.members.map((m) => ({
      label: m.label,
      content_id: m.contentId,
      title: m.title,
      channel: m.channel,
      hook_type: m.hookType,
      cta_type: m.ctaType,
      status: m.status,
      scheduled_at: m.scheduledAt?.toISOString() ?? null,
      planned_at: m.plannedAt?.toISOString() ?? null,
      published_at: m.publishedAt?.toISOString() ?? null,
      score: m.score,
    })),
  };
}

/**
 * Creates an A/B caption test from one draft post: ONE AI call writes two variants with
 * different hooks, A goes on the post, B on a duplicate planned one week later on the same
 * platform (or at the same time on another platform), and both are linked as a variant group.
 * Never publishes or schedules anything.
 */
export async function createAbTest(input: {
  tenantId: string;
  actorUserId: string;
  contentId: string;
  otherChannel?: string | null;
  language?: string;
  correlationId?: string;
}) {
  const item = await getPrisma().contentItem.findFirst({
    where: tenantWhere(input.tenantId, { id: input.contentId }),
  });
  if (!item) throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
  if (item.archivedAt || item.status !== 'DRAFT' || item.scheduleState === 'SCHEDULED') {
    throw new DomainError(
      'CONFLICT_STATE',
      'An A/B test can only start from an unscheduled draft post.',
      409,
      'errors.ab_requires_draft',
    );
  }
  if (item.variantGroupId) {
    throw new DomainError(
      'CONFLICT_STATE',
      'This post is already part of an A/B test.',
      409,
      'errors.ab_already_linked',
    );
  }
  const other = typeof input.otherChannel === 'string' ? input.otherChannel.trim() : '';
  const stats = await loadBrandHookStats({
    tenantId: input.tenantId,
    brandId: item.brandId,
  }).catch(() => null);
  const [planA, planB] = planAbHooks(stats, item.channel);

  const generated = await generateBrandContent({
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    brandId: item.brandId,
    kind: 'caption',
    channel: item.channel,
    language: input.language,
    caption: (item.captionAr || item.captionEn || '').trim() || undefined,
    title: item.titleEn || item.titleAr,
    variantCount: 2,
    contentId: item.id,
    contentType: item.contentType,
    fresh: true,
    hookGuidance: abHookGuidance(planA, planB),
    correlationId: input.correlationId,
  });
  const lang: Lang = generated.language === 'ar' ? 'ar' : 'en';
  const classified = generated.variants.map((v) => ({
    text: v.text,
    hookType: classifyHook(v.text).type as HookType,
  }));
  const pair = pickDistinctHookVariants(classified);
  if (!pair) {
    throw new DomainError(
      'AI_REFUSED',
      'The AI returned fewer than two usable variants. Try again or write the second variant yourself.',
      422,
      'errors.ab_incomplete',
      [{ code: 'AB_INCOMPLETE', manual_journey: true }],
    );
  }
  const [va, vb] = pair;
  const baseAt = item.scheduledAt ?? item.plannedAt ?? null;
  const planned = planVariantB({ baseChannel: item.channel, baseAt, otherChannel: other });

  const dup = await contentService.duplicate(
    input.tenantId,
    input.actorUserId,
    item.id,
    input.correlationId,
  );
  const bId = (dup as { data: { id: string } }).data.id;
  const runIds = generated.run_id ? [generated.run_id] : [];
  await getPrisma().$transaction([
    getPrisma().contentItem.update({
      where: { id: item.id },
      data: {
        ...captionPatch(lang, va.text),
        ...(runIds.length ? applyAiOutput({ aiRunIds: item.aiRunIds ?? [] }, runIds) : {}),
      },
    }),
    getPrisma().contentItem.update({
      where: { id: bId },
      data: {
        ...captionPatch(lang, vb.text),
        channel: planned.channel,
        plannedAt: planned.plannedAt,
        ...(runIds.length ? applyAiOutput({ aiRunIds: [] }, runIds) : {}),
      },
    }),
  ]);
  await Promise.all([
    tagContentItem(input.tenantId, item.id, { captionChanged: true }),
    tagContentItem(input.tenantId, bId, { captionChanged: true }),
  ]);
  const groupId = await linkVariantGroup({
    tenantId: input.tenantId,
    brandId: item.brandId,
    mode: planned.mode,
    createdBy: input.actorUserId,
    aiRunId: generated.run_id ?? null,
    a: { contentId: item.id, hookType: va.hookType },
    b: { contentId: bId, hookType: vb.hookType },
  });
  return {
    data: {
      group_id: groupId,
      mode: planned.mode,
      status: 'RUNNING',
      plan: { hook_a: planA, hook_b: planB },
      a: { content_id: item.id, label: 'A', hook_type: va.hookType, channel: item.channel },
      b: {
        content_id: bId,
        label: 'B',
        hook_type: vb.hookType,
        channel: planned.channel,
        planned_at: planned.plannedAt?.toISOString() ?? null,
      },
      language: lang,
      brand_budget: generated.brand_budget ?? null,
      run_id: generated.run_id ?? null,
    },
  };
}

export async function abTestForContent(tenantId: string, contentId: string) {
  const g = await loadVariantGroupForContent(tenantId, contentId);
  return { data: g ? variantGroupView(g) : null };
}

export async function abTestsForBrand(tenantId: string, brandId: string, limit?: number) {
  const groups = await listVariantGroups({ tenantId, brandId, limit });
  return { data: groups.map(variantGroupView) };
}
