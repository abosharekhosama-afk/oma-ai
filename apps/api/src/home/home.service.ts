import { getPrisma, tenantWhere } from '@oma/db';
import { resolveScheduleTimezone } from '../common/schedule-timezone';
import { addDays, dayKey, zonedMidnight } from '../common/zoned-time';

const DAY = 86_400_000;
const OPEN_TASK = [
  'BACKLOG',
  'TODO',
  'READY',
  'IN_PROGRESS',
  'BLOCKED',
  'IN_REVIEW',
  'OVERDUE',
] as const;
const OPEN_REQUEST = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] as const;
const REVIEW_DELIVERABLE = ['AWAITING_REVIEW', 'IN_REVIEW'] as const;

type Copy = { en: string; ar: string };
const copy = (en: string, ar?: string | null): Copy => ({ en, ar: ar || en });

export type ChecklistStep = { id: string; done: boolean; href: string; count: number };

/** Getting-started checklist computed from real workspace data (pure; unit-tested). */
export function computeChecklist(c: {
  brands: number;
  brandsWithWebsiteOrProfile: number;
  strategies: number;
  campaigns: number;
  content: number;
  requestsOrTasks: number;
  reviewed: number;
}): ChecklistStep[] {
  return [
    { id: 'company', done: true, href: '/app/company/members', count: 1 },
    { id: 'brand', done: c.brands > 0, href: '/app/brands/new', count: c.brands },
    {
      id: 'profile',
      done: c.brandsWithWebsiteOrProfile > 0,
      href: '/app/brands',
      count: c.brandsWithWebsiteOrProfile,
    },
    { id: 'strategy', done: c.strategies > 0, href: '/app/brands', count: c.strategies },
    { id: 'campaign', done: c.campaigns > 0, href: '/app/campaigns', count: c.campaigns },
    { id: 'content', done: c.content > 0, href: '/app/content', count: c.content },
    { id: 'produce', done: c.requestsOrTasks > 0, href: '/app/requests', count: c.requestsOrTasks },
    { id: 'review', done: c.reviewed > 0, href: '/app/reviews', count: c.reviewed },
  ];
}

const PENDING_APPROVAL = ['PENDING', 'PARTIALLY_APPROVED'] as const;

export type ApprovalEventLite = {
  contentId: string;
  actorUserId: string;
  action: string;
  at: Date;
};

/**
 * Items the user can still act on: pending/partially approved and not already approved by this
 * user since the latest approval request (mirrors ContentService.approve's duplicate guard).
 * Pure; unit-tested.
 */
export function selectAwaitingForUser<T extends { id: string }>(
  items: T[],
  events: ApprovalEventLite[],
  userId: string,
): Array<T & { requested_by: string | null; requested_at: Date | null }> {
  const out: Array<T & { requested_by: string | null; requested_at: Date | null }> = [];
  for (const item of items) {
    const own = events
      .filter((e) => e.contentId === item.id)
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    const lastRequest = own.find((e) => e.action === 'REQUEST') ?? null;
    const approvedByMe = own.some(
      (e) =>
        e.action === 'APPROVE' &&
        e.actorUserId === userId &&
        (!lastRequest || e.at >= lastRequest.at),
    );
    if (approvedByMe) continue;
    out.push({
      ...item,
      requested_by: lastRequest?.actorUserId ?? null,
      requested_at: lastRequest?.at ?? null,
    });
  }
  return out;
}

/** Per-brand counts for Home brand cards (pure; unit-tested). */
export type BrandSocialPage = {
  brandId: string;
  network: string;
  name: string;
  avatarUrl: string | null;
  status: string;
};

