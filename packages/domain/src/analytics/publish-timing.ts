/**
 * Publish & promotion timing intelligence — deterministic, approval-only.
 *
 * Learns when a brand's audience is actually active from measured post
 * performance (per brand/platform, in the brand/audience timezone), then
 * proposes publish windows, queue order, recycling, fatigue balance,
 * promotion timing and small timing experiments. Nothing here publishes,
 * spends, resumes or raises a budget: every output is a proposal a human
 * approves. Simulated/demo observations are labelled and never raise
 * confidence. Promotion proposals additionally require ads.manage.
 */

export const TIMING_MIN_REAL_SAMPLES = 3;
export const TIMING_DEAD_SCORE = 35;

export type TimingObservation = {
  publishedAt: string;
  platform: string;
  /** 0..1 measured reward (reach/engagement based). */
  reward: number;
  reach: number;
  engagement: number;
  simulated: boolean;
  /** Content-quality baseline 0..1, to separate time effect from content. */
  contentScore?: number;
};

export type HeatCell = {
  dayOfWeek: number; // 0 Sunday .. 6 Saturday, audience-local
  hour: number; // 0..23 audience-local
  platform: string;
  score: number; // 0..100
  realSamples: number;
  simulatedSamples: number;
  confidence: number; // 0..1, real samples only
  simulated: boolean;
};

export type ActivityHeatmap = {
  timezone: string;
  cells: HeatCell[];
  realSamples: number;
  simulatedSamples: number;
  confidence: number;
  simulated: boolean;
  /** Best cells first. */
  peak: HeatCell[];
};

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function timingConfidence(realSamples: number): number {
  if (realSamples <= 0) return 0;
  return round(clamp01(realSamples / (realSamples + 6)));
}

/** Audience-local weekday/hour for an instant in an IANA timezone. */
export function localDayHour(iso: string, timezone: string): { dayOfWeek: number; hour: number } {
  const date = new Date(iso);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(date);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
    const dayOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
    return { dayOfWeek: dayOfWeek < 0 ? date.getUTCDay() : dayOfWeek, hour };
  } catch {
    return { dayOfWeek: date.getUTCDay(), hour: date.getUTCHours() };
  }
}

/**
 * Activity heatmap from measured performance. Real observations drive the
 * score; simulated ones are counted/labelled but contribute no confidence
 * and only a capped, clearly-simulated score when no real data exists.
 */
export function buildActivityHeatmap(
  observations: TimingObservation[],
  timezone: string,
): ActivityHeatmap {
  const buckets = new Map<
    string,
    { cell: Omit<HeatCell, 'score' | 'confidence' | 'simulated'>; rewardSum: number }
  >();
  let realSamples = 0;
  let simulatedSamples = 0;
  for (const obs of observations) {
    const { dayOfWeek, hour } = localDayHour(obs.publishedAt, timezone);
    const platform = (obs.platform || 'unknown').toLowerCase();
    const key = `${platform}|${dayOfWeek}|${hour}`;
    const bucket = buckets.get(key) ?? {
      cell: { dayOfWeek, hour, platform, realSamples: 0, simulatedSamples: 0 },
      rewardSum: 0,
    };
    if (obs.simulated) {
      bucket.cell.simulatedSamples += 1;
      simulatedSamples += 1;
    } else {
      bucket.cell.realSamples += 1;
      bucket.rewardSum += clamp01(obs.reward);
      realSamples += 1;
    }
    buckets.set(key, bucket);
  }
  const cells: HeatCell[] = [...buckets.values()].map(({ cell, rewardSum }) => {
    const mean = cell.realSamples ? rewardSum / cell.realSamples : 0;
    // Shrink small samples toward a neutral 40 so one lucky post is not a peak.
    const shrink = cell.realSamples / (cell.realSamples + 2);
    return {
      ...cell,
      score: cell.realSamples ? Math.round(40 + (mean * 100 - 40) * shrink) : 0,
      confidence: timingConfidence(cell.realSamples),
      simulated: cell.realSamples === 0,
    };
  });
  cells.sort((a, b) => b.score - a.score || b.realSamples - a.realSamples);
  return {
    timezone,
    cells,
    realSamples,
    simulatedSamples,
    confidence: timingConfidence(realSamples),
    simulated: realSamples === 0,
    peak: cells.filter((c) => c.realSamples > 0).slice(0, 7),
  };
}

