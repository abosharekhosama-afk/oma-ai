/**
 * Adaptive (self-adjusting) strategy — deterministic learning loop.
 *
 * Written in-house for OMA. The bandit design is inspired by the published
 * contextual-bandit approach of Vowpal Wabbit (BSD-3-Clause), MABWiser
 * (Apache-2.0) and contextualbandits (BSD-2-Clause); no third-party code is
 * copied, and no AGPL code (Postiz/Mixpost) or GrowthBook enterprise code is
 * used. See docs/THIRD_PARTY_NOTICES.md.
 *
 * Invariants enforced here:
 * - Learning only ever produces proposals. Nothing publishes, spends,
 *   resumes delivery, or raises a budget by itself.
 * - Promotion actions require an explicit human with `ads.manage`.
 * - Simulated/demo observations never raise confidence and are labelled.
 * - Every recommendation carries its evidence (samples, reward, confidence)
 *   so a human can judge it before approving.
 */

// ---------------------------------------------------------------------------
// Content genome
// ---------------------------------------------------------------------------

export type ContentGenome = {
  /** Strategy pillar key or dominant topic label. */
  topic: string;
  /** Hook/angle type (question, offer, story, ...). */
  angle: string;
  /** Content format (post, reel, story, carousel, video, ...). */
  format: string;
  /** Caption length bucket. */
  length: 'short' | 'medium' | 'long';
  /** Publish hour bucket in the brand timezone. */
  timeBucket: 'morning' | 'midday' | 'evening' | 'night' | 'unscheduled';
  /** Channel/platform key. */
  platform: string;
  /** Call-to-action type. */
  cta: string;
  /** Media kind attached. */
  media: 'none' | 'image' | 'video' | 'multiple';
  /** Deterministic arm key: the combination the bandit learns over. */
  armKey: string;
};

export type GenomeSourcePost = {
  titleEn?: string | null;
  titleAr?: string | null;
  captionEn?: string | null;
  captionAr?: string | null;
  contentType?: string | null;
  channel?: string | null;
  hookType?: string | null;
  ctaType?: string | null;
  pillarKey?: string | null;
  targetKeyword?: string | null;
  labels?: string[] | null;
  mediaAssetIds?: string[] | null;
  previewAssetUrl?: string | null;
  plannedAt?: Date | string | null;
  scheduledAt?: Date | string | null;
  publishedAt?: Date | string | null;
};

const ANGLE_PATTERNS: Array<[string, RegExp]> = [
  ['question', /[؟?]\s*$|هل |ما رأيك|what do you|which one/i],
  ['offer', /خصم|عرض|تخفيض|مجاني|discount|offer|sale|free\b/i],
  ['social_proof', /عميل|زبون|تقييم|شهادة|review|testimonial|rated/i],
  ['problem_solution', /مشكلة|حل |تعاني|problem|solution|struggle/i],
  ['story', /قصة|رحلة|بدأنا|story|journey|behind the scenes/i],
  ['educational', /كيف|نصيحة|خطوات|دليل|how to|tips|guide|steps/i],
  ['announcement', /جديد|إطلاق|وصل|new\b|launch|introducing/i],
];

const CTA_PATTERNS: Array<[string, RegExp]> = [
  ['shop', /تسوق|اشتر|اطلب الآن|shop|buy now|order now/i],
  ['message', /راسلنا|واتساب|رسالة|message us|whatsapp|dm us/i],
  ['book', /احجز|موعد|book|reserve|appointment/i],
  ['comment', /علّق|علق|شاركنا رأيك|comment|tell us/i],
  ['share', /شارك|أرسل لصديق|share|send to/i],
  ['visit', /زورونا|تفضل|visit us|come by/i],
  ['learn', /اعرف أكثر|اقرأ|learn more|read more/i],
];

function captionOf(post: GenomeSourcePost): string {
  return [post.captionAr, post.captionEn, post.titleAr, post.titleEn]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(' ')
    .trim();
}

function lengthBucket(text: string): ContentGenome['length'] {
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words <= 25) return 'short';
  if (words <= 80) return 'medium';
  return 'long';
}