export function summarizeBrands(
  brands: Array<{ id: string; name: string; logoUrl?: string | null }>,
  items: Array<{
    brandId: string;
    channel: string;
    approvalState: string;
    scheduleState: string;
    scheduledAt: Date | null;
  }>,
  weekStart: Date,
  weekEnd: Date,
  pages: BrandSocialPage[] = [],
) {
  return brands.map((b) => {
    const own = items.filter((i) => i.brandId === b.id);
    const social = pages.filter((p) => p.brandId === b.id);
    return {
      id: b.id,
      name: b.name,
      logo_url: b.logoUrl ?? null,
      // Real connected accounts; `channels` (inferred from content) is kept for older clients.
      social_pages: social.map((p) => ({
        network: p.network.toLowerCase(),
        name: p.name,
        avatar_url: p.avatarUrl,
        status: p.status,
      })),
      channels: [...new Set(own.map((i) => i.channel.toLowerCase()))].sort(),
      awaiting_approval: own.filter((i) =>
        (PENDING_APPROVAL as readonly string[]).includes(i.approvalState),
      ).length,
      scheduled_this_week: own.filter(
        (i) =>
          i.scheduleState === 'SCHEDULED' &&
          i.scheduledAt &&
          i.scheduledAt >= weekStart &&
          i.scheduledAt < weekEnd,
      ).length,
    };
  });
}

/**
 * Sidebar/Home brand cards: live brands, their connected pages and per-brand counts. Counts are
 * grouped in the database instead of loading every content item of the tenant. Also served on
 * its own (`GET /api/v1/home/brands`) so the app shell does not build the whole Home payload
 * on every page load just to list brands.
 */
export async function loadBrandSummaries(tenantId: string, now = new Date()) {
  const prisma = getPrisma();
  const weekEnd = new Date(now.getTime() + 7 * DAY);
  const live = { archivedAt: null };

  // One parallel round: aggregates are tenant-scoped and matched to brands in
  // summarizeBrandAggregates, so they need not wait for the brand list.
  const [liveBrands, socialPages, channelRows, pendingRows, weekRows] = await Promise.all([
    prisma.brandWorkspace.findMany({
      where: tenantWhere(tenantId, { ...live, deletedAt: null }),
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, logoUrl: true },
    }),
    prisma.socialPage.findMany({
      where: { tenantId, status: { not: 'DISCONNECTED' } },
      select: { brandId: true, network: true, name: true, avatarUrl: true, status: true },
      orderBy: [{ network: 'asc' }],
    }),
    prisma.contentItem.groupBy({
      by: ['brandId', 'channel'],
      where: tenantWhere(tenantId, live),
    }),
    prisma.contentItem.groupBy({
      by: ['brandId'],
      where: tenantWhere(tenantId, { ...live, approvalState: { in: [...PENDING_APPROVAL] } }),
      _count: { _all: true },
    }),
    prisma.contentItem.groupBy({
      by: ['brandId'],
      where: tenantWhere(tenantId, {
        ...live,
        scheduleState: 'SCHEDULED',
        scheduledAt: { gte: now, lt: weekEnd },
      }),
      _count: { _all: true },
    }),
  ]);
  return summarizeBrandAggregates(liveBrands, {
    pages: socialPages,
    channels: channelRows,
    awaiting: pendingRows,
    scheduledThisWeek: weekRows,
  });
}

/** Same output as {@link summarizeBrands}, from database aggregates. */
export function summarizeBrandAggregates(
  brands: Array<{ id: string; name: string; logoUrl?: string | null }>,
  agg: {
    pages: BrandSocialPage[];
    channels: Array<{ brandId: string; channel: string }>;
    awaiting: Array<{ brandId: string; _count: { _all: number } }>;
    scheduledThisWeek: Array<{ brandId: string; _count: { _all: number } }>;
  },
) {
  const awaiting = new Map(agg.awaiting.map((r) => [r.brandId, r._count._all]));
  const week = new Map(agg.scheduledThisWeek.map((r) => [r.brandId, r._count._all]));
  return brands.map((b) => ({
    id: b.id,
    name: b.name,
    logo_url: b.logoUrl ?? null,
    social_pages: agg.pages
      .filter((p) => p.brandId === b.id)
      .map((p) => ({
        network: p.network.toLowerCase(),
        name: p.name,
        avatar_url: p.avatarUrl,
        status: p.status,
      })),
    channels: [
      ...new Set(
        agg.channels.filter((r) => r.brandId === b.id).map((r) => r.channel.toLowerCase()),
      ),
    ].sort(),
    awaiting_approval: awaiting.get(b.id) ?? 0,
    scheduled_this_week: week.get(b.id) ?? 0,
  }));
}