export type PublishWindow = {
  dayOfWeek: number;
  hour: number;
  platform: string;
  /** ISO instant of the next occurrence within 7 days. */
  at: string;
  score: number;
  confidence: number;
  reasonEn: string;
  reasonAr: string;
  simulated: boolean;
  requiresHumanApproval: true;
};

/** Next instant (from `now`) whose audience-local day/hour matches. */
export function nextOccurrence(now: Date, dayOfWeek: number, hour: number, timezone: string): Date {
  for (let addHours = 1; addHours <= 24 * 8; addHours += 1) {
    const candidate = new Date(now.getTime() + addHours * 3_600_000);
    candidate.setUTCMinutes(0, 0, 0);
    const local = localDayHour(candidate.toISOString(), timezone);
    if (local.dayOfWeek === dayOfWeek && local.hour === hour && candidate > now) return candidate;
  }
  return new Date(now.getTime() + 3_600_000);
}

/** Three ranked publish windows for a platform (or all platforms). */
export function suggestPublishWindows(
  heatmap: ActivityHeatmap,
  now: Date,
  platform?: string,
): PublishWindow[] {
  const pool = heatmap.cells.filter(
    (c) => c.realSamples > 0 && (!platform || c.platform === platform.toLowerCase()),
  );
  const picked: HeatCell[] = [];
  for (const cell of pool) {
    // Keep windows meaningfully apart (different day or >=3h apart).
    if (picked.some((p) => p.dayOfWeek === cell.dayOfWeek && Math.abs(p.hour - cell.hour) < 3)) {
      continue;
    }
    picked.push(cell);
    if (picked.length === 3) break;
  }
  return picked.map((cell) => ({
    dayOfWeek: cell.dayOfWeek,
    hour: cell.hour,
    platform: cell.platform,
    at: nextOccurrence(now, cell.dayOfWeek, cell.hour, heatmap.timezone).toISOString(),
    score: cell.score,
    confidence: cell.confidence,
    reasonEn: `Audience activity peak on ${cell.platform} from ${cell.realSamples} measured posts`,
    reasonAr: `ذروة نشاط الجمهور على ${cell.platform} من ${cell.realSamples} منشور مقاس`,
    simulated: false,
    requiresHumanApproval: true,
  }));
}

/** Warn when a chosen publish instant falls in a measured dead slot. */
export function deadTimeWarning(
  heatmap: ActivityHeatmap,
  atIso: string,
  platform: string,
): { dead: boolean; score: number | null; messageEn: string; messageAr: string } {
  const { dayOfWeek, hour } = localDayHour(atIso, heatmap.timezone);
  const cell = heatmap.cells.find(
    (c) => c.dayOfWeek === dayOfWeek && c.hour === hour && c.platform === platform.toLowerCase(),
  );
  if (!cell || cell.realSamples < TIMING_MIN_REAL_SAMPLES) {
    return {
      dead: false,
      score: cell?.score ?? null,
      messageEn: 'Not enough measured data for this slot yet',
      messageAr: 'لا بيانات مقاسة كافية لهذا الوقت بعد',
    };
  }
  const dead = cell.score < TIMING_DEAD_SCORE;
  return {
    dead,
    score: cell.score,
    messageEn: dead
      ? `Dead slot: measured activity score ${cell.score}/100 at this time`
      : `Measured activity score ${cell.score}/100 at this time`,
    messageAr: dead
      ? `وقت ميت: درجة نشاط مقاسة ${cell.score}/100 في هذا الوقت`
      : `درجة نشاط مقاسة ${cell.score}/100 في هذا الوقت`,
  };
}

export type TimingCalibration = {
  factor: number;
  samples: number;
  /** Mean residual after removing the content baseline: the time effect. */
  timeEffect: number;
  meanAbsoluteError: number;
};

/**
 * Calibrate window predictions against outcomes, separating the time
 * effect from content quality: residual = actual − content baseline.
 */