function timeBucketOf(post: GenomeSourcePost): ContentGenome['timeBucket'] {
  const raw = post.publishedAt ?? post.scheduledAt ?? post.plannedAt;
  if (!raw) return 'unscheduled';
  const date = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(date.getTime())) return 'unscheduled';
  const hour = date.getUTCHours();
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 16) return 'midday';
  if (hour >= 16 && hour < 22) return 'evening';
  return 'night';
}

function mediaOf(post: GenomeSourcePost): ContentGenome['media'] {
  const count = post.mediaAssetIds?.length ?? 0;
  const type = (post.contentType ?? '').toLowerCase();
  if (count > 1) return 'multiple';
  if (type.includes('video') || type.includes('reel')) return 'video';
  if (count === 1 || post.previewAssetUrl) return 'image';
  return 'none';
}

function normKey(value: string | null | undefined, fallback: string): string {
  const cleaned = (value ?? '').trim().toLowerCase().replace(/\s+/g, '_').slice(0, 64);
  return cleaned || fallback;
}

/** Deterministic genome extraction: same post always yields the same genome. */
export function extractContentGenome(post: GenomeSourcePost): ContentGenome {
  const text = captionOf(post);
  const angle =
    normKey(post.hookType, '') ||
    ANGLE_PATTERNS.find(([, re]) => re.test(text))?.[0] ||
    'direct_benefit';
  const cta =
    normKey(post.ctaType, '') || CTA_PATTERNS.find(([, re]) => re.test(text))?.[0] || 'none';
  const topic = normKey(post.pillarKey ?? post.targetKeyword ?? post.labels?.[0], 'general');
  const format = normKey(post.contentType, 'post');
  const platform = normKey(post.channel, 'unknown');
  const length = lengthBucket(text);
  const timeBucket = timeBucketOf(post);
  const media = mediaOf(post);
  const armKey = [topic, angle, format, platform, timeBucket].join('|');
  return { topic, angle, format, length, timeBucket, platform, cta, media, armKey };
}

// ---------------------------------------------------------------------------
// Reward + bandit learning (UCB with deterministic exploration)
// ---------------------------------------------------------------------------

export type GenomeObservation = {
  armKey: string;
  genome: ContentGenome;
  /** 0..1 normalised reward (engagement/reach/conversion blend). */
  reward: number;
  reach: number;
  engagement: number;
  /** demo/simulated rows are labelled and never raise confidence. */
  simulated: boolean;
  observedAt: string;
};

export type ArmStats = {
  armKey: string;
  genome: ContentGenome;
  samples: number;
  realSamples: number;
  simulatedSamples: number;
  meanReward: number;
  totalReach: number;
  totalEngagement: number;
  /** UCB score: mean + exploration bonus. */
  ucb: number;
  /** 0..1 confidence from real samples only. */
  confidence: number;
  /** True once real samples reach the minimum for a recommendation. */
  eligible: boolean;
};

export const ADAPTIVE_MIN_REAL_SAMPLES = 3;
export const ADAPTIVE_EXPLORATION = 0.35;

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

export function confidenceFromRealSamples(realSamples: number): number {
  if (realSamples <= 0) return 0;
  // Saturating curve: 3 samples ≈ 0.43, 10 ≈ 0.71, 30 ≈ 0.88.
  return round4(realSamples / (realSamples + 4));
}

/**
 * Aggregate observations into per-arm statistics with a UCB exploration
 * bonus. Simulated observations count toward the displayed mean (labelled)
 * but never toward eligibility or confidence.
 */
