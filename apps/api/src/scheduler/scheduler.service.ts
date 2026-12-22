/**
 * Scheduler intelligence service — tenant-scoped, approval-only.
 *
 * Posting slots + queue fill, bulk-reschedule proposals, cross-platform
 * draft copies, evergreen recycling (blocked in a negative listening
 * wave), smart calendar, deterministic forecast/anomalies, performance
 * board + CSV, learned hashtag groups, winning templates, and scoped
 * agent API keys (draft.create / schedule.propose / analytics.read).
 *
 * Nothing here publishes, spends, resumes or raises a budget. Fills and
 * reschedules only move approved posts' schedule after a human applies
 * or approves them; copies/recycles/templates are drafts. Agent keys
 * can never publish or spend; the secret is shown once and only its
 * SHA-256 hash is stored (never logged, never audited).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  DomainError,
  adaptCopyForPlatform,
  agentKeyUsable,
  buildActivityHeatmap,
  detectAnomalies,
  evergreenPlan,
  expandPostingSlots,
  fillSlotsFromQueue,
  forecastWeekly,
  learnHashtagGroups,
  negativeWave,
  newId,
  performanceBoard,
  proposeBulkReschedule,
  rewardFromMetrics,
  schedulerCsv,
  smartCalendar,
  validateAgentScopes,
  winningTemplates,
  type AgentScope,
  type BoardPost,
  type DailyMetric,
  type TimingObservation,
} from '@oma/domain';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args?: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  delete(args: Row): Promise<Row>;
  count(args?: Row): Promise<number>;
};

export type SchedulerPrisma = {
  brandWorkspace: Delegate;
  contentItem: Delegate;
  contentTemplate: Delegate;
  postMetricSnapshot: Delegate;
  contentPrediction: Delegate;
  listeningRule: Delegate;
  listeningHit: Delegate;
  listeningTrend: Delegate;
  brandPostingSlot: Delegate;
  evergreenItem: Delegate;
  hashtagGroup: Delegate;
  schedulerProposal: Delegate;
  agentApiKey: Delegate;
};

export type SchedulerAudit = (input: {
  tenantId: string;
  actorUserId: string;
  actorType?: string;
  action: string;
  targetType: string;
  targetId: string;
}) => Promise<void>;

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isSimulated = (source: unknown) => str(source).toLowerCase().includes('demo');
const notFound = () => new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');
const invalid = (field: string) =>
  new DomainError('VALIDATION_FAILED', `Invalid ${field}`, 400, 'errors.validation_failed', [
    { field },
  ]);

export const hashAgentSecret = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');

export class SchedulerService {
  constructor(
    private readonly prisma: SchedulerPrisma,
    private readonly audit: SchedulerAudit,
  ) {}

  private async brand(tenantId: string, brandId: string) {
    const brand = await this.prisma.brandWorkspace.findFirst({
      where: { id: brandId, tenantId },
      select: { id: true, name: true },
    });
    if (!brand) throw notFound();
    return brand;
  }

  private async load(tenantId: string, brandId: string) {
    await this.brand(tenantId, brandId);
    const since = new Date(Date.now() - 14 * 86_400_000);
    const [
      posts,
      snapshots,
      predictions,
      slotRules,
      evergreenRows,
      savedGroups,
      proposals,
      rules,
      trends,
    ] = await Promise.all([
      this.prisma.contentItem.findMany({
        where: { tenantId, brandId, archivedAt: null },
        orderBy: { updatedAt: 'desc' },
        take: 300,
      }),
      this.prisma.postMetricSnapshot.findMany({
        where: { tenantId, brandId, excluded: false },
        orderBy: { capturedAt: 'desc' },
        take: 500,
      }),
      this.prisma.contentPrediction.findMany({ where: { tenantId, brandId }, take: 100 }),
      this.prisma.brandPostingSlot.findMany({ where: { tenantId, brandId } }),
      this.prisma.evergreenItem.findMany({ where: { tenantId, brandId, enabled: true } }),
      this.prisma.hashtagGroup.findMany({ where: { tenantId, brandId }, take: 20 }),
      this.prisma.schedulerProposal.findMany({
        where: { tenantId, brandId, status: 'proposed' },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.listeningRule.findMany({ where: { tenantId, brandId }, select: { id: true } }),
      this.prisma.listeningTrend.findMany({
        where: { tenantId, brandId, status: 'OK' },
        orderBy: { changePct: 'desc' },
        take: 5,
        select: { term: true, changePct: true },
      }),
    ]);
    const ruleIds = new Set(rules.map((r) => String(r.id)));
    const hits = ruleIds.size
      ? await this.prisma.listeningHit.findMany({
          where: { tenantId, capturedAt: { gte: since } },
          orderBy: { capturedAt: 'desc' },
          take: 500,
          select: { ruleId: true, sentiment: true },
        })
      : [];
    const brandHits = hits.filter((h) => h.ruleId && ruleIds.has(String(h.ruleId)));
    const wave = negativeWave({
      recentNegative: brandHits.filter((h) => h.sentiment === 'NEGATIVE').length,
      recentTotal: brandHits.length,
    });
    return {
      posts,
      snapshots,
      predictions,
      slotRules,
      evergreenRows,
      savedGroups,
      proposals,
      trends,
      wave,
    };
  }

  private compute(data: Awaited<ReturnType<SchedulerService['load']>>, now = new Date()) {
    const { posts, snapshots, predictions, slotRules, evergreenRows, wave, trends } = data;
    const postById = new Map(posts.map((p) => [String(p.id), p]));
    const timezone = str(posts.find((p) => p.timezone)?.timezone) || 'Asia/Jerusalem';
    const observations: TimingObservation[] = [];
    const boardPosts: BoardPost[] = [];
    const daily = new Map<string, DailyMetric>();
    const captionPosts: Array<{ caption: string; reward: number; simulated: boolean }> = [];
    const templatePosts: Parameters<typeof winningTemplates>[0] = [];
    const evergreenByContent = new Map(evergreenRows.map((r) => [String(r.contentItemId), r]));

    for (const snap of snapshots) {
      const post = snap.contentItemId ? postById.get(String(snap.contentItemId)) : undefined;
      const reward = rewardFromMetrics({
        reach: num(snap.reach),
        impressions: num(snap.impressions),
        likes: num(snap.likes),
        comments: num(snap.comments),
        shares: num(snap.shares),
      });
      const simulated = isSimulated(snap.source);
      const platform = str(snap.channel ?? post?.channel ?? 'unknown').toLowerCase();
      const publishedAt = new Date(snap.publishedAt as string).toISOString();
      const engagement = num(snap.likes) + num(snap.comments) + num(snap.shares);
      observations.push({
        publishedAt,
        platform,
        reward,
        reach: num(snap.reach),
        engagement,
        simulated,
      });
      const heatCellScore = null; // filled below once heatmap exists
      void heatCellScore;
      boardPosts.push({
        contentId: String(snap.contentItemId ?? snap.id),
        title: str(post?.titleAr ?? post?.titleEn ?? snap.id),
        platform,
        format: str(snap.contentType ?? post?.contentType ?? 'post').toLowerCase(),
        publishedAt,
        reach: num(snap.reach),
        engagement,
        reward,
        simulated,
        slotScore: null,
      });
      const day = publishedAt.slice(0, 10);
      const bucket = daily.get(day) ?? { date: day, reach: 0, engagement: 0, simulated };
      bucket.reach += num(snap.reach);
      bucket.engagement += engagement;
      bucket.simulated = bucket.simulated && simulated;
      daily.set(day, bucket);
      if (post) {
        const caption = str(post.captionAr ?? post.captionEn);
        captionPosts.push({ caption, reward, simulated });
        templatePosts.push({
          id: String(post.id),
          title: str(post.titleAr ?? post.titleEn ?? post.id),
          caption,
          platform,
          format: str(post.contentType ?? 'post'),
          reward,
          simulated,
        });
      }
    }

    const heatmap = buildActivityHeatmap(observations, timezone);
    for (const bp of boardPosts) {
      const d = new Date(bp.publishedAt);
      const cell = heatmap.cells.find(
        (c) =>
          c.platform === bp.platform &&
          c.realSamples > 0 &&
          c.dayOfWeek === d.getUTCDay() &&
          Math.abs(c.hour - d.getUTCHours()) <= 1,
      );
      bp.slotScore = cell ? cell.score : null;
    }

    const scheduled = posts
      .filter(
        (p) =>
          (p.scheduledAt ?? p.plannedAt) &&
          new Date((p.scheduledAt ?? p.plannedAt) as string) > now,
      )
      .map((p) => ({
        contentId: String(p.id),
        platform: str(p.channel).toLowerCase(),
        at: new Date((p.scheduledAt ?? p.plannedAt) as string).toISOString(),
        title: str(p.titleAr ?? p.titleEn ?? p.id),
      }));
    const rules = slotRules.map((r) => ({
      id: String(r.id),
      platform: str(r.platform),
      dayOfWeek: num(r.dayOfWeek),
      timeLocal: str(r.timeLocal),
      enabled: r.enabled !== false,
    }));
    const slots = expandPostingSlots({ rules, timezone, now, horizonDays: 14, heatmap, scheduled });
    const queue = posts
      .filter((p) => !p.publishedAt && !p.scheduledAt && !p.plannedAt)
      .map((p) => ({
        id: String(p.id),
        title: str(p.titleAr ?? p.titleEn ?? p.id),
        platform: str(p.channel).toLowerCase(),
        approved: p.approvalState === 'APPROVED' || p.status === 'APPROVED',
      }));
    const fill = fillSlotsFromQueue(queue, slots);
    const calendar = smartCalendar({
      observations,
      timezone,
      now,
      scheduledAt: scheduled.map((s) => s.at),
    });
    const history = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date));
    const forecast = forecastWeekly({ history, observations, timezone, now });
    const anomalies = detectAnomalies({
      history,
      context: {
        negativeWave: wave.negative,
        postingGapDays: calendar.gaps[0]?.days ?? 0,
        risingTrendTerm: trends.find((t) => num(t.changePct) > 0)?.term
          ? String(trends.find((t) => num(t.changePct) > 0)!.term)
          : null,
      },
    });
    const board = performanceBoard({
      posts: boardPosts,
      timezone,
      predictions: predictions.map((p) => ({
        predictedScore: num(p.score),
        actualReward:
          p.actualReward === null || p.actualReward === undefined ? null : num(p.actualReward),
        simulated: Boolean(p.simulatedBasis),
      })),
    });
    const evergreen = evergreenPlan({
      candidates: boardPosts
        .filter((bp) => evergreenByContent.has(bp.contentId))
        .map((bp) => {
          const row = evergreenByContent.get(bp.contentId)!;
          return {
            contentId: bp.contentId,
            title: bp.title,
            platform: bp.platform,
            format: bp.format,
            publishedAt: bp.publishedAt,
            reward: bp.reward,
            simulated: bp.simulated,
            repeatCount: num(row.repeatCount),
            lastRecycledAt: row.lastRecycledAt
              ? new Date(row.lastRecycledAt as string).toISOString()
              : null,
          };
        }),
      now,
      negativeWave: wave.negative,
    });
    return {
      timezone,
      heatmap,
      slots,
      fill,
      calendar,
      forecast,
      anomalies,
      board,
      evergreen,
      wave,
      scheduled,
      hashtagGroups: learnHashtagGroups(captionPosts),
      templates: winningTemplates(templatePosts),
    };
  }

  async overview(tenantId: string, brandId: string) {
    const data = await this.load(tenantId, brandId);
    const c = this.compute(data);
    return {
      data: {
        brand_id: brandId,
        timezone: c.timezone,
        simulated: c.board.simulated,
        real_samples: c.board.realSamples,
        simulated_samples: c.board.simulatedSamples,
        slot_rules: data.slotRules.map((r) => ({
          id: String(r.id),
          platform: str(r.platform),
          day_of_week: num(r.dayOfWeek),
          time_local: str(r.timeLocal),
          enabled: r.enabled !== false,
        })),
        slots: c.slots.slice(0, 60),
        fill: c.fill,
        scheduled: c.scheduled,
        evergreen: c.evergreen,
        evergreen_library: data.evergreenRows.map((r) => ({
          id: String(r.id),
          content_item_id: String(r.contentItemId),
          repeat_count: num(r.repeatCount),
        })),
        negative_wave: c.wave,
        calendar: {
          week: c.calendar.week,
          month: c.calendar.month,
          gaps: c.calendar.gaps,
          fatigue: c.calendar.fatigue,
          heatmap_peak: c.calendar.heatmap.peak,
          heatmap_cells: c.calendar.heatmap.cells.slice(0, 84),
        },
        forecast: c.forecast,
        anomalies: c.anomalies,
        board: c.board,
        hashtag_groups: c.hashtagGroups,
        saved_hashtag_groups: data.savedGroups.map((g) => ({
          id: String(g.id),
          name_en: str(g.nameEn),
          name_ar: str(g.nameAr),
          tags: Array.isArray(g.tags) ? g.tags : [],
          avg_reward: num(g.avgReward),
          samples: num(g.samples),
        })),
        templates: c.templates,
        proposals: data.proposals.map((p) => ({
          id: String(p.id),
          kind: str(p.kind),
          status: str(p.status),
          payload: safeJson(p.payloadJson),
          created_at: p.createdAt,
        })),
      },
    };
  }

  async createSlot(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const platform = str(body.platform).toLowerCase().trim();
    const dayOfWeek = num(body.day_of_week);
    const timeLocal = str(body.time_local);
    if (!platform) throw invalid('platform');
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6)
      throw invalid('day_of_week');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeLocal)) throw invalid('time_local');
    const row = await this.prisma.brandPostingSlot.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        platform,
        dayOfWeek,
        timeLocal,
        enabled: true,
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.slot.create',
      targetType: 'brand',
      targetId: brandId,
    });
    return {
      data: { id: String(row.id), platform, day_of_week: dayOfWeek, time_local: timeLocal },
    };
  }

  async deleteSlot(tenantId: string, userId: string, brandId: string, slotId: string) {
    const row = await this.prisma.brandPostingSlot.findFirst({
      where: { id: slotId, tenantId, brandId },
    });
    if (!row) throw notFound();
    await this.prisma.brandPostingSlot.delete({ where: { id: slotId } });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.slot.delete',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { deleted: true } };
  }

  /** Human applies the proposed fill: approved posts get a schedule. Never publishes. */
  async applyFill(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const assignments = Array.isArray(body.assignments) ? (body.assignments as Row[]) : [];
    if (!assignments.length || assignments.length > 50) throw invalid('assignments');
    let applied = 0;
    const skipped: string[] = [];
    for (const a of assignments) {
      const contentId = str(a.content_id);
      const slotAt = new Date(str(a.slot_at));
      if (!contentId || Number.isNaN(slotAt.getTime()) || slotAt <= new Date()) {
        skipped.push(contentId);
        continue;
      }
      const post = await this.prisma.contentItem.findFirst({
        where: { id: contentId, tenantId, brandId, archivedAt: null },
      });
      const approved = post && (post.approvalState === 'APPROVED' || post.status === 'APPROVED');
      if (!post || !approved || post.publishedAt) {
        skipped.push(contentId);
        continue;
      }
      await this.prisma.contentItem.update({
        where: { id: contentId },
        data: {
          scheduledAt: slotAt,
          plannedAt: slotAt,
          scheduleState: 'SCHEDULED',
          status: 'SCHEDULED',
        },
      });
      applied += 1;
    }
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.fill.apply',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { applied, skipped } };
  }

  async proposeReschedule(tenantId: string, userId: string, brandId: string, body: Row) {
    const data = await this.load(tenantId, brandId);
    const c = this.compute(data);
    const ids = Array.isArray(body.content_ids) ? body.content_ids.map(String) : null;
    const items = c.scheduled
      .filter((s) => !ids || ids.includes(s.contentId))
      .map((s) => ({ id: s.contentId, title: s.title, platform: s.platform, scheduledAt: s.at }));
    if (!items.length) throw invalid('content_ids');
    const proposal = proposeBulkReschedule({
      items,
      shiftDays: num(body.shift_days),
      now: new Date(),
      slots: body.repack === true ? c.slots : undefined,
    });
    // Identical pending bulk-reschedule proposal is reused, not duplicated.
    const payloadJson = JSON.stringify(proposal);
    const pendingTwin = await this.prisma.schedulerProposal.findFirst({
      where: { tenantId, brandId, kind: 'bulk_reschedule', status: 'proposed', payloadJson },
      select: { id: true },
    });
    if (pendingTwin) {
      return { data: { proposal_id: String(pendingTwin.id), deduplicated: true, ...proposal } };
    }
    const row = await this.prisma.schedulerProposal.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        kind: 'bulk_reschedule',
        status: 'proposed',
        decidedBy: null,
        decidedAt: null,
        payloadJson,
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.reschedule.propose',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { proposal_id: String(row.id), ...proposal } };
  }

  /** Human decides a proposal; approval moves schedules only. */
  async decideProposal(
    tenantId: string,
    userId: string,
    brandId: string,
    proposalId: string,
    body: Row,
  ) {
    const row = await this.prisma.schedulerProposal.findFirst({
      where: { id: proposalId, tenantId, brandId, status: 'proposed' },
    });
    if (!row) throw notFound();
    const approve = body.decision === 'approve';
    let applied = 0;
    if (approve && row.kind === 'bulk_reschedule') {
      const payload = safeJson(row.payloadJson) as { moves?: Array<Row> };
      for (const move of payload.moves ?? []) {
        const post = await this.prisma.contentItem.findFirst({
          where: { id: str(move.contentId), tenantId, brandId, archivedAt: null },
        });
        if (!post || post.publishedAt) continue;
        const toAt = new Date(str(move.toAt));
        if (Number.isNaN(toAt.getTime()) || toAt <= new Date()) continue;
        await this.prisma.contentItem.update({
          where: { id: String(post.id) },
          data: { scheduledAt: toAt, plannedAt: toAt, scheduleState: 'SCHEDULED' },
        });
        applied += 1;
      }
    }
    await this.prisma.schedulerProposal.update({
      where: { id: proposalId },
      data: { status: approve ? 'approved' : 'rejected', decidedBy: userId, decidedAt: new Date() },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: approve ? 'scheduler.proposal.approve' : 'scheduler.proposal.reject',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { status: approve ? 'approved' : 'rejected', applied } };
  }

  /** Cross-platform copies as drafts with adapted copy. Never scheduled/published. */
  async copyToPlatforms(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const source = await this.prisma.contentItem.findFirst({
      where: { id: str(body.content_id), tenantId, brandId, archivedAt: null },
    });
    if (!source) throw notFound();
    const platforms = Array.isArray(body.platforms)
      ? [...new Set(body.platforms.map((p) => str(p).toLowerCase()).filter(Boolean))].slice(0, 6)
      : [];
    if (!platforms.length) throw invalid('platforms');
    const drafts = [];
    for (const platform of platforms) {
      const adaptedAr = adaptCopyForPlatform(str(source.captionAr ?? source.captionEn), platform);
      const adaptedEn = adaptCopyForPlatform(str(source.captionEn ?? source.captionAr), platform);
      const row = await this.prisma.contentItem.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          titleEn: str(source.titleEn),
          titleAr: str(source.titleAr),
          captionEn: adaptedEn.caption,
          captionAr: adaptedAr.caption,
          contentType: source.contentType ?? 'POST',
          channel: platform,
          track: 'ORGANIC',
          status: 'DRAFT',
          approvalState: 'NOT_REQUESTED',
          scheduleState: 'UNSCHEDULED',
          timezone: str(source.timezone) || 'Asia/Jerusalem',
          labels: Array.isArray(source.labels) ? source.labels : [],
          createdBy: userId,
        },
      });
      drafts.push({
        id: String(row.id),
        platform,
        note_en: adaptedEn.noteEn,
        note_ar: adaptedAr.noteAr,
      });
    }
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.copy.drafts',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { drafts } };
  }

  async addEvergreen(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const post = await this.prisma.contentItem.findFirst({
      where: { id: str(body.content_id), tenantId, brandId, archivedAt: null },
    });
    if (!post) throw notFound();
    const existing = await this.prisma.evergreenItem.findFirst({
      where: { tenantId, brandId, contentItemId: String(post.id) },
    });
    const row =
      existing ??
      (await this.prisma.evergreenItem.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          contentItemId: String(post.id),
          repeatCount: 0,
          lastRecycledAt: null,
          enabled: true,
          createdBy: userId,
        },
      }));
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.evergreen.add',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { id: String(row.id), content_item_id: String(post.id) } };
  }

  /** Recycle one evergreen item into a fresh draft when eligible. */
  async recycleEvergreen(tenantId: string, userId: string, brandId: string, evergreenId: string) {
    const data = await this.load(tenantId, brandId);
    const row = data.evergreenRows.find((r) => String(r.id) === evergreenId);
    if (!row) throw notFound();
    const c = this.compute(data);
    const plan = c.evergreen.find((e) => e.contentId === String(row.contentItemId));
    if (!plan || !plan.eligibleNow) {
      throw new DomainError(
        'SCHEDULE_BLOCKED',
        plan?.blockedReasonEn ?? 'Not eligible for recycling yet',
        409,
        'errors.evergreen_blocked',
      );
    }
    const source = data.posts.find((p) => String(p.id) === String(row.contentItemId));
    if (!source) throw notFound();
    const draft = await this.prisma.contentItem.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        titleEn: str(source.titleEn),
        titleAr: str(source.titleAr),
        captionEn: str(source.captionEn),
        captionAr: str(source.captionAr),
        contentType: source.contentType ?? 'POST',
        channel: str(source.channel),
        track: 'ORGANIC',
        status: 'DRAFT',
        approvalState: 'NOT_REQUESTED',
        scheduleState: 'UNSCHEDULED',
        timezone: str(source.timezone) || 'Asia/Jerusalem',
        labels: Array.isArray(source.labels) ? source.labels : [],
        createdBy: userId,
      },
    });
    const repeatCount = num(row.repeatCount) + 1;
    await this.prisma.evergreenItem.update({
      where: { id: evergreenId },
      data: { repeatCount, lastRecycledAt: new Date() },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.evergreen.recycle',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { draft_id: String(draft.id), repeat_count: repeatCount } };
  }

  async exportCsv(tenantId: string, brandId: string, locale: 'ar' | 'en') {
    const data = await this.load(tenantId, brandId);
    const c = this.compute(data);
    return schedulerCsv({ board: c.board, forecast: c.forecast, locale });
  }

  async saveTemplate(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const nameEn = str(body.name_en).trim();
    const nameAr = str(body.name_ar).trim();
    if (!nameEn || !nameAr) throw invalid('name');
    const row = await this.prisma.contentTemplate.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        nameEn,
        nameAr,
        titleEn: str(body.title_en) || null,
        titleAr: str(body.title_ar) || null,
        captionEn: str(body.caption_en) || null,
        captionAr: str(body.caption_ar) || null,
        contentType: 'POST',
        channel: str(body.platform).toLowerCase() || 'instagram',
        track: 'ORGANIC',
        labels: [],
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.template.save',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { id: String(row.id) } };
  }

  async saveHashtagGroup(tenantId: string, userId: string, brandId: string, body: Row) {
    await this.brand(tenantId, brandId);
    const tags = Array.isArray(body.tags)
      ? body.tags
          .map(String)
          .filter((t) => t.startsWith('#'))
          .slice(0, 15)
      : [];
    if (!tags.length) throw invalid('tags');
    const row = await this.prisma.hashtagGroup.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        nameEn: str(body.name_en) || 'Hashtag group',
        nameAr: str(body.name_ar) || 'مجموعة وسوم',
        tags,
        avgReward: num(body.avg_reward),
        samples: num(body.samples),
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'scheduler.hashtag_group.save',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { id: String(row.id), tags } };
  }

  /* ---------------- Agent API keys ---------------- */

  async listAgentKeys(tenantId: string) {
    const rows = await this.prisma.agentApiKey.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      data: rows.map((r) => ({
        id: String(r.id),
        name: str(r.name),
        prefix: str(r.prefix),
        brand_id: r.brandId ? String(r.brandId) : null,
        scopes: Array.isArray(r.scopes) ? r.scopes : [],
        expires_at: r.expiresAt ?? null,
        revoked_at: r.revokedAt ?? null,
        last_used_at: r.lastUsedAt ?? null,
        created_at: r.createdAt,
      })),
    };
  }

  /** Secret returned exactly once; only its hash is stored. */
  async createAgentKey(tenantId: string, userId: string, body: Row) {
    const scopes = Array.isArray(body.scopes) ? body.scopes.map(String) : [];
    const validated = validateAgentScopes(scopes);
    if (!validated.ok) throw invalid('scopes');
    const name = str(body.name).trim();
    if (!name) throw invalid('name');
    const brandId = str(body.brand_id) || null;
    if (brandId) await this.brand(tenantId, brandId);
    const expiresAt = body.expires_at ? new Date(str(body.expires_at)) : null;
    if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date())) {
      throw invalid('expires_at');
    }
    const prefix = `oma_${randomBytes(6).toString('hex')}`;
    const secret = `${prefix}.${randomBytes(24).toString('base64url')}`;
    const row = await this.prisma.agentApiKey.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        name,
        prefix,
        secretHash: hashAgentSecret(secret),
        scopes: validated.scopes,
        expiresAt,
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'agent_key.create',
      targetType: 'agent_key',
      targetId: String(row.id),
    });
    return {
      data: {
        id: String(row.id),
        name,
        prefix,
        scopes: validated.scopes,
        brand_id: brandId,
        expires_at: expiresAt,
        // Shown once — store it now; it cannot be retrieved again.
        secret,
      },
    };
  }

  async revokeAgentKey(tenantId: string, userId: string, keyId: string) {
    const row = await this.prisma.agentApiKey.findFirst({ where: { id: keyId, tenantId } });
    if (!row) throw notFound();
    await this.prisma.agentApiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'agent_key.revoke',
      targetType: 'agent_key',
      targetId: keyId,
    });
    return { data: { revoked: true } };
  }

  /** Authenticate an agent key for one scope + brand. Never logs the secret. */
  async authenticateAgent(secret: string, scope: AgentScope, brandId: string) {
    const prefix = secret.split('.')[0] ?? '';
    if (!prefix.startsWith('oma_')) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid agent key', 401, 'errors.unauthenticated');
    }
    const row = await this.prisma.agentApiKey.findFirst({ where: { prefix } });
    const hash = hashAgentSecret(secret);
    const matches =
      row &&
      typeof row.secretHash === 'string' &&
      row.secretHash.length === hash.length &&
      timingSafeEqual(Buffer.from(row.secretHash), Buffer.from(hash));
    if (!row || !matches) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid agent key', 401, 'errors.unauthenticated');
    }
    const usable = agentKeyUsable(
      {
        revokedAt: row.revokedAt ? new Date(row.revokedAt as string).toISOString() : null,
        expiresAt: row.expiresAt ? new Date(row.expiresAt as string).toISOString() : null,
        scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
      },
      scope,
      new Date(),
    );
    if (!usable.ok) {
      throw new DomainError(
        'PERMISSION_DENIED',
        `Agent key ${usable.reason ?? 'not usable'}`,
        403,
        'errors.permission_denied',
      );
    }
    if (row.brandId && String(row.brandId) !== brandId) throw notFound();
    await this.brand(String(row.tenantId), brandId);
    await this.prisma.agentApiKey.update({
      where: { id: String(row.id) },
      data: { lastUsedAt: new Date() },
    });
    return { tenantId: String(row.tenantId), keyId: String(row.id), createdBy: str(row.createdBy) };
  }

  async agentCreateDraft(secret: string, brandId: string, body: Row) {
    const auth = await this.authenticateAgent(secret, 'draft.create', brandId);
    const titleAr = str(body.title_ar).trim();
    const titleEn = str(body.title_en).trim();
    if (!titleAr && !titleEn) throw invalid('title');
    const row = await this.prisma.contentItem.create({
      data: {
        id: newId(),
        tenantId: auth.tenantId,
        brandId,
        titleEn: titleEn || titleAr,
        titleAr: titleAr || titleEn,
        captionEn: str(body.caption_en) || null,
        captionAr: str(body.caption_ar) || null,
        contentType: 'POST',
        channel: str(body.platform).toLowerCase() || 'instagram',
        track: 'ORGANIC',
        status: 'DRAFT',
        approvalState: 'NOT_REQUESTED',
        scheduleState: 'UNSCHEDULED',
        timezone: 'Asia/Jerusalem',
        labels: ['agent'],
        createdBy: auth.createdBy,
      },
    });
    await this.audit({
      tenantId: auth.tenantId,
      actorUserId: auth.createdBy,
      actorType: 'AGENT_KEY',
      action: 'agent.draft.create',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { id: String(row.id), status: 'DRAFT' } };
  }

  async agentProposeSchedule(secret: string, brandId: string, body: Row) {
    const auth = await this.authenticateAgent(secret, 'schedule.propose', brandId);
    const contentId = str(body.content_id);
    const at = new Date(str(body.at));
    if (!contentId || Number.isNaN(at.getTime()) || at <= new Date()) throw invalid('at');
    const post = await this.prisma.contentItem.findFirst({
      where: { id: contentId, tenantId: auth.tenantId, brandId, archivedAt: null },
    });
    if (!post) throw notFound();
    const row = await this.prisma.schedulerProposal.create({
      data: {
        id: newId(),
        tenantId: auth.tenantId,
        brandId,
        kind: 'agent_schedule',
        status: 'proposed',
        payloadJson: JSON.stringify({
          content_id: contentId,
          at: at.toISOString(),
          note: str(body.note).slice(0, 500),
        }),
        createdBy: auth.createdBy,
      },
    });
    await this.audit({
      tenantId: auth.tenantId,
      actorUserId: auth.createdBy,
      actorType: 'AGENT_KEY',
      action: 'agent.schedule.propose',
      targetType: 'brand',
      targetId: brandId,
    });
    return { data: { proposal_id: String(row.id), status: 'proposed' } };
  }

  async agentAnalytics(secret: string, brandId: string) {
    const auth = await this.authenticateAgent(secret, 'analytics.read', brandId);
    const data = await this.load(auth.tenantId, brandId);
    const c = this.compute(data);
    await this.audit({
      tenantId: auth.tenantId,
      actorUserId: auth.createdBy,
      actorType: 'AGENT_KEY',
      action: 'agent.analytics.read',
      targetType: 'brand',
      targetId: brandId,
    });
    return {
      data: {
        brand_id: brandId,
        board: c.board,
        forecast: c.forecast,
        anomalies: c.anomalies,
        simulated: c.board.simulated,
      },
    };
  }
}

function safeJson(value: unknown): unknown {
  try {
    return JSON.parse(str(value) || '{}');
  } catch {
    return {};
  }
}