/** Real, tenant-scoped command-center payload for Home. */
export async function buildHome(
  tenantId: string,
  userId: string,
  now = new Date(),
  opts: { canApprove?: boolean } = {},
) {
  const prisma = getPrisma();
  const weekEnd = new Date(now.getTime() + 7 * DAY);
  const horizon = new Date(now.getTime() + 14 * DAY);
  const live = { archivedAt: null };

  // Start independent reads now so they overlap the counts/lists below instead
  // of adding sequential DB round trips (Render <-> database latency each).
  const weekTzPromise = resolveScheduleTimezone(tenantId);
  const brandSummariesPromise = loadBrandSummaries(tenantId, now);
  const pendingQuery = () =>
    prisma.contentItem.findMany({
      where: tenantWhere(tenantId, { ...live, approvalState: { in: [...PENDING_APPROVAL] } }),
      orderBy: { updatedAt: 'desc' },
      take: 20,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        captionEn: true,
        captionAr: true,
        brandId: true,
        channel: true,
        previewAssetUrl: true,
        approverApproved: true,
        approverRequired: true,
        updatedAt: true,
      },
    });
  // PrismaPromise is not a plain Promise (branded Symbol.toStringTag), so the
  // empty fallback cannot be typed as ReturnType<typeof pendingQuery>.
  const pendingItemsPromise: Promise<Awaited<ReturnType<typeof pendingQuery>>> =
    opts.canApprove === false ? Promise.resolve([]) : pendingQuery();

  const [
    brands,
    brandsWithWebsiteOrProfile,
    strategies,
    activeCampaigns,
    campaigns,
    content,
    contentInReview,
    scheduledThisWeek,
    openTasks,
    overdueTasks,
    myOpenTasks,
    openRequests,
    deliverablesAwaiting,
    reviewedContent,
    reviewedDeliverables,
    requestsCount,
    tasksCount,
  ] = await Promise.all([
    prisma.brandWorkspace.count({ where: tenantWhere(tenantId, live) }),
    prisma.brandWorkspace.count({
      where: tenantWhere(tenantId, {
        ...live,
        OR: [
          { primaryWebsiteSourceId: { not: null } },
          { currentApprovedProfileVersionId: { not: null } },
        ],
      }),
    }),
    prisma.brandWorkspace.count({
      where: tenantWhere(tenantId, { ...live, currentApprovedStrategyId: { not: null } }),
    }),
    prisma.campaign.count({ where: tenantWhere(tenantId, { status: 'ACTIVE' }) }),
    prisma.campaign.count({ where: tenantWhere(tenantId, { status: { not: 'ARCHIVED' } }) }),
    prisma.contentItem.count({ where: tenantWhere(tenantId, live) }),
    prisma.contentItem.count({
      where: tenantWhere(tenantId, {
        ...live,
        approvalState: { in: ['PENDING', 'PARTIALLY_APPROVED'] },
      }),
    }),
    prisma.contentItem.count({
      where: tenantWhere(tenantId, {
        ...live,
        scheduleState: 'SCHEDULED',
        scheduledAt: { gte: now, lt: weekEnd },
      }),
    }),
    prisma.workTask.count({ where: tenantWhere(tenantId, { status: { in: [...OPEN_TASK] } }) }),
    prisma.workTask.count({
      where: tenantWhere(tenantId, { status: { in: [...OPEN_TASK] }, dueAt: { lt: now } }),
    }),
    prisma.workTask.count({
      where: tenantWhere(tenantId, { status: { in: [...OPEN_TASK] }, assigneeUserId: userId }),
    }),
    prisma.workRequest.count({
      where: tenantWhere(tenantId, { status: { in: [...OPEN_REQUEST] } }),
    }),
    prisma.workDeliverable.count({
      where: tenantWhere(tenantId, { reviewStatus: { in: [...REVIEW_DELIVERABLE] } }),
    }),
    prisma.contentItem.count({
      where: tenantWhere(tenantId, {
        approvalState: { in: ['APPROVED', 'CHANGES_REQUESTED', 'REJECTED'] },
      }),
    }),
    prisma.workDeliverable.count({
      where: tenantWhere(tenantId, {
        reviewStatus: { in: ['APPROVED', 'CHANGES_REQUESTED', 'REJECTED'] },
      }),
    }),
    prisma.workRequest.count({ where: tenantWhere(tenantId, {}) }),
    prisma.workTask.count({ where: tenantWhere(tenantId, {}) }),
  ]);

  const [myTasks, reviewContent, reviewDeliverables, upcoming, brandRows] = await Promise.all([
    prisma.workTask.findMany({
      where: tenantWhere(tenantId, { status: { in: [...OPEN_TASK] }, assigneeUserId: userId }),
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: 8,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        status: true,
        priority: true,
        dueAt: true,
        brandId: true,
      },
    }),
    prisma.contentItem.findMany({
      where: tenantWhere(tenantId, {
        ...live,
        approvalState: { in: ['PENDING', 'PARTIALLY_APPROVED'] },
      }),
      orderBy: { updatedAt: 'desc' },
      take: 6,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        brandId: true,
        approverApproved: true,
        approverRequired: true,
        updatedAt: true,
        channel: true,
      },
    }),
    prisma.workDeliverable.findMany({
      where: tenantWhere(tenantId, { reviewStatus: { in: [...REVIEW_DELIVERABLE] } }),
      orderBy: { updatedAt: 'desc' },
      take: 6,
      select: { id: true, titleEn: true, titleAr: true, brandId: true, updatedAt: true },
    }),
    prisma.contentItem.findMany({
      where: tenantWhere(tenantId, {
        ...live,
        scheduleState: 'SCHEDULED',
        scheduledAt: { gte: now, lt: horizon },
      }),
      orderBy: { scheduledAt: 'asc' },
      take: 8,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        brandId: true,
        scheduledAt: true,
        channel: true,
      },
    }),
    prisma.brandWorkspace.findMany({
      where: tenantWhere(tenantId, {}),
      select: { id: true, name: true },
    }),
  ]);
  const brandName = new Map(brandRows.map((b) => [b.id, b.name]));

  // Planable-style Home additions (additive; existing fields unchanged).
  // "This week" strip = 7 local calendar days starting today in the scheduling timezone
  // (ContentPreferences.defaultTimezone), not UTC midnight. DST-safe (23/25h days).
  const weekTz = await weekTzPromise;
  const todayKey = dayKey(now, weekTz);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(todayKey, i));
  const dayStart = zonedMidnight(todayKey, weekTz);
  const stripEnd = zonedMidnight(addDays(todayKey, 7), weekTz);
  const [brandSummaries, pendingItems, weekItems] = await Promise.all([
    brandSummariesPromise,
    pendingItemsPromise,
    prisma.contentItem.findMany({
      where: tenantWhere(tenantId, {
        ...live,
        scheduleState: 'SCHEDULED',
        scheduledAt: { gte: dayStart, lt: stripEnd },
      }),
      orderBy: { scheduledAt: 'asc' },
      take: 60,
      select: {
        id: true,
        titleEn: true,
        titleAr: true,
        brandId: true,
        channel: true,
        scheduledAt: true,
        previewAssetUrl: true,
      },
    }),
  ]);
  const events = pendingItems.length
    ? await prisma.contentApprovalEvent.findMany({
        where: {
          tenantId,
          contentId: { in: pendingItems.map((p) => p.id) },
          action: { in: ['REQUEST', 'APPROVE'] },
        },
        select: { contentId: true, actorUserId: true, action: true, at: true },
      })
    : [];
  const awaiting = selectAwaitingForUser(pendingItems, events, userId).slice(0, 8);
  const requesterIds = [
    ...new Set(awaiting.map((a) => a.requested_by).filter((x): x is string => Boolean(x))),
  ];
  const requesters = requesterIds.length
    ? await prisma.user.findMany({
        where: { id: { in: requesterIds } },
        select: { id: true, name: true },
      })
    : [];
  const userName = new Map(requesters.map((u) => [u.id, u.name]));

  const pendingReviews = [
    ...reviewContent.map((c) => ({
      kind: 'content' as const,
      id: c.id,
      title: copy(c.titleEn, c.titleAr),
      brand: brandName.get(c.brandId) ?? null,
      progress: { approved: c.approverApproved, required: Math.max(1, c.approverRequired) },
      href: `/app/content?item=${encodeURIComponent(c.id)}`,
      at: c.updatedAt.toISOString(),
    })),
    ...reviewDeliverables.map((d) => ({
      kind: 'deliverable' as const,
      id: d.id,
      title: copy(d.titleEn, d.titleAr),
      brand: brandName.get(d.brandId) ?? null,
      progress: null,
      href: `/app/deliverables/${encodeURIComponent(d.id)}`,
      at: d.updatedAt.toISOString(),
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 8);

  return {
    data: {
      generated_at: now.toISOString(),
      counts: {
        brands,
        active_campaigns: activeCampaigns,
        content_in_review: contentInReview,
        scheduled_this_week: scheduledThisWeek,
        open_tasks: openTasks,
        overdue_tasks: overdueTasks,
        my_open_tasks: myOpenTasks,
        open_requests: openRequests,
        deliverables_awaiting_review: deliverablesAwaiting,
        pending_reviews: contentInReview + deliverablesAwaiting,
      },
      my_tasks: myTasks.map((t) => ({
        id: t.id,
        title: copy(t.titleEn, t.titleAr),
        status: t.status,
        priority: t.priority,
        due_at: t.dueAt?.toISOString() ?? null,
        overdue: Boolean(t.dueAt && t.dueAt < now),
        brand: brandName.get(t.brandId) ?? null,
        href: `/app/tasks?task=${encodeURIComponent(t.id)}`,
      })),
      pending_reviews: pendingReviews,
      upcoming_schedule: upcoming.map((c) => ({
        id: c.id,
        title: copy(c.titleEn, c.titleAr),
        channel: c.channel,
        scheduled_at: c.scheduledAt?.toISOString() ?? null,
        brand: brandName.get(c.brandId) ?? null,
        href: `/app/content?item=${encodeURIComponent(c.id)}`,
      })),
      brand_summaries: brandSummaries,
      awaiting_me: awaiting.map((c) => ({
        id: c.id,
        title: copy(c.titleEn, c.titleAr),
        caption: c.captionEn || c.captionAr ? copy(c.captionEn ?? '', c.captionAr) : null,
        channel: c.channel,
        brand_id: c.brandId,
        brand: brandName.get(c.brandId) ?? null,
        thumbnail_url: c.previewAssetUrl,
        requested_by: c.requested_by ? (userName.get(c.requested_by) ?? null) : null,
        requested_at: (c.requested_at ?? c.updatedAt).toISOString(),
        progress: { approved: c.approverApproved, required: Math.max(1, c.approverRequired) },
        href: `/app/content?item=${encodeURIComponent(c.id)}`,
      })),
      week: {
        start: dayStart.toISOString(),
        timezone: weekTz,
        days: weekDays,
        items: weekItems.map((c) => ({
          id: c.id,
          title: copy(c.titleEn, c.titleAr),
          channel: c.channel,
          brand: brandName.get(c.brandId) ?? null,
          scheduled_at: c.scheduledAt!.toISOString(),
          day: dayKey(c.scheduledAt!, weekTz),
          thumbnail_url: c.previewAssetUrl,
          href: `/app/content?item=${encodeURIComponent(c.id)}`,
        })),
      },
      can_approve: opts.canApprove !== false,
      checklist: computeChecklist({
        brands,
        brandsWithWebsiteOrProfile,
        strategies,
        campaigns,
        content,
        requestsOrTasks: requestsCount + tasksCount,
        reviewed: reviewedContent + reviewedDeliverables,
      }),
      // Scheduling inside OMA is not external publishing.
      publishing_connected: false,
    },
  };
}