export function learnArms(
  observations: GenomeObservation[],
  opts: { minRealSamples?: number; exploration?: number } = {},
): ArmStats[] {
  const minReal = opts.minRealSamples ?? ADAPTIVE_MIN_REAL_SAMPLES;
  const exploration = opts.exploration ?? ADAPTIVE_EXPLORATION;
  const byArm = new Map<string, GenomeObservation[]>();
  for (const obs of observations) {
    const list = byArm.get(obs.armKey) ?? [];
    list.push(obs);
    byArm.set(obs.armKey, list);
  }
  const totalReal = observations.filter((o) => !o.simulated).length;
  const arms: ArmStats[] = [];
  for (const [armKey, list] of byArm) {
    const real = list.filter((o) => !o.simulated);
    const rewardPool = real.length ? real : list;
    const mean = rewardPool.reduce((s, o) => s + o.reward, 0) / rewardPool.length;
    const bonus =
      real.length > 0 && totalReal > 1
        ? exploration * Math.sqrt(Math.log(totalReal) / real.length)
        : exploration;
    arms.push({
      armKey,
      genome: list[0]!.genome,
      samples: list.length,
      realSamples: real.length,
      simulatedSamples: list.length - real.length,
      meanReward: round4(mean),
      totalReach: list.reduce((s, o) => s + o.reach, 0),
      totalEngagement: list.reduce((s, o) => s + o.engagement, 0),
      ucb: round4(mean + bonus),
      confidence: confidenceFromRealSamples(real.length),
      eligible: real.length >= minReal,
    });
  }
  return arms.sort((a, b) => b.ucb - a.ucb || b.meanReward - a.meanReward);
}

/** Winning eligible arms, best first. Empty until enough real evidence. */
export function winningArms(arms: ArmStats[], limit = 5): ArmStats[] {
  return arms.filter((a) => a.eligible).slice(0, limit);
}

/**
 * Normalised reward from raw post metrics. Engagement rate dominates,
 * reach adds a bounded spread term, shares/comments weigh more than likes
 * because they drive distribution.
 */
export function rewardFromMetrics(input: {
  reach: number;
  impressions?: number;
  likes: number;
  comments: number;
  shares: number;
  clicks?: number;
  conversions?: number;
}): number {
  const base = Math.max(input.reach, input.impressions ?? 0, 1);
  const weighted =
    input.likes +
    input.comments * 3 +
    input.shares * 4 +
    (input.clicks ?? 0) * 2 +
    (input.conversions ?? 0) * 10;
  const rate = weighted / base;
  const spread = Math.min(1, Math.log10(base + 1) / 5); // 100k reach → 1
  return round4(Math.min(1, rate * 4) * 0.75 + spread * 0.25);
}

// ---------------------------------------------------------------------------
// Planned vs actual → strategy revision proposal
// ---------------------------------------------------------------------------

export type PlannedActual = {
  plannedPosts: number;
  publishedPosts: number;
  plannedReach: number | null;
  actualReach: number;
  actualEngagement: number;
  promotedPosts: number;
  adSpend: number;
  adConversions: number;
  simulated: boolean;
};

export type StrategyDiff = {
  code: string;
  /** Human-readable change, both languages. */
  changeEn: string;
  changeAr: string;
  /** Numeric evidence behind the change. */
  evidence: Record<string, number | string>;
};

export type StrategyRevisionProposal = {
  summaryEn: string;
  summaryAr: string;
  diffs: StrategyDiff[];
  confidence: number;
  simulated: boolean;
  /** Always true: a human must approve before anything changes. */
  requiresHumanApproval: true;
};

