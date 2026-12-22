/**
 * Publish & promotion timing intelligence service.
 *
 * Reads measured post snapshots, approved drafts, scheduled posts and
 * listening trends for one brand (tenant-scoped) and proposes publish
 * windows, queue order, recycling, fatigue balance, promotion timing and
 * experiments. Approval-only: never publishes, spends, resumes or raises
 * a budget. Promotion proposals are hidden without ads.manage.
 * Recompute persists proposals + a brand-memory entry (always, so the
 * success message is backed by a visible record) and audits.
 */
import {
  DomainError,
  buildActivityHeatmap,
  calibrateTiming,
  extractContentGenome,
  fatigueReport,
  momentAlerts,
  newId,
  predictPost,
  prePublishGuard,
  promotionTiming,
  recycleProposals,
  rewardFromMetrics,
  smartQueue,
  suggestPublishWindows,
  timingExperiments,
  learnArms,
  type TimingObservation,
} from '@oma/domain';

type Row = Record<string, unknown>;
type Delegate = {
  findFirst(args: Row): Promise<Row | null>;
  findMany(args?: Row): Promise<Row[]>;
  create(args: Row): Promise<Row>;
  update(args: Row): Promise<Row>;
  upsert(args: Row): Promise<Row>;
  count(args?: Row): Promise<number>;
};

export type TimingPrisma = {
  brandWorkspace: Delegate;
  contentItem: Delegate;
  postMetricSnapshot: Delegate;
  listeningTrend: Delegate;
  contentPrediction: Delegate;
  adaptiveCalendarSuggestion: Delegate;
  brandMemoryEntry: Delegate;
};

export type TimingAudit = (input: {
  tenantId: string;
  actorUserId: string;
  action: string;
  targetType: string;
  targetId: string;
}) => Promise<void>;

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const isSimulated = (source: unknown) => String(source ?? '').toLowerCase().includes('demo');

export class PublishTimingService {
  constructor(
    private readonly prisma: TimingPrisma,
    private readonly audit: TimingAudit,
  ) {}

