import { getPrisma, loadBrandOptimalTimeRows, tenantWhere } from '@oma/db';
import {
  DomainError,
  localWeekdayHour,
  newId,
  nextFreeSlotTime,
  nextWeekStartKey,
  preferredTimesFor,
  preferredTimesFromSlots,
  reviewPlanAdjustments,
  zonedWallInstant,
  type MonthlyReviewFinding,
  type NextWeekPlanItem,
  type PlanAdjustment,
} from '@oma/domain';
import type { AuditService } from '../audit/audit.service';
import { billingService } from '../billing/billing.service';
import { brandTimezone } from '../brand/brand.service';
import { loadApprovalConfig } from '../content/content-lock';
import { readStrategyPlan } from './strategy-plan.service';

function addDays(dateKey: string, days: number): string {
  const d = new Date(dateKey + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What changed, as stored and returned (content ids filled in for added slots). */
type AppliedChange = Exclude<PlanAdjustment, { kind: 'skipped' }> & {
  content_id?: string;
  planned_at?: string;
  applied: boolean;
};
type SkippedChange = Extract<PlanAdjustment, { kind: 'skipped' }>;

type StoredApply = {
  week_start: string;
  changes: AppliedChange[];
  skipped: SkippedChange[];
  applied_at: string;
};

/**
 * Phase 4: one-click apply of a monthly review to NEXT week's plan (brand timezone, Mon–Sun).
 * Idempotent per review + week (StrategyPlanAdjustment unique row, written in the same
 * transaction as the edits). Only open drafts are edited; nothing is scheduled or published.
 */
export class StrategyReviewApplyService {
  constructor(private readonly audit: AuditService) {}

  private async context(
    tenantId: string,
    brandId: string,
    strategyId: string,
    reviewId: string,
    now: Date,
  ) {
    const prisma = getPrisma();
    const review = await prisma.strategyMonthlyReview.findFirst({
      where: tenantWhere(tenantId, { id: reviewId, brandId, strategyId }),
    });
    if (!review) throw new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
    const stored = JSON.parse(review.findingsJson || '{}') as { findings?: MonthlyReviewFinding[] };
    const findings = stored.findings ?? [];
    const timezone = await brandTimezone(tenantId, brandId);
    const weekStartKey = nextWeekStartKey(localWeekdayHour(now, timezone).dayKey);
    const weekStart = zonedWallInstant(weekStartKey, '00:00', timezone);
    const weekEnd = zonedWallInstant(addDays(weekStartKey, 7), '00:00', timezone);
    const plan = await readStrategyPlan(prisma, review.sourceVersionId);
    const versionIds = (
      await prisma.strategyVersion.findMany({
        where: tenantWhere(tenantId, { strategyId, brandId }),
        select: { id: true },
      })
    ).map((v) => v.id);
    const rows = await prisma.contentItem.findMany({
      where: tenantWhere(tenantId, {
        brandId,
        archivedAt: null,
        strategyVersionId: { in: versionIds },
        plannedAt: { gte: weekStart, lt: weekEnd },
      }),
      orderBy: [{ plannedAt: 'asc' }, { id: 'asc' }],
      take: 200,
      select: {
        id: true,
        channel: true,
        contentType: true,
        pillarKey: true,
        plannedAt: true,
        status: true,
        approvalState: true,
        scheduleState: true,
        scheduledAt: true,
        publishedAt: true,
        labels: true,
      },
    });
    const items: NextWeekPlanItem[] = rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      content_type: r.contentType,
      pillar_key: r.pillarKey,
      planned_at: r.plannedAt!.toISOString(),
      editable: isOpenDraft(r),
    }));
    const adjustments = reviewPlanAdjustments({
      findings,
      items,
      context: { pillars: plan.organic.pillars, cadence: plan.organic.cadence ?? [] },
      weekStart,
    });
    const pillarNames = Object.fromEntries(
      plan.organic.pillars.map((p) => [
        p.key,
        { en: p.name_en || p.key, ar: p.name_ar || p.name_en || p.key },
      ]),
    );
    return { review, timezone, weekStartKey, weekStart, rows, adjustments, pillarNames };
  }

  private existing(tenantId: string, reviewId: string, weekStart: string) {
    return getPrisma().strategyPlanAdjustment.findFirst({
      where: tenantWhere(tenantId, { reviewId, weekStart }),
    });
  }

  private present(
    reviewId: string,
    stored: StoredApply,
    extra: { applied: boolean; already_applied?: boolean; pillar_names: Record<string, unknown> },
  ) {
    return {
      data: {
        review_id: reviewId,
        week_start: stored.week_start,
        applied: extra.applied,
        already_applied: extra.already_applied ?? false,
        applied_at: extra.applied ? stored.applied_at : null,
        changes: stored.changes,
        skipped: stored.skipped,
        pillar_names: extra.pillar_names,
      },
    };
  }

  /** What one click would change next week (or what it already changed). Read-only. */
  async preview(
    tenantId: string,
    brandId: string,
    strategyId: string,
    reviewId: string,
    now: Date = new Date(),
  ) {
    const ctx = await this.context(tenantId, brandId, strategyId, reviewId, now);
    const done = await this.existing(tenantId, reviewId, ctx.weekStartKey);
    if (done) {
      return this.present(reviewId, JSON.parse(done.changesJson) as StoredApply, {
        applied: true,
        pillar_names: ctx.pillarNames,
      });
    }
    return this.present(
      reviewId,
      {
        week_start: ctx.weekStartKey,
        changes: ctx.adjustments
          .filter((a): a is Exclude<PlanAdjustment, { kind: 'skipped' }> => a.kind !== 'skipped')
          .map((a) => ({ ...a, applied: false })),
        skipped: ctx.adjustments.filter((a): a is SkippedChange => a.kind === 'skipped'),
        applied_at: '',
      },
      { applied: false, pillar_names: ctx.pillarNames },
    );
  }

  /** One click: apply the review to next week. A second click returns the first result. */
  async apply(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    strategyId: string,
    reviewId: string,
    opts: { correlationId?: string; now?: Date } = {},
  ) {
    const now = opts.now ?? new Date();
    const ctx = await this.context(tenantId, brandId, strategyId, reviewId, now);
    const done = await this.existing(tenantId, reviewId, ctx.weekStartKey);
    if (done) {
      return this.present(reviewId, JSON.parse(done.changesJson) as StoredApply, {
        applied: true,
        already_applied: true,
        pillar_names: ctx.pillarNames,
      });
    }
    const adds = ctx.adjustments.filter((a) => a.kind === 'add_slot');
    if (adds.length) await billingService.assertWriteAccess(tenantId);
    const approvers = adds.length
      ? (await loadApprovalConfig(tenantId, brandId)).requiredApprovers
      : 1;
    const preferred = adds.length
      ? preferredTimesFromSlots(await loadBrandOptimalTimeRows(tenantId, brandId))
      : null;
    const taken = new Set(ctx.rows.map((r) => r.plannedAt!.toISOString()));
    const labelsOf = new Map(ctx.rows.map((r) => [r.id, r.labels]));
    const stored: StoredApply = {
      week_start: ctx.weekStartKey,
      changes: [],
      skipped: ctx.adjustments.filter((a): a is SkippedChange => a.kind === 'skipped'),
      applied_at: now.toISOString(),
    };
    let addIndex = 0;
    try {
      await getPrisma().$transaction(async (tx) => {
        // Claim the review + week first: a concurrent second click fails on the unique key.
        const adjustmentId = newId();
        await tx.strategyPlanAdjustment.create({
          data: {
            id: adjustmentId,
            tenantId,
            brandId,
            strategyId,
            reviewId,
            weekStart: ctx.weekStartKey,
            changesJson: '{}',
            createdBy: actorUserId,
          },
        });
        const openDraft = {
          status: 'DRAFT' as const,
          scheduleState: 'UNSCHEDULED' as const,
          publishedAt: null,
          archivedAt: null,
        };
        for (const a of ctx.adjustments) {
          if (a.kind === 'format_swap') {
            const res = await tx.contentItem.updateMany({
              where: { id: a.content_id, tenantId, brandId, ...openDraft },
              data: { contentType: a.to },
            });
            stored.changes.push({ ...a, applied: res.count > 0 });
          } else if (a.kind === 'pillar_shift') {
            const labels = (labelsOf.get(a.content_id) ?? []).filter(
              (l) => !l.startsWith('pillar:'),
            );
            const res = await tx.contentItem.updateMany({
              where: { id: a.content_id, tenantId, brandId, ...openDraft },
              data: { pillarKey: a.to, labels: [...labels, 'pillar:' + a.to] },
            });
            stored.changes.push({ ...a, applied: res.count > 0 });
          } else if (a.kind === 'add_slot') {
            const dateKey = addDays(ctx.weekStartKey, a.day_offset);
            const optimal = preferredTimesFor(preferred, a.channel, dateKey);
            const plannedAt = nextFreeSlotTime({
              dateKey,
              timezone: ctx.timezone,
              taken,
              ...(optimal.length ? { preferred: optimal } : {}),
            });
            const contentId = newId();
            const pillar = a.pillar_key ? ctx.pillarNames[a.pillar_key] : null;
            const channelName = a.channel.charAt(0).toUpperCase() + a.channel.slice(1);
            await tx.contentItem.create({
              data: {
                id: contentId,
                tenantId,
                brandId,
                titleEn:
                  channelName + ' ' + a.format.toLowerCase() + (pillar ? ' — ' + pillar.en : ''),
                titleAr:
                  channelName + ' ' + a.format.toLowerCase() + (pillar ? ' — ' + pillar.ar : ''),
                contentType: a.format,
                channel: a.channel,
                track: 'ORGANIC',
                status: 'DRAFT',
                approvalState: 'NOT_REQUESTED',
                scheduleState: 'UNSCHEDULED',
                plannedAt,
                timezone: ctx.timezone,
                approverRequired: approvers,
                approverApproved: 0,
                labels: [
                  'strategy-review',
                  'strategy-review:' + reviewId,
                  'strategy-version:' + ctx.review.sourceVersionId,
                  ...(a.pillar_key ? ['pillar:' + a.pillar_key] : []),
                ],
                strategyVersionId: ctx.review.sourceVersionId,
                pillarKey: a.pillar_key,
                planSlotKey:
                  'review:' + ctx.review.month + ':' + a.channel.toLowerCase() + ':' + addIndex,
                createdBy: actorUserId,
              },
            });
            addIndex += 1;
            stored.changes.push({
              ...a,
              content_id: contentId,
              planned_at: plannedAt.toISOString(),
              applied: true,
            });
          }
        }
        await tx.strategyPlanAdjustment.update({
          where: { id: adjustmentId },
          data: { changesJson: JSON.stringify(stored) },
        });
      });
    } catch (err) {
      // Lost a race with another click: return what the winner applied.
      const winner = await this.existing(tenantId, reviewId, ctx.weekStartKey);
      if (winner) {
        return this.present(reviewId, JSON.parse(winner.changesJson) as StoredApply, {
          applied: true,
          already_applied: true,
          pillar_names: ctx.pillarNames,
        });
      }
      throw err;
    }
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'strategy.monthly_review.applied',
      targetType: 'StrategyMonthlyReview',
      targetId: reviewId,
      beforeRef: ctx.weekStartKey,
      afterRef: JSON.stringify({
        changed: stored.changes.filter((c) => c.applied).length,
        skipped: stored.skipped.length,
      }),
      correlationId: opts.correlationId,
    });
    return this.present(reviewId, stored, { applied: true, pillar_names: ctx.pillarNames });
  }
}

function isOpenDraft(r: {
  status: string;
  approvalState: string;
  scheduleState: string;
  scheduledAt: Date | null;
  publishedAt: Date | null;
}): boolean {
  return (
    r.status === 'DRAFT' &&
    (r.approvalState === 'NOT_REQUESTED' || r.approvalState === 'CHANGES_REQUESTED') &&
    r.scheduleState === 'UNSCHEDULED' &&
    !r.scheduledAt &&
    !r.publishedAt
  );
}