export function proposeStrategyRevision(input: {
  planned: PlannedActual;
  arms: ArmStats[];
  currentMix: Record<string, number>; // format → share 0..1 currently planned
}): StrategyRevisionProposal {
  const { planned, arms } = input;
  const diffs: StrategyDiff[] = [];
  const winners = winningArms(arms, 3);
  const losers = arms
    .filter((a) => a.eligible)
    .slice(-2)
    .filter((a) => !winners.some((w) => w.armKey === a.armKey));

  for (const winner of winners) {
    const currentShare = input.currentMix[winner.genome.format] ?? 0;
    diffs.push({
      code: 'increase_winning_format',
      changeEn: `Increase ${winner.genome.format} (${winner.genome.angle}, ${winner.genome.platform}, ${winner.genome.timeBucket}) in the mix`,
      changeAr: `زيادة ${winner.genome.format} (${winner.genome.angle}، ${winner.genome.platform}، ${winner.genome.timeBucket}) في المزيج`,
      evidence: {
        mean_reward: winner.meanReward,
        real_samples: winner.realSamples,
        confidence: winner.confidence,
        current_format_share: round4(currentShare),
        total_reach: winner.totalReach,
      },
    });
  }
  for (const loser of losers) {
    diffs.push({
      code: 'reduce_weak_format',
      changeEn: `Reduce ${loser.genome.format} (${loser.genome.angle}, ${loser.genome.platform}) — weakest measured combination`,
      changeAr: `تقليل ${loser.genome.format} (${loser.genome.angle}، ${loser.genome.platform}) — أضعف تركيبة مقاسة`,
      evidence: {
        mean_reward: loser.meanReward,
        real_samples: loser.realSamples,
        confidence: loser.confidence,
      },
    });
  }
  if (planned.plannedPosts > 0 && planned.publishedPosts < planned.plannedPosts * 0.7) {
    diffs.push({
      code: 'cadence_gap',
      changeEn:
        'Publishing fell behind plan; lower cadence or add production capacity before raising targets',
      changeAr: 'النشر تأخر عن الخطة؛ خفض الإيقاع أو زد طاقة الإنتاج قبل رفع الأهداف',
      evidence: { planned_posts: planned.plannedPosts, published_posts: planned.publishedPosts },
    });
  }
  if (planned.plannedReach && planned.actualReach > planned.plannedReach * 1.3) {
    diffs.push({
      code: 'raise_reach_target',
      changeEn: 'Reach beat plan by over 30%; raise the next reach target',
      changeAr: 'الوصول تجاوز الخطة بأكثر من 30٪؛ ارفع هدف الوصول التالي',
      evidence: { planned_reach: planned.plannedReach, actual_reach: planned.actualReach },
    });
  }
  if (planned.adSpend > 0 && planned.adConversions === 0) {
    diffs.push({
      code: 'paid_no_conversion',
      changeEn:
        'Paid spend produced no recorded conversions; add conversion tracking (pixel) or shift objective before more spend',
      changeAr:
        'الصرف المدفوع بلا تحويلات مسجلة؛ أضف تتبع تحويلات (بكسل) أو غيّر الهدف قبل صرف إضافي',
      evidence: { ad_spend: planned.adSpend, ad_conversions: 0 },
    });
  }

  const realSamples = arms.reduce((s, a) => s + a.realSamples, 0);
  const confidence = planned.simulated ? 0 : confidenceFromRealSamples(realSamples);
  const hasEvidence = diffs.length > 0;
  return {
    summaryEn: hasEvidence
      ? `Adaptive revision from ${realSamples} real post observations: ${diffs.length} evidence-based change(s) proposed for human approval.`
      : 'Not enough real evidence yet to propose a strategy change. Keep publishing and measuring.',
    summaryAr: hasEvidence
      ? `مراجعة تكيفية من ${realSamples} ملاحظة منشور حقيقية: ${diffs.length} تغيير مبني على أدلة بانتظار موافقة بشرية.`
      : 'لا أدلة حقيقية كافية بعد لاقتراح تغيير استراتيجية. تابع النشر والقياس.',
    diffs,
    confidence,
    simulated: planned.simulated,
    requiresHumanApproval: true,
  };
}

// ---------------------------------------------------------------------------
// Pre-publish prediction + calibration
// ---------------------------------------------------------------------------

export type PostPrediction = {
  /** 0..100 expected performance score. */
  score: number;
  expectedReach: number | null;
  expectedEngagement: number | null;
  confidence: number;
  reasons: Array<{ code: string; en: string; ar: string }>;
  /** The single most impactful improvement, when one exists. */
  improvement: { code: string; en: string; ar: string } | null;
  simulatedBasis: boolean;
};