export function calibrateTiming(
  history: Array<{
    predictedScore: number;
    actualReward: number;
    contentScore?: number;
    simulated: boolean;
  }>,
): TimingCalibration {
  const real = history.filter((h) => !h.simulated && h.predictedScore > 0);
  if (real.length < TIMING_MIN_REAL_SAMPLES) {
    return { factor: 1, samples: real.length, timeEffect: 0, meanAbsoluteError: 0 };
  }
  const ratios = real.map((h) => (clamp01(h.actualReward) * 100) / h.predictedScore);
  const sorted = [...ratios].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const residuals = real.map((h) => clamp01(h.actualReward) - clamp01(h.contentScore ?? 0.35));
  return {
    factor: round(Math.min(1.6, Math.max(0.5, median))),
    samples: real.length,
    timeEffect: round(residuals.reduce((s, v) => s + v, 0) / residuals.length),
    meanAbsoluteError: round(
      real.reduce((s, h) => s + Math.abs(h.predictedScore - clamp01(h.actualReward) * 100), 0) /
        real.length,
      2,
    ),
  };
}

export type FatigueReport = {
  scheduledNext7Days: number;
  busiestDayCount: number;
  silentDays: number;
  saturated: boolean;
  proposalEn: string;
  proposalAr: string;
  requiresHumanApproval: true;
};

/** Audience fatigue / cadence balance for the coming week. */
export function fatigueReport(scheduledAtIso: string[], now: Date): FatigueReport {
  const perDay = new Map<string, number>();
  for (let d = 0; d < 7; d += 1) {
    perDay.set(new Date(now.getTime() + d * 86_400_000).toISOString().slice(0, 10), 0);
  }
  for (const iso of scheduledAtIso) {
    const key = new Date(iso).toISOString().slice(0, 10);
    if (perDay.has(key)) perDay.set(key, (perDay.get(key) ?? 0) + 1);
  }
  const counts = [...perDay.values()];
  const total = counts.reduce((s, v) => s + v, 0);
  const busiest = Math.max(0, ...counts);
  const silent = counts.filter((c) => c === 0).length;
  const saturated = busiest >= 4 || total >= 21;
  return {
    scheduledNext7Days: total,
    busiestDayCount: busiest,
    silentDays: silent,
    saturated,
    proposalEn: saturated
      ? 'Audience saturation risk: spread the busiest day into silent days before adding more posts'
      : silent >= 3
        ? 'Long silent gaps next week: fill them from approved drafts at peak windows'
        : 'Weekly cadence looks balanced; keep publishing at peak windows',
    proposalAr: saturated
      ? 'خطر تشبع جمهور: وزّع اليوم الأزدحم على الأيام الصامتة قبل إضافة منشورات'
      : silent >= 3
        ? 'فجوات صمت طويلة الأسبوع القادم: املأها من مسودات معتمدة في نوافذ الذروة'
        : 'إيقاع الأسبوع متوازن؛ تابع النشر في نوافذ الذروة',
    requiresHumanApproval: true,
  };
}

export type QueueDraft = {
  id: string;
  title: string;
  platform: string;
  approved: boolean;
  /** Topic freshness expiry; sooner = more urgent. */
  expiresAt?: string | null;
  text?: string;
};

export type QueuedDraft = QueueDraft & {
  rank: number;
  window: PublishWindow | null;
  trendMatch: string | null;
  reasonEn: string;
  reasonAr: string;
  requiresHumanApproval: true;
};

/**
 * Smart queue: approved drafts ordered by trend match, topic expiry and
 * their platform's next peak window. Proposal only — never publishes.
 */
