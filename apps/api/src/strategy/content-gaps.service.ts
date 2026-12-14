import {
  getPrisma,
  loadBrandCategoryTrends,
  loadBrandListeningClusters,
  loadBrandOptimalTimeRows,
  tenantWhere,
} from '@oma/db';
import {
  CONTENT_GAP_LIMITS,
  DomainError,
  ONE_OFF_HOURS,
  computeContentGaps,
  localWeekdayHour,
  newId,
  nextFreeSlotTime,
  preferredTimesFor,
  preferredTimesFromSlots,
  type ContentGapDoc,
  type ContentGapItem,
} from '@oma/domain';
import type { AuditService } from '../audit/audit.service';
import { billingService } from '../billing/billing.service';
import { brandTimezone } from '../brand/brand.service';
import { loadApprovalConfig } from '../content/content-lock';

const DAY_MS = 86_400_000;
/** "Make content" reuses a draft made for the same gap within this many days. */
const REUSE_DAYS = 14;

function addDays(dateKey: string, days: number): string {
  const d = new Date(dateKey + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Phase 4: demand (weekly listening clusters + audience questions + rising trends) vs the
 * brand's published (last 60 days) and planned (next 30 days) content. Never throws for
 * missing data: every source degrades to empty.
 */
export async function loadBrandContentGaps(
  tenantId: string,
  brandId: string,
  opts: { now?: Date; includeCovered?: boolean; maxItems?: number } = {},
): Promise<{
  gaps: ContentGapItem[];
  sources: { clusters: number; trends: number; posts: number };
}> {
  const now = opts.now ?? new Date();
  const [clusters, trends, docs] = await Promise.all([
    loadBrandListeningClusters(tenantId, brandId, now).catch(() => null),
    loadBrandCategoryTrends(tenantId, brandId, now).catch(() => []),
    loadContentGapDocs(tenantId, brandId, now),
  ]);
  const gaps = computeContentGaps({
    clusters: clusters?.clusters ?? [],
    trends,
    docs,
    includeCovered: opts.includeCovered,
    maxItems: opts.maxItems,
  });
  return {
    gaps,
    sources: {
      clusters: clusters?.clusters.length ?? 0,
      trends: trends.length,
      posts: docs.length,
    },
  };
}

/** The brand's published (window) + planned (ahead) posts as text docs for coverage matching. */
export async function loadContentGapDocs(
  tenantId: string,
  brandId: string,
  now: Date,
): Promise<ContentGapDoc[]> {
  const from = new Date(now.getTime() - CONTENT_GAP_LIMITS.windowDays * DAY_MS);
  const ahead = new Date(now.getTime() + CONTENT_GAP_LIMITS.aheadDays * DAY_MS);
  const posts = await getPrisma()
    .contentItem.findMany({
      where: tenantWhere(tenantId, {
        brandId,
        archivedAt: null,
        OR: [
          { publishedAt: { gte: from, lte: now } },
          { publishedAt: null, plannedAt: { gte: from, lte: ahead } },
          { publishedAt: null, plannedAt: null, createdAt: { gte: from } },
        ],
      }),
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        captionEn: true,
        captionAr: true,
        targetKeyword: true,
        publishedAt: true,
      },
    })
    .catch(() => []);
  return posts.map((p) => ({
    id: p.id,
    text: [p.titleEn, p.titleAr, p.captionEn, p.captionAr, p.targetKeyword]
      .filter(Boolean)
      .join(' \n '),
    state: p.publishedAt ? ('published' as const) : ('planned' as const),
  }));
}

export class ContentGapsService {
  constructor(private readonly audit: AuditService) {}

  private async requireBrand(tenantId: string, brandId: string) {
    const brand = await getPrisma().brandWorkspace.findFirst({
      where: tenantWhere(tenantId, { id: brandId, archivedAt: null }),
      select: { id: true },
    });
    if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
  }

  async list(tenantId: string, brandId: string, q: { include_covered?: string } = {}) {
    await this.requireBrand(tenantId, brandId);
    const now = new Date();
    const res = await loadBrandContentGaps(tenantId, brandId, {
      now,
      includeCovered: q.include_covered === 'true' || q.include_covered === '1',
    });
    return {
      data: {
        brand_id: brandId,
        generated_at: now.toISOString(),
        window_days: CONTENT_GAP_LIMITS.windowDays,
        ahead_days: CONTENT_GAP_LIMITS.aheadDays,
        sources: res.sources,
        gaps: res.gaps,
      },
    };
  }

  /**
   * "Make content for this": a DRAFT post for the gap (topic as title + target keyword) at the
   * brand's next best free time this week. Re-clicking within 14 days returns the same draft.
   */
  async makeContent(
    tenantId: string,
    actorUserId: string,
    brandId: string,
    body: { key?: unknown; channel?: unknown },
    opts: { correlationId?: string } = {},
  ) {
    await this.requireBrand(tenantId, brandId);
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!key) {
      throw new DomainError('VALIDATION_FAILED', 'key is required', 400, 'errors.validation', [
        { field: 'key', code: 'REQUIRED' },
      ]);
    }
    const now = new Date();
    const { gaps } = await loadBrandContentGaps(tenantId, brandId, {
      now,
      includeCovered: true,
      maxItems: 200,
    });
    const gap = gaps.find((g) => g.key === key);
    if (!gap) {
      throw new DomainError('NOT_FOUND', 'Content gap not found', 404, 'errors.not_found', [
        { code: 'GAP_NOT_FOUND' },
      ]);
    }
    const prisma = getPrisma();
    const label = 'content-gap:' + key;
    const reuse = await prisma.contentItem.findFirst({
      where: tenantWhere(tenantId, {
        brandId,
        archivedAt: null,
        labels: { has: label },
        createdAt: { gte: new Date(now.getTime() - REUSE_DAYS * DAY_MS) },
      }),
      select: { id: true, plannedAt: true },
    });
    if (reuse) {
      return {
        data: {
          content_id: reuse.id,
          planned_at: reuse.plannedAt?.toISOString() ?? null,
          already_created: true,
          gap_key: key,
        },
      };
    }
    await billingService.assertWriteAccess(tenantId);
    const pages = await prisma.socialPage
      .findMany({
        where: { tenantId, brandId, status: { not: 'DISCONNECTED' } },
        select: { network: true },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => [] as Array<{ network: string }>);
    const requested =
      typeof body.channel === 'string' && /^[a-z_]{1,30}$/i.test(body.channel.trim())
        ? body.channel.trim().toLowerCase()
        : null;
    const channel = requested ?? (pages[0] ? String(pages[0].network).toLowerCase() : 'instagram');
    const timezone = await brandTimezone(tenantId, brandId);
    const preferred = preferredTimesFromSlots(await loadBrandOptimalTimeRows(tenantId, brandId));
    const today = localWeekdayHour(now, timezone).dayKey;
    const takenRows = await prisma.contentItem.findMany({
      where: tenantWhere(tenantId, {
        brandId,
        archivedAt: null,
        plannedAt: { gte: now, lte: new Date(now.getTime() + 9 * DAY_MS) },
      }),
      select: { plannedAt: true },
    });
    const taken = new Set(takenRows.map((r) => r.plannedAt!.toISOString()));
    // First day in the next week with a measured best time for this channel; else tomorrow.
    let dateKey = addDays(today, 1);
    let times: string[] = [];
    for (let d = 1; d <= 7; d += 1) {
      const candidate = addDays(today, d);
      const t = preferredTimesFor(preferred, channel, candidate);
      if (t.length) {
        dateKey = candidate;
        times = t;
        break;
      }
    }
    const plannedAt = nextFreeSlotTime({
      dateKey,
      timezone,
      taken,
      preferred: times.length ? times : ONE_OFF_HOURS,
    });
    const { requiredApprovers } = await loadApprovalConfig(tenantId, brandId);
    const contentId = newId();
    const topic = gap.topic.slice(0, 120);
    await prisma.contentItem.create({
      data: {
        id: contentId,
        tenantId,
        brandId,
        titleEn: gap.kind === 'question' ? 'Answer: ' + topic : topic,
        titleAr: gap.kind === 'question' ? 'إجابة: ' + topic : topic,
        contentType: gap.kind === 'question' ? 'CAROUSEL' : 'POST',
        channel,
        track: 'ORGANIC',
        status: 'DRAFT',
        approvalState: 'NOT_REQUESTED',
        scheduleState: 'UNSCHEDULED',
        plannedAt,
        timezone,
        approverRequired: requiredApprovers,
        approverApproved: 0,
        labels: ['content-gap', label, 'gap-kind:' + gap.kind],
        targetKeyword: topic,
        createdBy: actorUserId,
      },
    });
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'content.gap.created',
      targetType: 'ContentItem',
      targetId: contentId,
      afterRef: JSON.stringify({ key, kind: gap.kind, status: gap.status }),
      correlationId: opts.correlationId,
    });
    return {
      data: {
        content_id: contentId,
        planned_at: plannedAt.toISOString(),
        already_created: false,
        gap_key: key,
      },
    };
  }
}