export function predictPost(input: {
  genome: ContentGenome;
  arms: ArmStats[];
  medianReach: number | null;
  calibrationFactor: number; // learned from past prediction error, ~1 = accurate
}): PostPrediction {
  const { genome, arms } = input;
  const exact = arms.find((a) => a.armKey === genome.armKey);
  const sameFormat = arms.filter((a) => a.genome.format === genome.format && a.eligible);
  const pool = exact?.eligible ? [exact] : sameFormat;
  const reasons: PostPrediction['reasons'] = [];
  let baseReward = 0.35;
  let confidence = 0.1;
  let simulatedBasis = false;

  if (pool.length) {
    const weight = pool.reduce((s, a) => s + Math.max(a.realSamples, 1), 0);
    baseReward = pool.reduce((s, a) => s + a.meanReward * Math.max(a.realSamples, 1), 0) / weight;
    confidence = Math.max(...pool.map((a) => a.confidence));
    simulatedBasis = pool.every((a) => a.realSamples === 0);
    reasons.push({
      code: exact?.eligible ? 'exact_combination_history' : 'format_history',
      en: exact?.eligible
        ? `This exact combination averaged reward ${exact.meanReward} over ${exact.realSamples} real posts`
        : `Similar ${genome.format} posts averaged reward ${round4(baseReward)}`,
      ar: exact?.eligible
        ? `هذه التركيبة نفسها حققت مكافأة متوسطة ${exact.meanReward} عبر ${exact.realSamples} منشور حقيقي`
        : `منشورات ${genome.format} مشابهة حققت مكافأة متوسطة ${round4(baseReward)}`,
    });
  } else {
    reasons.push({
      code: 'no_history',
      en: 'No measured history for this combination yet; prediction is a low-confidence baseline',
      ar: 'لا تاريخ مقاس لهذه التركيبة بعد؛ التوقع خط أساس بثقة منخفضة',
    });
  }

  const factor = Math.min(2, Math.max(0.25, input.calibrationFactor || 1));
  const score = Math.round(Math.min(100, Math.max(0, baseReward * factor * 100)));
  const expectedReach =
    input.medianReach !== null
      ? Math.round(input.medianReach * (0.4 + baseReward * 1.6) * factor)
      : null;
  const expectedEngagement =
    expectedReach !== null ? Math.round(expectedReach * Math.min(0.25, baseReward * 0.12)) : null;

  const best = winningArms(arms, 1)[0];
  let improvement: PostPrediction['improvement'] = null;
  if (genome.media === 'none') {
    improvement = {
      code: 'add_media',
      en: 'Add an image or video — media-less posts underperform measured combinations',
      ar: 'أضف صورة أو فيديو — المنشورات بلا وسائط أضعف من التركيبات المقاسة',
    };
  } else if (genome.cta === 'none') {
    improvement = {
      code: 'add_cta',
      en: 'Add one clear call to action',
      ar: 'أضف دعوة إجراء واحدة واضحة',
    };
  } else if (
    best &&
    best.genome.timeBucket !== genome.timeBucket &&
    genome.timeBucket !== 'unscheduled'
  ) {
    improvement = {
      code: 'change_time',
      en: `Move publishing to ${best.genome.timeBucket} — the winning time bucket for this brand`,
      ar: `انقل النشر إلى ${best.genome.timeBucket} — الوقت الفائز لهذه العلامة`,
    };
  } else if (best && best.genome.angle !== genome.angle) {
    improvement = {
      code: 'change_angle',
      en: `Try the ${best.genome.angle} angle — strongest measured angle for this brand`,
      ar: `جرّب زاوية ${best.genome.angle} — أقوى زاوية مقاسة لهذه العلامة`,
    };
  }

  return {
    score,
    expectedReach,
    expectedEngagement,
    confidence: simulatedBasis ? 0 : confidence,
    reasons,
    improvement,
    simulatedBasis,
  };
}

/**
 * Calibration: compare past predictions with outcomes and return a bounded
 * correction factor. Over-prediction shrinks future scores and vice versa.
 */
export function calibrationFactor(
  history: Array<{ predictedScore: number; actualReward: number; simulated: boolean }>,
): number {
  const real = history.filter((h) => !h.simulated && h.predictedScore > 0);
  if (real.length < 3) return 1;
  const ratios = real.map((h) => (h.actualReward * 100) / h.predictedScore);
  const sorted = [...ratios].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return round4(Math.min(1.6, Math.max(0.5, median)));
}

// ---------------------------------------------------------------------------
// Adaptive calendar suggestions
// ---------------------------------------------------------------------------

export type CalendarSuggestionKind =
  'promote_breakout' | 'follow_up_series' | 'replace_stale' | 'fill_gap_product' | 'ride_trend';

export type CalendarSuggestion = {
  kind: CalendarSuggestionKind;
  titleEn: string;
  titleAr: string;
  evidence: Record<string, number | string>;
  contentItemId: string | null;
  /** Promotion suggestions need ads.manage + explicit approval. */
  requiresAdsManage: boolean;
  requiresHumanApproval: true;
};

