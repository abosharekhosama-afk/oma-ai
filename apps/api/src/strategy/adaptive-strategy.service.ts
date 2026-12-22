/**
 * Adaptive strategy service — the closed learning loop.
 *
 * Reads real evidence (post metric snapshots, ad campaign metrics incl.
 * ads-AI signals, listening trends, scanned products), extracts/persists
 * content genomes, learns winning combinations with the in-house bandit,
 * and writes proposals/suggestions/predictions for human approval.
 *
 * Safety: this service never publishes, spends, resumes, or raises a
 * budget. Promotion suggestions are only *decided* here; actually creating
 * a promotion stays in the ads flow behind ads.manage + approval + caps.
 * Demo/simulated metrics are labelled and never raise confidence.
 * Every query is tenant-scoped; cross-tenant ids resolve to not-found.
 */
import {
  DomainError,
  adaptiveActionVerdict,
  adaptiveProposalFingerprint,
  dedupePendingProposals,
  buildCalendarSuggestions,
  calibrationFactor,
  extractContentGenome,
  learnArms,
  newId,
  predictPost,
  proposeStrategyRevision,
  rewardFromMetrics,
  winningArms,
  type AdaptiveAction,
  type GenomeObservation,
  type PlannedActual,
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

export type AdaptivePrisma = {
  brandWorkspace: Delegate;
  contentItem: Delegate;
  postMetricSnapshot: Delegate;
  adCampaign: Delegate;
  adMetricDaily: Delegate;
  adAiSuggestion: Delegate;
  listeningTrend: Delegate;
  brandProduct: Delegate;
  strategy: Delegate;
  contentGenome: Delegate;
  adaptiveStrategyProposal: Delegate;
  brandMemoryEntry: Delegate;
  contentPrediction: Delegate;
  adaptiveCalendarSuggestion: Delegate;
};

const DAY_MS = 86_400_000;

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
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

export type AdaptiveAudit = (input: {
  tenantId: string;
  actorUserId: string;
  action: string;
  targetType: string;
  targetId: string;
}) => Promise<void>;

export class AdaptiveStrategyService {
  constructor(
    private readonly prisma: AdaptivePrisma,
    private readonly audit: AdaptiveAudit,
  ) {}

  private async brand(tenantId: string, brandId: string): Promise<Row> {
    const brand = await this.prisma.brandWorkspace.findFirst({
      where: { id: brandId, tenantId },
      select: { id: true, name: true },
    });
    if (!brand) throw notFound('Brand');
    return brand;
  }

  /**
   * Build learning observations from measured post snapshots. A snapshot
   * whose source is demo/simulated stays labelled simulated.
   */
  private async observations(
    tenantId: string,
    brandId: string,
  ): Promise<{ observations: GenomeObservation[]; posts: Row[]; snapshots: Row[] }> {
    const [posts, snapshots] = await Promise.all([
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
    ]);
    const postById = new Map(posts.map((p) => [String(p.id), p]));
    const observations: GenomeObservation[] = [];
    for (const snap of snapshots) {
      const post = snap.contentItemId ? postById.get(String(snap.contentItemId)) : undefined;
      if (!post) continue;
      const genome = extractContentGenome(post as never);
      const reach = num(snap.reach);
      const engagement = num(snap.likes) + num(snap.comments) + num(snap.shares);
      observations.push({
        armKey: genome.armKey,
        genome,
        reward: rewardFromMetrics({
          reach,
          impressions: num(snap.impressions),
          likes: num(snap.likes),
          comments: num(snap.comments),
          shares: num(snap.shares),
        }),
        reach,
        engagement,
        simulated: String(snap.source ?? '')
          .toLowerCase()
          .includes('demo'),
        observedAt: new Date(snap.capturedAt as string).toISOString(),
      });
    }
    return { observations, posts, snapshots };
  }

  private async plannedActual(
    tenantId: string,
    brandId: string,
    posts: Row[],
    snapshots: Row[],
  ): Promise<PlannedActual> {
    const since = Date.now() - 30 * DAY_MS;
    const recent = posts.filter((p) => new Date(p.createdAt as string).getTime() >= since);
    const published = recent.filter((p) => p.publishedAt);
    const campaigns = await this.prisma.adCampaign.findMany({
      where: { tenantId, brandId },
      select: { id: true, contentItemId: true, mode: true },
      take: 200,
    });
    const campaignIds = campaigns.map((c) => String(c.id));
    const metrics = campaignIds.length
      ? await this.prisma.adMetricDaily.findMany({
          where: { tenantId, adCampaignId: { in: campaignIds } },
          take: 2000,
        })
      : [];
    const realMetrics = metrics.filter((m) => String(m.source) !== 'demo');
    const simulated =
      snapshots.length > 0 &&
      snapshots.every((s) =>
        String(s.source ?? '')
          .toLowerCase()
          .includes('demo'),
      ) &&
      realMetrics.length === 0;
    return {
      plannedPosts: recent.length,
      publishedPosts: published.length,
      plannedReach: null,
      actualReach: snapshots.reduce((s, r) => s + num(r.reach), 0),
      actualEngagement: snapshots.reduce(
        (s, r) => s + num(r.likes) + num(r.comments) + num(r.shares),
        0,
      ),
      promotedPosts: new Set(campaigns.map((c) => c.contentItemId).filter(Boolean)).size,
      adSpend: realMetrics.reduce((s, m) => s + num(m.spend), 0),
      adConversions: realMetrics.reduce((s, m) => s + num(m.conversions), 0),
      simulated,
    };
  }

  /** Overview: winning genome, arms, proposals, suggestions, memory. */
  async overview(tenantId: string, brandId: string, capabilities: string[]) {
    await this.brand(tenantId, brandId);
    const { observations, posts, snapshots } = await this.observations(tenantId, brandId);
    const arms = learnArms(observations);
    const planned = await this.plannedActual(tenantId, brandId, posts, snapshots);
    const [proposals, suggestions, memory, predictions] = await Promise.all([
      this.prisma.adaptiveStrategyProposal.findMany({
        where: { tenantId, brandId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.adaptiveCalendarSuggestion.findMany({
        where: { tenantId, brandId, status: 'proposed' },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      this.prisma.brandMemoryEntry.findMany({
        where: { tenantId, brandId },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      this.prisma.contentPrediction.findMany({
        where: { tenantId, brandId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);
    const canAds = capabilities.includes('ads.manage');
    return {
      data: {
        brand_id: brandId,
        simulated: planned.simulated,
        planned_actual: planned,
        arms: arms.map((a) => ({
          arm_key: a.armKey,
          genome: a.genome,
          samples: a.samples,
          real_samples: a.realSamples,
          simulated_samples: a.simulatedSamples,
          mean_reward: a.meanReward,
          ucb: a.ucb,
          confidence: a.confidence,
          eligible: a.eligible,
          total_reach: a.totalReach,
          total_engagement: a.totalEngagement,
        })),
        winning_genome: winningArms(arms, 5).map((a) => ({
          arm_key: a.armKey,
          genome: a.genome,
          mean_reward: a.meanReward,
          real_samples: a.realSamples,
          confidence: a.confidence,
        })),
        // Pre-existing identical pending duplicates collapse to the newest
        // for display/decision; rows are never deleted.
        proposals: dedupePendingProposals(proposals, (p) =>
          adaptiveProposalFingerprint({
            brandId,
            strategyId: (p.strategyId as string) ?? null,
            simulated: Boolean(p.simulated),
            diffs: parseJson(p.diffsJson, []),
          }),
        ).map((p) => this.proposalView(p)),
        // Approver/editor without ads.manage never see promotion actions.
        suggestions: suggestions
          .filter((s) => canAds || !s.requiresAdsManage)
          .map((s) => this.suggestionView(s)),
        memory: memory.map((m) => ({
          id: m.id,
          kind: m.kind,
          title_en: m.titleEn,
          title_ar: m.titleAr,
          detail_en: m.detailEn,
          detail_ar: m.detailAr,
          evidence: parseJson(m.evidenceJson, {}),
          created_at: m.createdAt,
        })),
        predictions: predictions.map((p) => ({
          id: p.id,
          content_item_id: p.contentItemId,
          score: p.score,
          expected_reach: p.expectedReach,
          expected_engagement: p.expectedEngagement,
          confidence: p.confidence,
          simulated_basis: p.simulatedBasis,
          actual_reward: p.actualReward,
          reasons: parseJson(p.reasonsJson, []),
          created_at: p.createdAt,
        })),
        can_promote: canAds,
      },
    };
  }

  private proposalView(p: Row) {
    return {
      id: p.id,
      strategy_id: p.strategyId,
      status: p.status,
      summary_en: p.summaryEn,
      summary_ar: p.summaryAr,
      diffs: parseJson(p.diffsJson, []),
      evidence: parseJson(p.evidenceJson, {}),
      confidence: p.confidence,
      simulated: p.simulated,
      decided_by: p.decidedBy,
      decided_at: p.decidedAt,
      created_at: p.createdAt,
    };
  }

  private suggestionView(s: Row) {
    return {
      id: s.id,
      kind: s.kind,
      status: s.status,
      title_en: s.titleEn,
      title_ar: s.titleAr,
      evidence: parseJson(s.evidenceJson, {}),
      content_item_id: s.contentItemId,
      requires_ads_manage: s.requiresAdsManage,
      created_at: s.createdAt,
    };
  }

  /**
   * Recompute the loop: persist genomes, calibrate past predictions against
   * measured outcomes, write a revision proposal + calendar suggestions +
   * brand-memory observations. Creates proposals only — no side effects on
   * publishing or spend.
   */
  async recompute(tenantId: string, userId: string, brandId: string) {
    await this.brand(tenantId, brandId);
    const { observations, posts, snapshots } = await this.observations(tenantId, brandId);
    const arms = learnArms(observations);
    const planned = await this.plannedActual(tenantId, brandId, posts, snapshots);

    // Persist genomes for measured + upcoming posts.
    for (const post of posts.slice(0, 200)) {
      const genome = extractContentGenome(post as never);
      await this.prisma.contentGenome.upsert({
        where: { tenantId_contentItemId: { tenantId, contentItemId: String(post.id) } },
        create: {
          id: newId(),
          tenantId,
          brandId,
          contentItemId: String(post.id),
          ...genome,
        },
        update: { ...genome },
      });
    }

    // Calibrate predictions whose posts now have measured outcomes.
    const rewardByPost = new Map<string, { reward: number; simulated: boolean }>();
    for (const snap of snapshots) {
      if (!snap.contentItemId) continue;
      rewardByPost.set(String(snap.contentItemId), {
        reward: rewardFromMetrics({
          reach: num(snap.reach),
          impressions: num(snap.impressions),
          likes: num(snap.likes),
          comments: num(snap.comments),
          shares: num(snap.shares),
        }),
        simulated: String(snap.source ?? '')
          .toLowerCase()
          .includes('demo'),
      });
    }
    const openPredictions = await this.prisma.contentPrediction.findMany({
      where: { tenantId, brandId, actualReward: null },
      take: 100,
    });
    let calibrated = 0;
    for (const prediction of openPredictions) {
      const outcome = rewardByPost.get(String(prediction.contentItemId));
      if (!outcome || outcome.simulated) continue;
      await this.prisma.contentPrediction.update({
        where: { id: prediction.id },
        data: { actualReward: outcome.reward, calibratedAt: new Date() },
      });
      calibrated += 1;
    }

    // Current format mix from planned posts.
    const mix: Record<string, number> = {};
    for (const post of posts) {
      const format = String(post.contentType ?? 'post').toLowerCase();
      mix[format] = (mix[format] ?? 0) + 1;
    }
    const mixTotal = Object.values(mix).reduce((s, v) => s + v, 0) || 1;
    for (const key of Object.keys(mix)) mix[key] = mix[key]! / mixTotal;

    const proposal = proposeStrategyRevision({ planned, arms, currentMix: mix });
    const strategy = await this.prisma.strategy.findFirst({
      where: { tenantId, brandId, status: 'ACTIVE' },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    // Dedupe by deterministic fingerprint: recompute with no material
    // change refreshes the pending proposal instead of creating an
    // identical twin, and a rejected identical proposal is not resurrected
    // until the evidence materially changes (new fingerprint).
    const fingerprint = adaptiveProposalFingerprint({
      brandId,
      strategyId: (strategy?.id as string) ?? null,
      simulated: proposal.simulated,
      diffs: proposal.diffs,
    });
    const priorProposals = await this.prisma.adaptiveStrategyProposal.findMany({
      where: { tenantId, brandId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const fingerprintOf = (row: Row) =>
      adaptiveProposalFingerprint({
        brandId,
        strategyId: (row.strategyId as string) ?? null,
        simulated: Boolean(row.simulated),
        diffs: parseJson(row.diffsJson, []),
      });
    const pendingTwin = priorProposals.find(
      (row) => String(row.status) === 'proposed' && fingerprintOf(row) === fingerprint,
    );
    const rejectedTwin = priorProposals.find(
      (row) => String(row.status) === 'rejected' && fingerprintOf(row) === fingerprint,
    );
    let proposalRow: Row;
    let proposalState: 'created' | 'duplicate_refreshed' | 'suppressed_rejected';
    if (pendingTwin) {
      proposalRow = await this.prisma.adaptiveStrategyProposal.update({
        where: { id: pendingTwin.id },
        data: {
          summaryEn: proposal.summaryEn,
          summaryAr: proposal.summaryAr,
          diffsJson: JSON.stringify(proposal.diffs),
          evidenceJson: JSON.stringify({
            planned_actual: planned,
            arms: arms.slice(0, 10),
            fingerprint,
          }),
          confidence: proposal.confidence,
          simulated: proposal.simulated,
        },
      });
      proposalState = 'duplicate_refreshed';
    } else if (rejectedTwin) {
      proposalRow = rejectedTwin;
      proposalState = 'suppressed_rejected';
    } else {
      proposalRow = await this.prisma.adaptiveStrategyProposal.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          strategyId: strategy?.id ?? null,
          status: 'proposed',
          summaryEn: proposal.summaryEn,
          summaryAr: proposal.summaryAr,
          diffsJson: JSON.stringify(proposal.diffs),
          evidenceJson: JSON.stringify({
            planned_actual: planned,
            arms: arms.slice(0, 10),
            fingerprint,
          }),
          confidence: proposal.confidence,
          simulated: proposal.simulated,
          createdBy: userId,
        },
      });
      proposalState = 'created';
    }

    // Calendar suggestions from breakout/stale/gap/product/trend signals.
    const breakout = observations
      .filter((o) => !o.simulated && o.reward >= 0.7)
      .slice(0, 3)
      .map((o) => {
        const post = posts.find((p) => extractContentGenome(p as never).armKey === o.armKey);
        return {
          id: String(post?.id ?? ''),
          title: String(post?.titleAr ?? post?.titleEn ?? o.armKey),
          reward: o.reward,
          reach: o.reach,
        };
      })
      .filter((b) => b.id);
    const staleDrafts = posts
      .filter(
        (p) =>
          String(p.status) === 'DRAFT' &&
          Date.now() - new Date(p.createdAt as string).getTime() > 14 * DAY_MS,
      )
      .slice(0, 3)
      .map((p) => ({
        id: String(p.id),
        title: String(p.titleAr ?? p.titleEn ?? p.id),
        ageDays: Math.floor((Date.now() - new Date(p.createdAt as string).getTime()) / DAY_MS),
      }));
    const nextWeek = posts.filter((p) => {
      const at = p.scheduledAt ?? p.plannedAt;
      if (!at) return false;
      const t = new Date(at as string).getTime();
      return t >= Date.now() && t <= Date.now() + 7 * DAY_MS;
    });
    const gapDays = Math.max(
      0,
      7 -
        new Set(
          nextWeek.map((p) =>
            new Date((p.scheduledAt ?? p.plannedAt) as string).toISOString().slice(0, 10),
          ),
        ).size,
    );
    const [products, trends, adsSuggestions] = await Promise.all([
      this.prisma.brandProduct.findMany({
        where: { tenantId, brandId },
        orderBy: { lastSeenAt: 'desc' },
        take: 5,
        select: { id: true, name: true },
      }),
      this.prisma.listeningTrend.findMany({
        where: { tenantId, brandId, status: 'OK' },
        orderBy: { changePct: 'desc' },
        take: 5,
        select: { term: true, changePct: true },
      }),
      // Ads-AI promote signals feed the loop as evidence (decision stays
      // behind ads.manage in the ads flow).
      this.prisma.adAiSuggestion.findMany({
        where: { tenantId, brandId, status: 'active' },
        orderBy: { score: 'desc' },
        take: 5,
        select: { contentItemId: true, score: true },
      }),
    ]);
    const suggestions = buildCalendarSuggestions({
      breakoutPosts: breakout,
      staleDrafts,
      gapDaysNextWeek: gapDays,
      freshProducts: products.map((p) => ({ id: String(p.id), name: String(p.name) })),
      risingTrends: trends
        .filter((t) => num(t.changePct) > 0)
        .map((t) => ({ term: String(t.term), changePct: num(t.changePct) })),
    });
    let suggestionsCreated = 0;
    for (const suggestion of suggestions) {
      const existing = await this.prisma.adaptiveCalendarSuggestion.findFirst({
        where: {
          tenantId,
          brandId,
          kind: suggestion.kind,
          contentItemId: suggestion.contentItemId,
        },
        select: { id: true, status: true, titleAr: true },
      });
      // Pending twin dedupes; a dismissed identical suggestion is not
      // resurrected by recompute until its title/evidence changes.
      if (
        existing &&
        (String(existing.status) === 'proposed' ||
          (String(existing.status) === 'dismissed' &&
            String(existing.titleAr) === suggestion.titleAr))
      )
        continue;
      await this.prisma.adaptiveCalendarSuggestion.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          kind: suggestion.kind,
          status: 'proposed',
          titleEn: suggestion.titleEn,
          titleAr: suggestion.titleAr,
          evidenceJson: JSON.stringify(suggestion.evidence),
          contentItemId: suggestion.contentItemId,
          requiresAdsManage: suggestion.requiresAdsManage,
        },
      });
      suggestionsCreated += 1;
    }

    const winners = winningArms(arms, 1);
    // Brand memory is written on EVERY recompute (live defect: the success
    // toast claimed a memory record while the section stayed empty when no
    // winning arm existed yet).
    await this.prisma.brandMemoryEntry.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        kind: 'observation',
        titleEn: winners.length
          ? 'Adaptive learning recomputed with a winning combination'
          : 'Adaptive learning recomputed: collecting measured evidence',
        titleAr: winners.length
          ? 'أعيد حساب التعلم التكيفي مع تركيبة فائزة'
          : 'أعيد حساب التعلم التكيفي: جمع أدلة مقاسة',
        detailEn: `${observations.filter((o) => !o.simulated).length} real observations, ${suggestionsCreated} new suggestions, ${calibrated} predictions calibrated. Revision proposal: ${proposalState === 'created' ? 'new' : proposalState === 'duplicate_refreshed' ? 'unchanged duplicate refreshed, not recreated' : 'identical to a rejected proposal, not recreated'}.`,
        detailAr: `${observations.filter((o) => !o.simulated).length} ملاحظة حقيقية، ${suggestionsCreated} اقتراح جديد، ${calibrated} توقع عُيّر. اقتراح المراجعة: ${proposalState === 'created' ? 'جديد' : proposalState === 'duplicate_refreshed' ? 'مكرر بلا تغير جوهري، حُدّث ولم يُنشأ من جديد' : 'مطابق لاقتراح مرفوض، لم يُعد إنشاؤه'}.`,
        evidenceJson: JSON.stringify({ proposal_id: proposalRow.id, proposal_state: proposalState, fingerprint }),
        sourceType: 'adaptive_recompute',
        sourceId: String(proposalRow.id),
        createdBy: userId,
      },
    });
    if (winners.length) {
      await this.prisma.brandMemoryEntry.create({
        data: {
          id: newId(),
          tenantId,
          brandId,
          kind: 'observation',
          titleEn: `Winning combination: ${winners[0]!.armKey}`,
          titleAr: `التركيبة الفائزة: ${winners[0]!.armKey}`,
          detailEn: `Mean reward ${winners[0]!.meanReward} over ${winners[0]!.realSamples} real posts (confidence ${winners[0]!.confidence}).`,
          detailAr: `مكافأة متوسطة ${winners[0]!.meanReward} عبر ${winners[0]!.realSamples} منشور حقيقي (ثقة ${winners[0]!.confidence}).`,
          evidenceJson: JSON.stringify({
            arm_key: winners[0]!.armKey,
            ads_ai_signals: adsSuggestions.length,
          }),
          sourceType: 'adaptive_recompute',
          sourceId: String(proposalRow.id),
          createdBy: userId,
        },
      });
    }

    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'adaptive_strategy.recompute',
      targetType: 'brand',
      targetId: brandId,
    });
    return {
      data: {
        proposal: this.proposalView(proposalRow),
        proposal_state: proposalState,
        suggestions_created: suggestionsCreated,
        calibrated_predictions: calibrated,
        observations: observations.length,
        real_observations: observations.filter((o) => !o.simulated).length,
        simulated: planned.simulated,
      },
    };
  }

  /** Decide a revision proposal (approve/reject) with human confirmation. */
  async decideProposal(
    tenantId: string,
    userId: string,
    brandId: string,
    proposalId: string,
    body: Record<string, unknown>,
    capabilities: string[],
  ) {
    await this.brand(tenantId, brandId);
    const decision = String(body.decision ?? '');
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new DomainError(
        'VALIDATION_FAILED',
        'decision must be approved|rejected',
        400,
        'errors.validation',
      );
    }
    const action: AdaptiveAction = decision === 'approved' ? 'approve_revision' : 'reject_revision';
    const verdict = adaptiveActionVerdict({
      action,
      capabilities,
      humanConfirmed: body.confirm === true,
    });
    if (!verdict.allowed) {
      throw new DomainError('PERMISSION_DENIED', verdict.messageEn, 403, 'errors.permission');
    }
    const proposal = await this.prisma.adaptiveStrategyProposal.findFirst({
      where: { id: proposalId, tenantId, brandId },
    });
    if (!proposal) throw notFound('Proposal');
    if (String(proposal.status) !== 'proposed') {
      throw new DomainError('CONFLICT_STATE', 'Proposal already decided', 409, 'errors.conflict');
    }
    const updated = await this.prisma.adaptiveStrategyProposal.update({
      where: { id: proposal.id },
      data: {
        status: decision,
        decidedBy: userId,
        decidedAt: new Date(),
        decisionNote: typeof body.note === 'string' ? body.note.slice(0, 500) : null,
      },
    });
    await this.prisma.brandMemoryEntry.create({
      data: {
        id: newId(),
        tenantId,
        brandId,
        kind: 'decision',
        titleEn: `Strategy revision ${decision}`,
        titleAr:
          decision === 'approved' ? 'اعتُمدت مراجعة الاستراتيجية' : 'رُفضت مراجعة الاستراتيجية',
        detailEn: String(proposal.summaryEn),
        detailAr: String(proposal.summaryAr),
        evidenceJson: JSON.stringify({
          proposal_id: proposal.id,
          diffs: parseJson(proposal.diffsJson, []),
        }),
        sourceType: 'adaptive_proposal',
        sourceId: String(proposal.id),
        createdBy: userId,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: `adaptive_strategy.proposal_${decision}`,
      targetType: 'adaptive_strategy_proposal',
      targetId: String(proposal.id),
    });
    return { data: this.proposalView(updated) };
  }

  /** Decide a calendar suggestion. Accepting a promotion suggestion only
   * records intent; creating the promotion stays in the ads flow. */
  async decideSuggestion(
    tenantId: string,
    userId: string,
    brandId: string,
    suggestionId: string,
    body: Record<string, unknown>,
    capabilities: string[],
  ) {
    await this.brand(tenantId, brandId);
    const decision = String(body.decision ?? '');
    if (decision !== 'accepted' && decision !== 'dismissed') {
      throw new DomainError(
        'VALIDATION_FAILED',
        'decision must be accepted|dismissed',
        400,
        'errors.validation',
      );
    }
    const suggestion = await this.prisma.adaptiveCalendarSuggestion.findFirst({
      where: { id: suggestionId, tenantId, brandId },
    });
    if (!suggestion) throw notFound('Suggestion');
    const action: AdaptiveAction =
      decision === 'accepted' && suggestion.requiresAdsManage
        ? 'promote_post'
        : decision === 'accepted'
          ? 'accept_calendar_suggestion'
          : 'dismiss_calendar_suggestion';
    const verdict = adaptiveActionVerdict({
      action,
      capabilities,
      humanConfirmed: body.confirm === true,
    });
    if (!verdict.allowed) {
      throw new DomainError('PERMISSION_DENIED', verdict.messageEn, 403, 'errors.permission');
    }
    if (String(suggestion.status) !== 'proposed') {
      throw new DomainError('CONFLICT_STATE', 'Suggestion already decided', 409, 'errors.conflict');
    }
    const updated = await this.prisma.adaptiveCalendarSuggestion.update({
      where: { id: suggestion.id },
      data: { status: decision, decidedBy: userId, decidedAt: new Date() },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: `adaptive_strategy.suggestion_${decision}`,
      targetType: 'adaptive_calendar_suggestion',
      targetId: String(suggestion.id),
    });
    return {
      data: {
        ...this.suggestionView(updated),
        // Honest next step: promotion itself is created in Ads, paused,
        // behind approval and budget caps — never from here automatically.
        next_step:
          decision === 'accepted' && suggestion.requiresAdsManage
            ? 'create_promotion_in_ads'
            : null,
      },
    };
  }

  /** Pre-publish prediction for one post, persisted for later calibration. */
  async predict(tenantId: string, userId: string, brandId: string, contentItemId: string) {
    await this.brand(tenantId, brandId);
    const post = await this.prisma.contentItem.findFirst({
      where: { id: contentItemId, tenantId, brandId },
    });
    if (!post) throw notFound('Content item');
    const { observations, snapshots } = await this.observations(tenantId, brandId);
    const arms = learnArms(observations);
    const genome = extractContentGenome(post as never);
    const reaches = snapshots
      .map((s) => num(s.reach))
      .filter((r) => r > 0)
      .sort((a, b) => a - b);
    const medianReach = reaches.length ? reaches[Math.floor(reaches.length / 2)]! : null;
    const past = await this.prisma.contentPrediction.findMany({
      where: { tenantId, brandId },
      take: 100,
      select: { score: true, actualReward: true, simulatedBasis: true },
    });
    const factor = calibrationFactor(
      past
        .filter((p) => p.actualReward !== null && p.actualReward !== undefined)
        .map((p) => ({
          predictedScore: num(p.score),
          actualReward: num(p.actualReward),
          simulated: Boolean(p.simulatedBasis),
        })),
    );
    const prediction = predictPost({ genome, arms, medianReach, calibrationFactor: factor });
    const row = await this.prisma.contentPrediction.upsert({
      where: { tenantId_contentItemId: { tenantId, contentItemId } },
      create: {
        id: newId(),
        tenantId,
        brandId,
        contentItemId,
        armKey: genome.armKey,
        score: prediction.score,
        expectedReach: prediction.expectedReach,
        expectedEngagement: prediction.expectedEngagement,
        confidence: prediction.confidence,
        reasonsJson: JSON.stringify({
          reasons: prediction.reasons,
          improvement: prediction.improvement,
          genome,
          calibration_factor: factor,
        }),
        simulatedBasis: prediction.simulatedBasis,
        createdBy: userId,
      },
      update: {
        armKey: genome.armKey,
        score: prediction.score,
        expectedReach: prediction.expectedReach,
        expectedEngagement: prediction.expectedEngagement,
        confidence: prediction.confidence,
        reasonsJson: JSON.stringify({
          reasons: prediction.reasons,
          improvement: prediction.improvement,
          genome,
          calibration_factor: factor,
        }),
        simulatedBasis: prediction.simulatedBasis,
      },
    });
    await this.audit({
      tenantId,
      actorUserId: userId,
      action: 'adaptive_strategy.predict',
      targetType: 'content_item',
      targetId: contentItemId,
    });
    return {
      data: {
        id: row.id,
        content_item_id: contentItemId,
        genome,
        score: prediction.score,
        expected_reach: prediction.expectedReach,
        expected_engagement: prediction.expectedEngagement,
        confidence: prediction.confidence,
        reasons: prediction.reasons,
        improvement: prediction.improvement,
        simulated_basis: prediction.simulatedBasis,
        calibration_factor: factor,
      },
    };
  }
}