  private async load(tenantId: string, brandId: string) {
    const brand = await this.prisma.brandWorkspace.findFirst({
      where: { id: brandId, tenantId },
      select: { id: true, name: true },
    });
    if (!brand) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
    const [posts, snapshots, trends, predictions] = await Promise.all([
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
      this.prisma.listeningTrend.findMany({
        where: { tenantId, brandId, status: 'OK' },
        orderBy: { changePct: 'desc' },
        take: 10,
        select: { term: true, changePct: true },
      }),
      this.prisma.contentPrediction.findMany({
        where: { tenantId, brandId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    return { brand, posts, snapshots, trends, predictions };
  }

  private compute(
    data: Awaited<ReturnType<PublishTimingService['load']>>,
    capabilities: string[],
    now = new Date(),
  ) {
    const { posts, snapshots, trends, predictions } = data;
    const postById = new Map(posts.map((p) => [String(p.id), p]));
    const timezone =
      String(posts.find((p) => p.timezone)?.timezone ?? '') || 'Asia/Jerusalem';
    const observations: TimingObservation[] = [];
    const winners: Parameters<typeof recycleProposals>[0] = [];
    let latestBreakout: { post: Row; velocity: number; hours: number } | null = null;
    const rewards: number[] = [];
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
      if (!simulated) rewards.push(reward);
      observations.push({
        publishedAt: new Date(snap.publishedAt as string).toISOString(),
        platform: String(snap.channel ?? post?.channel ?? 'unknown'),
        reward,
        reach: num(snap.reach),
        engagement: num(snap.likes) + num(snap.comments) + num(snap.shares),
        simulated,
        contentScore: 0.35,
      });
      if (post) {
        winners.push({
          id: String(post.id),
          title: String(post.titleAr ?? post.titleEn ?? post.id),
          format: String(post.contentType ?? 'post').toLowerCase(),
          platform: String(post.channel ?? 'unknown'),
          publishedAt: new Date(snap.publishedAt as string).toISOString(),
          reward,
          simulated,
        });
        const hours = (now.getTime() - new Date(snap.publishedAt as string).getTime()) / 3_600_000;
        if (!simulated && hours >= 0 && hours <= 48) {
          const median = rewards.length
            ? [...rewards].sort((a, b) => a - b)[Math.floor(rewards.length / 2)]!
            : 0.35;
          const velocity = median > 0 ? reward / median : 0;
          if (!latestBreakout || velocity > latestBreakout.velocity) {
            latestBreakout = { post, velocity, hours };
          }
        }
      }
    }
    const heatmap = buildActivityHeatmap(observations, timezone);
    const windows = suggestPublishWindows(heatmap, now);
    const calibration = calibrateTiming(
      predictions
        .filter((p) => p.actualReward !== null && p.actualReward !== undefined)
        .map((p) => ({
          predictedScore: num(p.score),
          actualReward: num(p.actualReward),
          contentScore: 0.35,
          simulated: Boolean(p.simulatedBasis),
        })),
    );
    const scheduled = posts
      .map((p) => (p.scheduledAt ?? p.plannedAt) as string | null)
      .filter((v): v is string => v !== null && new Date(v).getTime() >= now.getTime());
    const fatigue = fatigueReport(scheduled.map((v) => new Date(v).toISOString()), now);
    const rising = trends
      .filter((t) => num(t.changePct) > 0)
      .map((t) => String(t.term));
    const queue = smartQueue(
      posts
        .filter((p) => !p.publishedAt)
        .map((p) => ({
          id: String(p.id),
          title: String(p.titleAr ?? p.titleEn ?? p.id),
          platform: String(p.channel ?? 'unknown'),
          approved:
            String(p.approvalState) === 'APPROVED' || String(p.status) === 'APPROVED',
          text: String(p.captionAr ?? p.captionEn ?? ''),
        })),
      heatmap,
      now,
      rising,
    );
    const recycle = recycleProposals(winners, now);
    const moments = momentAlerts(
      trends.map((t) => ({ term: String(t.term), changePct: num(t.changePct) })),
    );
    // Pre-publish guard for the next approved draft.
    const arms = learnArms(
      observations.map((o, i) => {
        const post = posts[i % Math.max(posts.length, 1)];
        const genome = post
          ? extractContentGenome(post as never)
          : extractContentGenome({} as never);
        return {
          armKey: genome.armKey,
          genome,
          reward: o.reward,
          reach: o.reach,
          engagement: o.engagement,
          simulated: o.simulated,
          observedAt: o.publishedAt,
        };
      }),
    );
    const nextDraft = posts.find((p) => !p.publishedAt);
    const guard = nextDraft
      ? prePublishGuard({
          spreadScore: predictPost({
            genome: extractContentGenome(nextDraft as never),
            arms,
            medianReach: null,
            calibrationFactor: calibration.factor,
          }).score,
          heatmap,
          platform: String(nextDraft.channel ?? 'unknown'),
          plannedAt: (nextDraft.scheduledAt ?? nextDraft.plannedAt) as string | null,
          negativeSentiment: moments.some((m) => m.negative),
          conflictingScheduledSameHour: false,
          now,
        })
      : null;
    const canAds = capabilities.includes('ads.manage');
    const promotion = canAds
      ? promotionTiming({
          earlyVelocity: latestBreakout?.velocity ?? 0,
          hoursSincePublish: latestBreakout?.hours ?? 999,
          heatmap,
          platform: String(latestBreakout?.post.channel ?? windows[0]?.platform ?? 'instagram'),
          approvedDailyCap: null,
          now,
        })
      : null;
    return {
      timezone,
      heatmap,
      windows,
      calibration,
      fatigue,
      queue,
      recycle,
      moments,
      guard,
      promotion,
      canAds,
      experiments: timingExperiments(heatmap),
    };
  }

  async overview(tenantId: string, brandId: string, capabilities: string[]) {
    const data = await this.load(tenantId, brandId);
    const c = this.compute(data, capabilities);
    return {
      data: {
        brand_id: brandId,
        timezone: c.timezone,
        simulated: c.heatmap.simulated,
        confidence: c.heatmap.confidence,
        real_samples: c.heatmap.realSamples,
        simulated_samples: c.heatmap.simulatedSamples,
        heatmap: c.heatmap.cells.slice(0, 60),
        peak: c.heatmap.peak,
        windows: c.windows,
        calibration: c.calibration,
        fatigue: c.fatigue,
        queue: c.queue.slice(0, 10),
        recycle: c.recycle,
        moments: c.moments,
        guard: c.guard,
        // Approver/editor without ads.manage never see promotion actions.
        promotion: c.canAds ? c.promotion : null,
        can_promote: c.canAds,
        experiments: c.experiments,
      },
    };
  }

  /** Persist proposals + brand memory (always) + audit. No publish/spend. */
  async recompute(tenantId: string, userId: string, brandId: string, capabilities: string[]) {
    const data = await this.load(tenantId, brandId);
    const c = this.compute(data, capabilities);
    const proposals: Array<{
      kind: string;
      titleEn: string;
      titleAr: string;
      contentItemId: string | null;
      requiresAdsManage: boolean;
      evidence: Record<string, unknown>;
    }> = [
      ...c.queue.slice(0, 3).map((q) => ({
        kind: 'timing_queue',
        titleEn: `Queue #${q.rank}: ${q.title} — ${q.reasonEn}`,
        titleAr: `طابور ${q.rank}: ${q.title} — ${q.reasonAr}`,
        contentItemId: q.id,
        requiresAdsManage: false,
        evidence: { rank: q.rank, window: q.window },
      })),
      ...c.recycle.map((r) => ({
        kind: 'timing_recycle',
        titleEn: `Recycle winner: ${r.title} — ${r.reasonEn}`,
        titleAr: `إعادة تدوير فائز: ${r.title} — ${r.reasonAr}`,
        contentItemId: r.contentItemId,
        requiresAdsManage: false,
        evidence: { not_before: r.notBefore, to_format: r.toFormat },
      })),
      ...c.moments.map((m) => ({
        kind: 'timing_moment',
        titleEn: m.draftIdeaEn,
        titleAr: m.draftIdeaAr,
        contentItemId: null,
        requiresAdsManage: m.promotionReady,
        evidence: { term: m.term, change_pct: m.changePct },
      })),
    ];
    if (c.canAds && c.promotion?.signalReady) {
      proposals.push({
        kind: 'timing_promotion',
        titleEn: c.promotion.reasonEn,
        titleAr: c.promotion.reasonAr,
        contentItemId: null,
        requiresAdsManage: true,
        evidence: { hourly_allocation: c.promotion.hourlyAllocation },
      });
    }
    let created = 0;
    for (const proposal of proposals) {
      const existing = await this.prisma.adaptiveCalendarSuggestion.findFirst({
        where: {
          tenantId,
          brandId,
          kind: proposal.kind,
          contentItemId: proposal.contentItemId,
        },
        select: { id: true, status: true, titleAr: true },
      });
      if (
        existing &&
        (String(existing.status) === 'proposed' ||
          (String(existing.status) === 'dismissed' &&
            String(existing.titleAr) === proposal.titleAr))
      )
        continue;
      await this.prisma.adaptiveCalendarSuggestion.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          kind: proposal.kind,
          status: 'proposed',
          titleEn: proposal.titleEn,
          titleAr: proposal.titleAr,
          evidenceJson: JSON.stringify(proposal.evidence),
          contentItemId: proposal.contentItemId,
          requiresAdsManage: proposal.requiresAdsManage,
        },
      });
      created += 1;
    }
    const peak = c.heatmap.peak[0];
    const memory = await this.prisma.brandMemoryEntry.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        kind: 'observation',
        titleEn: peak
          ? `Timing recomputed: peak ${peak.platform} day ${peak.dayOfWeek} ${peak.hour}:00 (${c.timezone})`
          : 'Timing recomputed: not enough measured posts yet for a peak',
        titleAr: peak
          ? `أعيد حساب التوقيت: الذروة ${peak.platform} يوم ${peak.dayOfWeek} الساعة ${peak.hour}:00 (${c.timezone})`
          : 'أعيد حساب التوقيت: لا منشورات مقاسة كافية بعد لذروة',
        detailEn: `${c.heatmap.realSamples} real samples, confidence ${c.heatmap.confidence}, ${created} new timing proposals. Simulated data never raises confidence.`,
        detailAr: `${c.heatmap.realSamples} عينة حقيقية، ثقة ${c.heatmap.confidence}، ${created} اقتراح توقيت جديد. المحاكاة لا ترفع الثقة أبداً.`,
        evidenceJson: JSON.stringify({
          real_samples: c.heatmap.realSamples,
          confidence: c.heatmap.confidence,
          proposals_created: created,
        }),
        sourceType: 'publish_timing',
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'publish_timing.recompute',
      targetType: 'brand',
      targetId: brandId,
    });
    return {
      data: {
        proposals_created: created,
        memory_entry_id: String(memory.id),
        real_samples: c.heatmap.realSamples,
        confidence: c.heatmap.confidence,
        simulated: c.heatmap.simulated,
      },
    };
  }
}