export function buildCalendarSuggestions(input: {
  breakoutPosts: Array<{ id: string; title: string; reward: number; reach: number }>;
  staleDrafts: Array<{ id: string; title: string; ageDays: number }>;
  gapDaysNextWeek: number;
  freshProducts: Array<{ id: string; name: string }>;
  risingTrends: Array<{ term: string; changePct: number }>;
}): CalendarSuggestion[] {
  const out: CalendarSuggestion[] = [];
  for (const post of input.breakoutPosts.slice(0, 3)) {
    out.push({
      kind: 'promote_breakout',
      titleEn: `Promote breakout post “${post.title}” while momentum lasts`,
      titleAr: `روّج المنشور المنفجر «${post.title}» أثناء الزخم`,
      evidence: { reward: post.reward, reach: post.reach },
      contentItemId: post.id,
      requiresAdsManage: true,
      requiresHumanApproval: true,
    });
    out.push({
      kind: 'follow_up_series',
      titleEn: `Follow “${post.title}” with a series post on the same angle`,
      titleAr: `تابع «${post.title}» بمنشور سلسلة بنفس الزاوية`,
      evidence: { reward: post.reward },
      contentItemId: post.id,
      requiresAdsManage: false,
      requiresHumanApproval: true,
    });
  }
  for (const draft of input.staleDrafts.slice(0, 3)) {
    out.push({
      kind: 'replace_stale',
      titleEn: `Replace stale draft “${draft.title}” (${draft.ageDays}d) with a winning combination`,
      titleAr: `استبدل المسودة الراكدة «${draft.title}» (${draft.ageDays} يوم) بتركيبة فائزة`,
      evidence: { age_days: draft.ageDays },
      contentItemId: draft.id,
      requiresAdsManage: false,
      requiresHumanApproval: true,
    });
  }
  if (input.gapDaysNextWeek > 0) {
    for (const product of input.freshProducts.slice(0, Math.min(3, input.gapDaysNextWeek))) {
      out.push({
        kind: 'fill_gap_product',
        titleEn: `Fill a calendar gap with scanned product “${product.name}”`,
        titleAr: `املأ فجوة تقويم بمنتج ممسوح «${product.name}»`,
        evidence: { gap_days: input.gapDaysNextWeek, product_id: product.id },
        contentItemId: null,
        requiresAdsManage: false,
        requiresHumanApproval: true,
      });
    }
  }
  for (const trend of input.risingTrends.slice(0, 3)) {
    out.push({
      kind: 'ride_trend',
      titleEn: `Listening trend “${trend.term}” is rising (${trend.changePct}%); prepare timely content`,
      titleAr: `ترند الاستماع «${trend.term}» صاعد (${trend.changePct}٪)؛ جهّز محتوى في وقته`,
      evidence: { term: trend.term, change_pct: trend.changePct },
      contentItemId: null,
      requiresAdsManage: false,
      requiresHumanApproval: true,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Safety gate
// ---------------------------------------------------------------------------

export type AdaptiveAction =
  | 'approve_revision'
  | 'reject_revision'
  | 'accept_calendar_suggestion'
  | 'dismiss_calendar_suggestion'
  | 'promote_post'
  | 'auto_publish'
  | 'auto_spend'
  | 'resume_campaign'
  | 'increase_budget';

export type AdaptiveActionVerdict =
  { allowed: true } | { allowed: false; code: string; messageEn: string; messageAr: string };

const NEVER_ALLOWED: AdaptiveAction[] = [
  'auto_publish',
  'auto_spend',
  'resume_campaign',
  'increase_budget',
];

/**
 * Hard safety gate for the learning loop. Automatic publishing/spending and
 * budget increases are impossible through this feature; promotion requires
 * the separate ads.manage capability and an explicit human confirmation.
 */
export function adaptiveActionVerdict(input: {
  action: AdaptiveAction;
  capabilities: string[];
  humanConfirmed: boolean;
}): AdaptiveActionVerdict {
  if (NEVER_ALLOWED.includes(input.action)) {
    return {
      allowed: false,
      code: 'ADAPTIVE_ACTION_FORBIDDEN',
      messageEn:
        'The adaptive strategy never publishes, spends, resumes, or raises budgets automatically.',
      messageAr:
        'الاستراتيجية التكيفية لا تنشر ولا تصرف ولا تستأنف ولا ترفع ميزانية تلقائياً أبداً.',
    };
  }
  if (!input.humanConfirmed) {
    return {
      allowed: false,
      code: 'HUMAN_CONFIRMATION_REQUIRED',
      messageEn: 'Explicit human confirmation is required.',
      messageAr: 'يلزم تأكيد بشري صريح.',
    };
  }
  if (input.action === 'promote_post' && !input.capabilities.includes('ads.manage')) {
    return {
      allowed: false,
      code: 'ADS_MANAGE_REQUIRED',
      messageEn: 'Promotion requires the separate ads.manage capability.',
      messageAr: 'الترويج يحتاج صلاحية ads.manage المنفصلة.',
    };
  }
  if (
    (input.action === 'approve_revision' || input.action === 'reject_revision') &&
    !input.capabilities.some((c) => c === 'strategy.approve' || c === 'tenant.manage')
  ) {
    return {
      allowed: false,
      code: 'STRATEGY_APPROVE_REQUIRED',
      messageEn: 'Approving a strategy revision requires strategy.approve.',
      messageAr: 'اعتماد مراجعة الاستراتيجية يحتاج صلاحية strategy.approve.',
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Proposal dedupe fingerprint
// ---------------------------------------------------------------------------

function bucketEvidenceValue(value: number | string): string {
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  // Small ratios/scores: 0.05 steps so metric drift is not a new proposal.
  if (abs < 2) return (Math.round(value / 0.05) * 0.05).toFixed(2);
  // Counts stay exact while small (planned 5 -> 6 is material), then coarsen.
  if (abs < 20) return String(Math.round(value));
  if (abs < 1000) return String(Math.round(value / 5) * 5);
  return String(Math.round(value / 100) * 100);
}

/**
 * Deterministic fingerprint of a revision proposal: brand + strategy +
 * simulated flag + each diff's code, change identity and bucketed material
 * evidence. Recompute with no material change yields the same fingerprint,
 * so the service refreshes the pending proposal instead of duplicating it
 * (live defect 2026-12-23: two identical proposals after one recompute).
 */
export function adaptiveProposalFingerprint(input: {
  brandId: string;
  strategyId?: string | null;
  simulated?: boolean;
  diffs: Array<{ code?: unknown; changeEn?: unknown; evidence?: Record<string, unknown> }>;
}): string {
  const diffPart = [...input.diffs]
    .map((d) => {
      const evidence = d.evidence ?? {};
      const ev = Object.keys(evidence)
        .sort()
        .map((k) => `${k}=${bucketEvidenceValue(evidence[k] as number | string)}`)
        .join(',');
      return `${String(d.code ?? '')}|${String(d.changeEn ?? '').trim().toLowerCase()}|${ev}`;
    })
    .sort()
    .join(';');
  const raw = `${input.brandId}|${input.strategyId ?? ''}|${input.simulated ? 'sim' : 'real'}|${diffPart}`;
  // FNV-1a 64-bit-ish (two 32-bit lanes) — stable across runs/platforms.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `apf_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Display dedupe for pre-existing duplicates: pending proposals sharing a
 * fingerprint collapse to the newest (human decides on that one); decided
 * rows are history and always kept. Nothing is deleted.
 */
export function dedupePendingProposals<T extends { status?: unknown; createdAt?: unknown }>(
  rows: T[],
  fingerprintOf: (row: T) => string,
): T[] {
  const newestPending = new Map<string, T>();
  for (const row of rows) {
    if (String(row.status) !== 'proposed') continue;
    const fp = fingerprintOf(row);
    const current = newestPending.get(fp);
    const t = new Date(row.createdAt as string).getTime() || 0;
    const ct = current ? new Date(current.createdAt as string).getTime() || 0 : -1;
    if (!current || t >= ct) newestPending.set(fp, row);
  }
  const keep = new Set(newestPending.values());
  return rows.filter((r) => String(r.status) !== 'proposed' || keep.has(r));
}