export function smartQueue(
  drafts: QueueDraft[],
  heatmap: ActivityHeatmap,
  now: Date,
  risingTrends: string[],
): QueuedDraft[] {
  const trends = risingTrends.map((t) => t.toLowerCase()).filter(Boolean);
  const scored = drafts
    .filter((d) => d.approved)
    .map((draft) => {
      const text = `${draft.title} ${draft.text ?? ''}`.toLowerCase();
      const trendMatch = trends.find((t) => text.includes(t)) ?? null;
      const window = suggestPublishWindows(heatmap, now, draft.platform)[0] ?? null;
      const expiryBoost = draft.expiresAt
        ? Math.max(0, 48 - (new Date(draft.expiresAt).getTime() - now.getTime()) / 3_600_000)
        : 0;
      const score = (trendMatch ? 100 : 0) + expiryBoost + (window?.score ?? 0) / 10;
      return { draft, trendMatch, window, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored.map(({ draft, trendMatch, window }, index) => ({
    ...draft,
    rank: index + 1,
    window,
    trendMatch,
    reasonEn: trendMatch
      ? `Matches rising trend “${trendMatch}” — publish inside its window`
      : window
        ? `Next ${draft.platform} peak window scores ${window.score}/100`
        : 'No measured peak yet; queue by topic freshness',
    reasonAr: trendMatch
      ? `يطابق ترند صاعد «${trendMatch}» — انشر داخل نافذته`
      : window
        ? `نافذة ذروة ${draft.platform} القادمة درجتها ${window.score}/100`
        : 'لا ذروة مقاسة بعد؛ الترتيب حسب حداثة الموضوع',
    requiresHumanApproval: true,
  }));
}

export type RecycleProposal = {
  contentItemId: string;
  title: string;
  fromFormat: string;
  toFormat: string;
  fromPlatform: string;
  toPlatform: string;
  /** Earliest sensible recycle instant. */
  notBefore: string;
  reasonEn: string;
  reasonAr: string;
  requiresHumanApproval: true;
};

const FORMAT_ROTATION: Record<string, string> = {
  post: 'reel',
  reel: 'carousel',
  carousel: 'story',
  story: 'post',
  video: 'carousel',
  image: 'reel',
};

/** Recycle a measured winner later, in a different format/platform/time. */
export function recycleProposals(
  winners: Array<{
    id: string;
    title: string;
    format: string;
    platform: string;
    publishedAt: string;
    reward: number;
    simulated: boolean;
  }>,
  now: Date,
  cooldownDays = 21,
): RecycleProposal[] {
  return winners
    .filter((w) => !w.simulated && w.reward >= 0.6)
    .map((w) => {
      const notBefore = new Date(
        Math.max(now.getTime(), new Date(w.publishedAt).getTime() + cooldownDays * 86_400_000),
      );
      return {
        contentItemId: w.id,
        title: w.title,
        fromFormat: w.format,
        toFormat: FORMAT_ROTATION[w.format.toLowerCase()] ?? 'reel',
        fromPlatform: w.platform,
        toPlatform: w.platform,
        notBefore: notBefore.toISOString(),
        reasonEn: `Measured winner (reward ${round(w.reward, 2)}); recycle as a new draft in a different format after a ${cooldownDays}-day cooldown`,
        reasonAr: `فائز مقاس (مكافأة ${round(w.reward, 2)})؛ أعد تدويره كمسودة جديدة بصيغة مختلفة بعد تهدئة ${cooldownDays} يوماً`,
        requiresHumanApproval: true as const,
      };
    })
    .slice(0, 5);
}

export type PrePublishGuard = {
  score: number;
  bestWindow: PublishWindow | null;
  warnings: Array<{ code: string; en: string; ar: string }>;
  verdict: 'ready' | 'caution' | 'wait';
};

/** Pre-publish guard: spread score + best time + negative-wave/conflict. */
export function prePublishGuard(input: {
  spreadScore: number;
  heatmap: ActivityHeatmap;
  platform: string;
  plannedAt?: string | null;
  negativeSentiment: boolean;
  conflictingScheduledSameHour: boolean;
  now: Date;
}): PrePublishGuard {
  const warnings: PrePublishGuard['warnings'] = [];
  const bestWindow = suggestPublishWindows(input.heatmap, input.now, input.platform)[0] ?? null;
  if (input.plannedAt) {
    const dead = deadTimeWarning(input.heatmap, input.plannedAt, input.platform);
    if (dead.dead) {
      warnings.push({ code: 'dead_time', en: dead.messageEn, ar: dead.messageAr });
    }
  }
  if (input.negativeSentiment) {
    warnings.push({
      code: 'negative_wave',
      en: 'Negative sentiment wave in listening — consider waiting or adjusting tone',
      ar: 'موجة مشاعر سلبية في الاستماع — فكّر بالانتظار أو تعديل النبرة',
    });
  }
  if (input.conflictingScheduledSameHour) {
    warnings.push({
      code: 'schedule_conflict',
      en: 'Another post is scheduled in the same hour on this platform',
      ar: 'منشور آخر مجدول في نفس الساعة على هذه المنصة',
    });
  }
  if (input.spreadScore < 40) {
    warnings.push({
      code: 'low_spread',
      en: 'Predicted spread is low; improve the hook or format first',
      ar: 'الانتشار المتوقع منخفض؛ حسّن أول سطر أو الصيغة أولاً',
    });
  }
  return {
    score: Math.round(Math.min(100, Math.max(0, input.spreadScore))),
    bestWindow,
    warnings,
    verdict: input.negativeSentiment
      ? 'wait'
      : warnings.length
        ? 'caution'
        : 'ready',
  };
}

export type PromotionTiming = {
  /** True only when an early organic breakout signal exists. */
  signalReady: boolean;
  earlyVelocity: number;
  peakWindow: PublishWindow | null;
  /** Proposed hourly budget shares (percent, sums to 100) — proposal only. */
  hourlyAllocation: Array<{ hour: number; sharePct: number }>;
  cappedDailyBudget: number | null;
  reasonEn: string;
  reasonAr: string;
  requiresAdsManage: true;
  requiresHumanApproval: true;
  autoSpend: false;
};

/**
 * Promotion timing: wait for an early organic signal, then propose
 * promoting into the audience peak with an hourly budget split bounded by
 * the approved cap. Never spends; ads.manage + approval required.
 */
export function promotionTiming(input: {
  /** Engagement in the first hours vs the brand median (1 = median). */
  earlyVelocity: number;
  hoursSincePublish: number;
  heatmap: ActivityHeatmap;
  platform: string;
  approvedDailyCap: number | null;
  now: Date;
}): PromotionTiming {
  const signalReady = input.earlyVelocity >= 1.5 && input.hoursSincePublish <= 48;
  const peakWindow = suggestPublishWindows(input.heatmap, input.now, input.platform)[0] ?? null;
  const peakCells = input.heatmap.cells
    .filter((c) => c.platform === input.platform.toLowerCase() && c.realSamples > 0)
    .slice(0, 4);
  const totalScore = peakCells.reduce((s, c) => s + c.score, 0) || 1;
  let allocated = 0;
  const hourlyAllocation = peakCells.map((cell, index) => {
    const sharePct =
      index === peakCells.length - 1
        ? 100 - allocated
        : Math.round((cell.score / totalScore) * 100);
    allocated += sharePct;
    return { hour: cell.hour, sharePct };
  });
  return {
    signalReady,
    earlyVelocity: round(input.earlyVelocity, 2),
    peakWindow,
    hourlyAllocation,
    cappedDailyBudget: input.approvedDailyCap,
    reasonEn: signalReady
      ? 'Early organic breakout signal detected; propose promotion into the audience peak within the approved cap'
      : 'No early organic breakout yet; wait for the signal before proposing promotion',
    reasonAr: signalReady
      ? 'إشارة انتشار عضوي مبكرة؛ اقترح الترويج في ذروة نشاط الجمهور ضمن السقف المعتمد'
      : 'لا إشارة انتشار عضوي مبكرة بعد؛ انتظر الإشارة قبل اقتراح الترويج',
    requiresAdsManage: true,
    requiresHumanApproval: true,
    autoSpend: false,
  };
}

export type TimingExperiment = {
  id: string;
  variable: 'time' | 'angle' | 'audience';
  variantsEn: string[];
  variantsAr: string[];
  winnerRuleEn: string;
  winnerRuleAr: string;
  loserRuleEn: string;
  loserRuleAr: string;
  requiresHumanApproval: true;
  autoExecute: false;
};

/** Small declared-rule experiments; proposals only, never auto-executed. */
export function timingExperiments(heatmap: ActivityHeatmap): TimingExperiment[] {
  const peaks = heatmap.peak.slice(0, 2);
  const experiments: TimingExperiment[] = [];
  if (peaks.length === 2) {
    experiments.push({
      id: 'time-peak-vs-peak',
      variable: 'time',
      variantsEn: peaks.map((p) => `${p.platform} day ${p.dayOfWeek} at ${p.hour}:00`),
      variantsAr: peaks.map((p) => `${p.platform} يوم ${p.dayOfWeek} الساعة ${p.hour}:00`),
      winnerRuleEn: 'Winner needs >=3 real posts and >=20% higher mean reward; then expand it',
      winnerRuleAr: 'الفائز يحتاج ٣ منشورات حقيقية على الأقل ومكافأة أعلى بـ٢٠٪؛ عندها وسّعه',
      loserRuleEn: 'Loser stops after 3 real posts below the brand median reward',
      loserRuleAr: 'الخاسر يتوقف بعد ٣ منشورات حقيقية دون مكافأة العلامة الوسيطة',
      requiresHumanApproval: true,
      autoExecute: false,
    });
  }
  experiments.push({
    id: 'angle-hook-vs-question',
    variable: 'angle',
    variantsEn: ['Direct hook opening', 'Question opening'],
    variantsAr: ['افتتاحية مباشرة', 'افتتاحية بسؤال'],
    winnerRuleEn: 'Winner needs >=3 real posts per variant and >=20% higher mean reward',
    winnerRuleAr: 'الفائز يحتاج ٣ منشورات حقيقية لكل نسخة ومكافأة أعلى بـ٢٠٪',
    loserRuleEn: 'Loser stops after 3 real posts below the brand median reward',
    loserRuleAr: 'الخاسر يتوقف بعد ٣ منشورات حقيقية دون مكافأة العلامة الوسيطة',
    requiresHumanApproval: true,
    autoExecute: false,
  });
  return experiments;
}

export type MomentAlert = {
  term: string;
  changePct: number;
  negative: boolean;
  draftIdeaEn: string;
  draftIdeaAr: string;
  promotionReady: boolean;
  requiresHumanApproval: true;
};

/** Listening moment alert with an approval-ready draft idea. */
export function momentAlerts(
  trends: Array<{ term: string; changePct: number; negative?: boolean }>,
): MomentAlert[] {
  return trends
    .filter((t) => t.changePct >= 25)
    .slice(0, 5)
    .map((t) => ({
      term: t.term,
      changePct: t.changePct,
      negative: Boolean(t.negative),
      draftIdeaEn: t.negative
        ? `Negative wave around “${t.term}” (+${t.changePct}%): prepare a calm response draft, do not promote`
        : `Rising moment “${t.term}” (+${t.changePct}%): draft ready for approval inside the trend window`,
      draftIdeaAr: t.negative
        ? `موجة سلبية حول «${t.term}» (+${t.changePct}٪): جهّز مسودة رد هادئة ولا تروّج`
        : `لحظة صاعدة «${t.term}» (+${t.changePct}٪): مسودة جاهزة للاعتماد داخل نافذة الترند`,
      promotionReady: !t.negative,
      requiresHumanApproval: true as const,
    }));
}

/** Human-readable evidence label — never expose raw snake_case keys in UI. */
const EVIDENCE_LABELS: Record<string, { en: string; ar: string }> = {
  mean_reward: { en: 'Mean reward', ar: 'المكافأة المتوسطة' },
  real_samples: { en: 'Real posts', ar: 'منشورات حقيقية' },
  confidence: { en: 'Confidence', ar: 'الثقة' },
  current_format_share: { en: 'Current format share', ar: 'حصة الصيغة الحالية' },
  total_reach: { en: 'Total reach', ar: 'إجمالي الوصول' },
  planned_posts: { en: 'Planned posts', ar: 'منشورات مخططة' },
  published_posts: { en: 'Published posts', ar: 'منشورات منشورة' },
  planned_reach: { en: 'Planned reach', ar: 'الوصول المخطط' },
  actual_reach: { en: 'Actual reach', ar: 'الوصول الفعلي' },
  ad_spend: { en: 'Ad spend', ar: 'الصرف الإعلاني' },
  ad_conversions: { en: 'Ad conversions', ar: 'التحويلات الإعلانية' },
  plannedPosts: { en: 'Planned posts', ar: 'منشورات مخططة' },
  publishedPosts: { en: 'Published posts', ar: 'منشورات منشورة' },
  actualReach: { en: 'Actual reach', ar: 'الوصول الفعلي' },
  actualEngagement: { en: 'Actual engagement', ar: 'التفاعل الفعلي' },
  adSpend: { en: 'Ad spend', ar: 'الصرف الإعلاني' },
  adConversions: { en: 'Ad conversions', ar: 'التحويلات الإعلانية' },
  promotedPosts: { en: 'Promoted posts', ar: 'منشورات مروّجة' },
  simulated: { en: 'Simulated data', ar: 'بيانات محاكاة' },
};

export function evidenceLabel(key: string, locale: 'ar' | 'en'): string {
  const known = EVIDENCE_LABELS[key];
  if (known) return known[locale];
  // Unknown keys are humanised, never shown raw.
  const words = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}
