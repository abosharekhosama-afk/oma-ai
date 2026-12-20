/**
 * Ads AI Intelligence — deterministic rule engine (approve-to-apply only).
 *
 * Safety contract: this module NEVER spends, resumes, or increases a budget.
 * It scores promote-worthy content, flags underperforming campaigns, detects
 * anomalies, forecasts from brand history, suggests allocation, and drafts
 * copy variants. Every recommended action is a card a human with ads.manage
 * must explicitly apply; `planAdsAiAction` refuses anything that would resume
 * delivery or raise spend beyond the already-approved budget.
 *
 * The engine is fully deterministic and works with no AI provider. An AI
 * provider may only enrich narrative/copy text upstream (API layer); scores,
 * thresholds, forecasts and safety plans always come from here.
 */
import {
  aggregateAdMetrics,
  deriveAdMetrics,
  type AdAudience,
  type AdMetricRow,
  type AdObjective,
  type AdPlatform,
} from './index';

export const ADS_AI_SEVERITIES = ['info', 'warning', 'severe'] as const;
export type AdsAiSeverity = (typeof ADS_AI_SEVERITIES)[number];

export type AdsAiMessage = {
  code: string;
  params: Record<string, number | string>;
  message_en: string;
  message_ar: string;
};

function msg(
  code: string,
  params: Record<string, number | string>,
  en: string,
  ar: string,
): AdsAiMessage {
  return { code, params, message_en: en, message_ar: ar };
}

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const DAY_MS = 86_400_000;

function dateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00.000Z`).getTime() - new Date(`${from}T00:00:00.000Z`).getTime()) /
      DAY_MS,
  );
}

// ---------------------------------------------------------------------------
// Objective benchmarks (internal reference, labelled as such in responses)
// ---------------------------------------------------------------------------

export type AdObjectiveBenchmark = {
  /** clicks / impressions */
  ctr: number;
  cpc: number;
  cpm: number;
  /** conversions / clicks */
  conversionRate: number;
  roas: number;
};

export const AD_OBJECTIVE_BENCHMARKS: Record<AdObjective, AdObjectiveBenchmark> = {
  traffic: { ctr: 0.021, cpc: 0.45, cpm: 9, conversionRate: 0.02, roas: 1.2 },
  engagement: { ctr: 0.034, cpc: 0.28, cpm: 8, conversionRate: 0.01, roas: 0.8 },
  leads: { ctr: 0.014, cpc: 0.9, cpm: 12, conversionRate: 0.09, roas: 2 },
  sales: { ctr: 0.016, cpc: 0.8, cpm: 11, conversionRate: 0.045, roas: 2.5 },
  awareness: { ctr: 0.008, cpc: 0.6, cpm: 6, conversionRate: 0.004, roas: 0.5 },
};

const PLATFORM_COST_FACTOR: Record<AdPlatform, number> = {
  meta: 1,
  google: 1.4,
  tiktok: 0.7,
  linkedin: 3.2,
};

export function adBenchmarkFor(platform: AdPlatform, objective: AdObjective): AdObjectiveBenchmark {
  const base = AD_OBJECTIVE_BENCHMARKS[objective];
  const factor = PLATFORM_COST_FACTOR[platform];
  return {
    ctr: base.ctr,
    cpc: round(base.cpc * factor, 4),
    cpm: round(base.cpm * factor, 4),
    conversionRate: base.conversionRate,
    roas: base.roas,
  };
}

// ---------------------------------------------------------------------------
// Promote-worthy content scoring
// ---------------------------------------------------------------------------

export type PromoteCandidateInput = {
  contentItemId: string;
  channel: string;
  contentType: string;
  /** Title + caption text used for brand/trend overlap (either language). */
  text: string;
  hasCreative: boolean;
  hookType: string | null;
  ctaType: string | null;
  labels: string[];
  publishedAt: Date | string | null;
  updatedAt: Date | string;
  organic: {
    impressions: number;
    reach: number;
    likes: number;
    comments: number;
    shares: number;
    views: number;
    engagementRate: number | null;
  } | null;
  /** Brand peer medians for the same period; null when unknown. */
  peerMedianEngagementRate: number | null;
  peerMedianEngagements: number | null;
  brandKeywords: string[];
  trendTerms: Array<{ term: string; changePct: number | null; mentions: number }>;
  alreadyPromoted: boolean;
  currency: string;
  now: Date;
};

export type PromoteScore = {
  score: number;
  components: { engagement: number; recency: number; brand_fit: number; trend: number };
  reasons: AdsAiMessage[];
  suggested: {
    platform: AdPlatform;
    objective: AdObjective;
    audience: AdAudience;
    budget_total: number;
    budget_daily: number;
    currency: string;
    duration_days: number;
  };
  organic: {
    engagements: number;
    engagement_rate: number | null;
    impressions: number;
    reach: number;
  } | null;
  /** organic = scored from real organic metrics; approved_content = no metrics yet. */
  data_source: 'organic' | 'approved_content';
};

export function adPlatformForChannel(channel: string): AdPlatform {
  const c = channel.trim().toLowerCase();
  if (c.includes('tiktok')) return 'tiktok';
  if (c.includes('linkedin')) return 'linkedin';
  if (c.includes('google') || c.includes('youtube') || c.includes('search')) return 'google';
  return 'meta';
}

function textContains(haystack: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  return n.length >= 3 && haystack.toLowerCase().includes(n);
}

export function scorePromoteCandidate(input: PromoteCandidateInput): PromoteScore {
  const reasons: AdsAiMessage[] = [];
  const engagements = input.organic
    ? input.organic.likes + input.organic.comments + input.organic.shares
    : 0;
  const engagementRate =
    input.organic?.engagementRate ??
    (input.organic && input.organic.reach > 0 ? engagements / input.organic.reach : null);

  // Engagement (40%): rate vs brand peers + absolute volume, log-scaled.
  let engagement = 35;
  if (input.organic && (engagements > 0 || (engagementRate ?? 0) > 0)) {
    const rateScore =
      engagementRate !== null && input.peerMedianEngagementRate
        ? clamp((engagementRate / input.peerMedianEngagementRate) * 50, 0, 100)
        : clamp((engagementRate ?? 0) * 1200, 0, 100);
    const volumeScore = input.peerMedianEngagements
      ? clamp((engagements / Math.max(1, input.peerMedianEngagements)) * 50, 0, 100)
      : clamp(Math.log10(engagements + 1) * 34, 0, 100);
    engagement = round(rateScore * 0.6 + volumeScore * 0.4);
    if (engagement >= 65) {
      reasons.push(
        msg(
          'strong_organic_engagement',
          { engagements, engagement_rate: round((engagementRate ?? 0) * 100, 2) },
          `Strong organic engagement (${engagements} interactions) before any spend.`,
          `تفاعل عضوي قوي (${engagements} تفاعل) قبل أي إنفاق.`,
        ),
      );
    } else if (engagement >= 45) {
      reasons.push(
        msg(
          'solid_organic_engagement',
          { engagements },
          `Solid organic engagement (${engagements} interactions).`,
          `تفاعل عضوي جيد (${engagements} تفاعل).`,
        ),
      );
    }
  } else {
    reasons.push(
      msg(
        'no_organic_metrics_yet',
        {},
        'Approved content with no organic metrics yet; score leans on recency and brand fit.',
        'محتوى معتمد بلا مقاييس عضوية بعد؛ تعتمد الدرجة على الحداثة وملاءمة العلامة.',
      ),
    );
  }

  // Recency (20%).
  const reference = input.publishedAt ?? input.updatedAt;
  const ageDays = Math.max(0, (input.now.getTime() - new Date(reference).getTime()) / DAY_MS);
  const recency = input.publishedAt
    ? round(clamp(100 - ageDays * 3.2, 5, 100))
    : round(clamp(85 - ageDays * 2, 20, 85));
  if (ageDays <= 7) {
    reasons.push(
      msg(
        'recent_content',
        { age_days: Math.floor(ageDays) },
        'Recent content, still in its organic momentum window.',
        'محتوى حديث ما زال في نافذة زخمه العضوي.',
      ),
    );
  }

  // Brand fit (20%): keyword overlap, creative present, hook/cta tagged.
  const keywordHits = input.brandKeywords.filter((k) => textContains(input.text, k));
  let brandFit = 30 + Math.min(35, keywordHits.length * 12);
  if (input.hasCreative) brandFit += 20;
  if (input.hookType) brandFit += 8;
  if (input.ctaType) brandFit += 7;
  brandFit = round(clamp(brandFit, 0, 100));
  if (keywordHits.length) {
    reasons.push(
      msg(
        'brand_fit_keywords',
        { keywords: keywordHits.slice(0, 3).join(', ') },
        `Matches brand themes: ${keywordHits.slice(0, 3).join(', ')}.`,
        `يطابق موضوعات العلامة: ${keywordHits.slice(0, 3).join('، ')}.`,
      ),
    );
  }
  if (input.hasCreative) {
    reasons.push(
      msg(
        'has_creative',
        {},
        'Has a visual creative ready for an ad.',
        'لديه تصميم بصري جاهز للإعلان.',
      ),
    );
  }

  // Listening trend overlap (20%).
  const trendHits = input.trendTerms.filter(
    (t) =>
      textContains(input.text, t.term) ||
      input.labels.some((l) => textContains(l, t.term) || textContains(t.term, l)),
  );
  let trend = 25;
  if (trendHits.length) {
    const best = trendHits.reduce((a, b) => ((b.changePct ?? 0) > (a.changePct ?? 0) ? b : a));
    trend = round(
      clamp(60 + Math.min(30, Math.max(0, best.changePct ?? 0) / 3) + trendHits.length * 4, 0, 100),
    );
    reasons.push(
      msg(
        'listening_trend_overlap',
        { term: best.term, change_pct: best.changePct ?? 0 },
        `Overlaps a rising listening trend: “${best.term}”.`,
        `يتقاطع مع اتجاه صاعد في الاستماع: «${best.term}».`,
      ),
    );
  }

  if (input.alreadyPromoted) {
    reasons.push(
      msg(
        'already_promoted_before',
        {},
        'This post was promoted before; check past results before spending again.',
        'سبق ترويج هذا المنشور؛ راجع النتائج السابقة قبل الإنفاق مجددًا.',
      ),
    );
  }

  const score = round(engagement * 0.4 + recency * 0.2 + brandFit * 0.2 + trend * 0.2, 1);

  const platform = adPlatformForChannel(input.channel);
  const cta = (input.ctaType ?? '').toLowerCase();
  const hook = (input.hookType ?? '').toLowerCase();
  const objective: AdObjective =
    cta.includes('shop') || cta.includes('buy') || hook.includes('offer')
      ? 'sales'
      : cta.includes('whatsapp') || cta.includes('lead') || cta.includes('book')
        ? 'leads'
        : input.organic && input.organic.comments > Math.max(10, engagements * 0.35)
          ? 'engagement'
          : input.contentType === 'REEL' || input.contentType === 'STORY'
            ? 'awareness'
            : 'traffic';

  const interests = [
    ...new Set([...trendHits.map((t) => t.term), ...keywordHits, ...input.labels]),
  ].slice(0, 8);
  const budgetTotal = Math.round(clamp(40 + score * 2.2, 50, 300) / 10) * 10;
  const durationDays = 7;

  return {
    score,
    components: { engagement, recency, brand_fit: brandFit, trend },
    reasons,
    suggested: {
      platform,
      objective,
      audience: {
        locations: [],
        ageMin: 18,
        ageMax: 44,
        genders: ['all'],
        interests,
        languages: [],
      },
      budget_total: budgetTotal,
      budget_daily: round(budgetTotal / durationDays),
      currency: input.currency || 'USD',
      duration_days: durationDays,
    },
    organic: input.organic
      ? {
          engagements,
          engagement_rate: engagementRate === null ? null : round(engagementRate, 6),
          impressions: input.organic.impressions,
          reach: input.organic.reach,
        }
      : null,
    data_source: input.organic ? 'organic' : 'approved_content',
  };
}

/** Minimum score for a suggestion card to be shown as promote-worthy. */
export const PROMOTE_SUGGESTION_MIN_SCORE = 40;

// ---------------------------------------------------------------------------
// Campaign warnings + anomalies
// ---------------------------------------------------------------------------

export type AdsAiActionKind =
  | 'pause_campaign'
  | 'reduce_daily_budget'
  | 'create_variant_draft'
  | 'refresh_creative_draft'
  | 'narrow_audience_draft'
  | 'widen_audience_draft';

export const ADS_AI_ACTIONS: readonly AdsAiActionKind[] = [
  'pause_campaign',
  'reduce_daily_budget',
  'create_variant_draft',
  'refresh_creative_draft',
  'narrow_audience_draft',
  'widen_audience_draft',
];

export function isAdsAiAction(v: unknown): v is AdsAiActionKind {
  return typeof v === 'string' && (ADS_AI_ACTIONS as readonly string[]).includes(v);
}

export type AdsAiRecommendedAction = {
  action: AdsAiActionKind;
  params: Record<string, number | string>;
  label_en: string;
  label_ar: string;
  effect_en: string;
  effect_ar: string;
  /** Always true: a human with ads.manage must approve before anything changes. */
  requires_approval: true;
  /** True when applying can never increase spend or resume delivery. */
  safe: true;
};

function recommendedAction(
  action: AdsAiActionKind,
  params: Record<string, number | string> = {},
): AdsAiRecommendedAction {
  const copy: Record<AdsAiActionKind, [string, string, string, string]> = {
    pause_campaign: [
      'Pause campaign',
      'إيقاف الحملة مؤقتًا',
      'Stops delivery and spend until you resume it manually.',
      'يوقف العرض والإنفاق حتى تستأنفها يدويًا.',
    ],
    reduce_daily_budget: [
      'Reduce daily budget by 20%',
      'خفض الميزانية اليومية ٢٠٪',
      'Slows spend pace; total approved budget is unchanged.',
      'يبطئ وتيرة الإنفاق؛ الميزانية الكلية المعتمدة لا تتغير.',
    ],
    create_variant_draft: [
      'Create copy variant draft',
      'إنشاء مسودة نسخة إعلانية',
      'Drafts new ad copy for review; nothing goes live.',
      'يجهّز نصًا إعلانيًا جديدًا للمراجعة؛ لا يُنشر شيء.',
    ],
    refresh_creative_draft: [
      'Draft refreshed creative',
      'مسودة تصميم محدّث',
      'Drafts a refreshed creative variant for review; nothing goes live.',
      'يجهّز نسخة تصميم محدّثة للمراجعة؛ لا يُنشر شيء.',
    ],
    narrow_audience_draft: [
      'Draft narrower audience',
      'مسودة جمهور أضيق',
      'Creates a paused draft copy with a tighter audience; the live campaign is untouched.',
      'ينشئ نسخة مسودة موقوفة بجمهور أضيق؛ الحملة الحية لا تُمس.',
    ],
    widen_audience_draft: [
      'Draft wider audience',
      'مسودة جمهور أوسع',
      'Creates a paused draft copy with a broader audience; the live campaign is untouched.',
      'ينشئ نسخة مسودة موقوفة بجمهور أوسع؛ الحملة الحية لا تُمس.',
    ],
  };
  const [label_en, label_ar, effect_en, effect_ar] = copy[action];
  return {
    action,
    params,
    label_en,
    label_ar,
    effect_en,
    effect_ar,
    requires_approval: true,
    safe: true,
  };
}

export type CampaignForAnalysis = {
  id: string;
  platform: AdPlatform;
  objective: AdObjective;
  status: string;
  mode: string | null;
  budgetTotal: number;
  budgetDaily: number | null;
  currency: string;
  /** YYYY-MM-DD */
  startDate: string;
  endDate: string;
  audience: AdAudience;
  creative: { title: string | null; caption: string | null; imageUrl: string | null };
};

export type AdsAiSignal = AdsAiMessage & {
  severity: AdsAiSeverity;
  area: 'creative' | 'audience' | 'budget' | 'schedule' | 'delivery';
  metric: string;
  value: number;
  benchmark: number | null;
};

export type AdsAiWarningDraft = {
  code: string;
  severity: AdsAiSeverity;
  signals: AdsAiSignal[];
  actions: AdsAiRecommendedAction[];
  analysis_en: string;
  analysis_ar: string;
};

function signal(
  base: AdsAiMessage,
  severity: AdsAiSeverity,
  area: AdsAiSignal['area'],
  metric: string,
  value: number,
  benchmark: number | null,
): AdsAiSignal {
  return { ...base, severity, area, metric, value: round(value, 6), benchmark };
}

const SEVERITY_RANK: Record<AdsAiSeverity, number> = { info: 0, warning: 1, severe: 2 };

export function maxSeverity(signals: AdsAiSignal[]): AdsAiSeverity {
  let worst: AdsAiSeverity = 'info';
  for (const s of signals) {
    if (SEVERITY_RANK[s.severity] > SEVERITY_RANK[worst]) worst = s.severity;
  }
  const warnings = signals.filter((s) => s.severity === 'warning').length;
  if (worst === 'warning' && warnings >= 3) return 'severe';
  return worst;
}

export type Anomaly = AdsAiMessage & {
  severity: AdsAiSeverity;
  date: string | null;
};

export function detectAdAnomalies(input: {
  metrics: AdMetricRow[];
  budgetTotal: number;
  endDate: string;
  status: string;
  now: Date;
}): Anomaly[] {
  const rows = [...input.metrics].sort((a, b) => a.date.localeCompare(b.date));
  const anomalies: Anomaly[] = [];
  if (!rows.length) return anomalies;
  const today = dateOnly(input.now);
  const totalSpend = rows.reduce((t, r) => t + r.spend, 0);

  // Early budget exhaustion.
  const remainingDays = daysBetween(today, input.endDate);
  if (input.budgetTotal > 0 && totalSpend >= input.budgetTotal * 0.85 && remainingDays >= 2) {
    anomalies.push({
      ...msg(
        'early_budget_exhaustion',
        {
          spend_pct: round((totalSpend / input.budgetTotal) * 100),
          remaining_days: remainingDays,
        },
        `Budget is ${round((totalSpend / input.budgetTotal) * 100)}% spent with ${remainingDays} days left.`,
        `أُنفق ${round((totalSpend / input.budgetTotal) * 100)}٪ من الميزانية ويتبقى ${remainingDays} يوم.`,
      ),
      severity: totalSpend >= input.budgetTotal * 0.95 ? 'severe' : 'warning',
      date: rows[rows.length - 1]!.date,
    });
  }

  if (rows.length >= 4) {
    const last = rows[rows.length - 1]!;
    const priorSpend = rows.slice(0, -1).map((r) => r.spend);
    const med = median(priorSpend);
    if (med !== null && med > 0 && last.spend > med * 2.5 && last.spend >= 10) {
      anomalies.push({
        ...msg(
          'spend_spike',
          {
            spend: round(last.spend),
            median_spend: round(med),
            multiple: round(last.spend / med, 1),
          },
          `Spend spiked to ${round(last.spend)} on ${last.date}, ${round(last.spend / med, 1)}× the daily median.`,
          `قفز الإنفاق إلى ${round(last.spend)} في ${last.date}، أي ${round(last.spend / med, 1)} ضعف الوسيط اليومي.`,
        ),
        severity: last.spend > med * 4 ? 'severe' : 'warning',
        date: last.date,
      });
    }
  }

  if (rows.length >= 6) {
    const recent = aggregateAdMetrics(rows.slice(-3));
    const prior = aggregateAdMetrics(rows.slice(-10, -3));
    if (recent.clicks >= 20 && prior.clicks >= 20 && prior.cpc > 0 && recent.cpc >= prior.cpc * 2) {
      anomalies.push({
        ...msg(
          'cpc_doubling',
          { cpc_recent: round(recent.cpc, 4), cpc_prior: round(prior.cpc, 4) },
          `Cost per click doubled in the last 3 days (${round(prior.cpc)} → ${round(recent.cpc)}).`,
          `تضاعفت تكلفة النقرة في آخر ٣ أيام (${round(prior.cpc)} ← ${round(recent.cpc)}).`,
        ),
        severity: 'severe',
        date: rows[rows.length - 1]!.date,
      });
    }
    if (
      recent.impressions >= 1000 &&
      prior.impressions >= 1000 &&
      prior.ctr > 0 &&
      recent.ctr <= prior.ctr * 0.5
    ) {
      anomalies.push({
        ...msg(
          'ctr_drop',
          { ctr_recent_pct: round(recent.ctr * 100, 2), ctr_prior_pct: round(prior.ctr * 100, 2) },
          `Click-through rate halved in the last 3 days (${round(prior.ctr * 100, 2)}% → ${round(recent.ctr * 100, 2)}%).`,
          `انخفض معدل النقر إلى النصف في آخر ٣ أيام (${round(prior.ctr * 100, 2)}٪ ← ${round(recent.ctr * 100, 2)}٪).`,
        ),
        severity: 'warning',
        date: rows[rows.length - 1]!.date,
      });
    }
  }

  const last = rows[rows.length - 1]!;
  const deliveredBefore = rows.slice(0, -1).some((r) => r.impressions > 0);
  if (
    input.status === 'active' &&
    deliveredBefore &&
    last.impressions === 0 &&
    last.date >= dateOnly(new Date(input.now.getTime() - DAY_MS))
  ) {
    anomalies.push({
      ...msg(
        'zero_delivery_day',
        { date: last.date },
        `No delivery recorded on ${last.date} although the campaign is active.`,
        `لا عرض مسجل في ${last.date} رغم أن الحملة نشطة.`,
      ),
      severity: 'warning',
      date: last.date,
    });
  }
  return anomalies;
}

export function evaluateCampaignWarnings(input: {
  campaign: CampaignForAnalysis;
  metrics: AdMetricRow[];
  /** Brand history aggregate excluding this campaign; null when no history. */
  history: { ctr: number; cpc: number; cpm: number; roas: number; campaigns: number } | null;
  now: Date;
}): AdsAiWarningDraft[] {
  const { campaign, metrics, history, now } = input;
  if (campaign.status !== 'active') return [];
  const summary = aggregateAdMetrics(metrics);
  const bench = adBenchmarkFor(campaign.platform, campaign.objective);
  const today = dateOnly(now);
  const totalDays = Math.max(1, daysBetween(campaign.startDate, campaign.endDate) + 1);
  const elapsedDays = clamp(daysBetween(campaign.startDate, today) + 1, 0, totalDays);
  const elapsedFraction = elapsedDays / totalDays;
  const signals: AdsAiSignal[] = [];

  if (elapsedDays >= 2 && summary.impressions === 0) {
    signals.push(
      signal(
        msg(
          'no_delivery',
          { elapsed_days: elapsedDays },
          'Campaign is active but has no impressions yet. Check audience size, schedule and account status.',
          'الحملة نشطة لكن بلا أي ظهور بعد. تحقق من حجم الجمهور والجدولة وحالة الحساب.',
        ),
        'severe',
        'delivery',
        'impressions',
        0,
        null,
      ),
    );
  }

  if (summary.impressions >= 1000 && summary.ctr < bench.ctr * 0.6) {
    const severe = summary.ctr < bench.ctr * 0.35;
    signals.push(
      signal(
        msg(
          'low_ctr',
          { ctr_pct: round(summary.ctr * 100, 2), benchmark_pct: round(bench.ctr * 100, 2) },
          `CTR ${round(summary.ctr * 100, 2)}% is well below the ${campaign.objective} reference ${round(bench.ctr * 100, 2)}% — creative or audience mismatch is likely.`,
          `معدل النقر ${round(summary.ctr * 100, 2)}٪ أقل بكثير من مرجع ${campaign.objective} البالغ ${round(bench.ctr * 100, 2)}٪ — غالبًا عدم تطابق في التصميم أو الجمهور.`,
        ),
        severe ? 'severe' : 'warning',
        'creative',
        'ctr',
        summary.ctr,
        bench.ctr,
      ),
    );
  }

  const cpcReference = Math.max(bench.cpc, history && history.cpc > 0 ? history.cpc : 0);
  if (summary.clicks >= 30 && cpcReference > 0 && summary.cpc > cpcReference * 1.8) {
    signals.push(
      signal(
        msg(
          'high_cpc',
          { cpc: round(summary.cpc, 4), reference_cpc: round(cpcReference, 4) },
          `CPC ${round(summary.cpc)} is ${round(summary.cpc / cpcReference, 1)}× the reference ${round(cpcReference)} — audience competition or weak relevance.`,
          `تكلفة النقرة ${round(summary.cpc)} تعادل ${round(summary.cpc / cpcReference, 1)} ضعف المرجع ${round(cpcReference)} — منافسة على الجمهور أو صلة ضعيفة.`,
        ),
        summary.cpc > cpcReference * 2.5 ? 'severe' : 'warning',
        'audience',
        'cpc',
        summary.cpc,
        cpcReference,
      ),
    );
  }

  if (summary.impressions >= 1000 && summary.cpm > bench.cpm * 1.8) {
    signals.push(
      signal(
        msg(
          'high_cpm',
          { cpm: round(summary.cpm, 4), benchmark_cpm: round(bench.cpm, 4) },
          `CPM ${round(summary.cpm)} is well above the reference ${round(bench.cpm)} — the audience may be too narrow or contested.`,
          `تكلفة الألف ظهور ${round(summary.cpm)} أعلى بكثير من المرجع ${round(bench.cpm)} — قد يكون الجمهور ضيقًا جدًا أو متنافسًا عليه.`,
        ),
        summary.cpm > bench.cpm * 2.5 ? 'severe' : 'warning',
        'audience',
        'cpm',
        summary.cpm,
        bench.cpm,
      ),
    );
  }

  const conversionRate = summary.clicks > 0 ? summary.conversions / summary.clicks : 0;
  if (
    (campaign.objective === 'sales' || campaign.objective === 'leads') &&
    summary.clicks >= 100 &&
    conversionRate < bench.conversionRate * 0.5
  ) {
    signals.push(
      signal(
        msg(
          'low_conversion_rate',
          {
            conversion_rate_pct: round(conversionRate * 100, 2),
            benchmark_pct: round(bench.conversionRate * 100, 2),
          },
          `Conversion rate ${round(conversionRate * 100, 2)}% is under half the reference ${round(bench.conversionRate * 100, 2)}% — check the landing page / offer fit.`,
          `معدل التحويل ${round(conversionRate * 100, 2)}٪ أقل من نصف المرجع ${round(bench.conversionRate * 100, 2)}٪ — تحقق من صفحة الهبوط وملاءمة العرض.`,
        ),
        conversionRate < bench.conversionRate * 0.25 ? 'severe' : 'warning',
        'creative',
        'conversion_rate',
        conversionRate,
        bench.conversionRate,
      ),
    );
  }

  if (
    (campaign.objective === 'sales' || campaign.objective === 'leads') &&
    summary.spend >= 50 &&
    summary.roas < 1
  ) {
    signals.push(
      signal(
        msg(
          'low_roas',
          { roas: round(summary.roas, 2), spend: summary.spend },
          `ROAS ${round(summary.roas, 2)} after spending ${summary.spend} — revenue is not covering ad spend.`,
          `العائد على الإنفاق ${round(summary.roas, 2)} بعد إنفاق ${summary.spend} — الإيراد لا يغطي إنفاق الإعلان.`,
        ),
        summary.roas < 0.5 ? 'severe' : 'warning',
        'budget',
        'roas',
        summary.roas,
        bench.roas,
      ),
    );
  }

  if (campaign.budgetTotal > 0 && elapsedFraction >= 0.15) {
    const expectedSpend = campaign.budgetTotal * elapsedFraction;
    const paceRatio = expectedSpend > 0 ? summary.spend / expectedSpend : 0;
    if (paceRatio > 1.3) {
      signals.push(
        signal(
          msg(
            'spend_pace_fast',
            {
              pace_ratio: round(paceRatio, 2),
              spend_pct: round((summary.spend / campaign.budgetTotal) * 100),
            },
            `Spending ${round(paceRatio, 1)}× faster than the schedule pace; the budget may exhaust before the end date.`,
            `الإنفاق أسرع ${round(paceRatio, 1)} مرة من وتيرة الجدول؛ قد تنفد الميزانية قبل تاريخ الانتهاء.`,
          ),
          paceRatio > 1.6 ? 'severe' : 'warning',
          'budget',
          'spend_pace',
          paceRatio,
          1,
        ),
      );
    } else if (paceRatio < 0.4 && elapsedFraction >= 0.3 && summary.impressions > 0) {
      signals.push(
        signal(
          msg(
            'spend_pace_slow',
            { pace_ratio: round(paceRatio, 2) },
            'Spending far slower than schedule — audience may be too narrow or bids uncompetitive.',
            'الإنفاق أبطأ بكثير من الجدول — قد يكون الجمهور ضيقًا جدًا أو المزايدة غير تنافسية.',
          ),
          'info',
          'schedule',
          'spend_pace',
          paceRatio,
          1,
        ),
      );
    }
  }

  const warnings: AdsAiWarningDraft[] = [];
  if (signals.length) {
    const severity = maxSeverity(signals);
    const areas = [...new Set(signals.map((s) => s.area))];
    const actions: AdsAiRecommendedAction[] = [];
    if (severity === 'severe') actions.push(recommendedAction('pause_campaign'));
    if (signals.some((s) => s.code === 'spend_pace_fast' || s.code === 'high_cpc')) {
      actions.push(recommendedAction('reduce_daily_budget', { pct: 20 }));
    }
    if (signals.some((s) => s.area === 'creative')) {
      actions.push(recommendedAction('create_variant_draft'));
      actions.push(recommendedAction('refresh_creative_draft'));
    }
    if (signals.some((s) => s.code === 'high_cpc' || s.code === 'high_cpm')) {
      actions.push(recommendedAction('narrow_audience_draft'));
    }
    if (signals.some((s) => s.code === 'spend_pace_slow' || s.code === 'no_delivery')) {
      actions.push(recommendedAction('widen_audience_draft'));
    }
    if (!actions.length) actions.push(recommendedAction('create_variant_draft'));
    const areaEn = areas.join(', ');
    const areaAr = areas
      .map(
        (a) =>
          ({
            creative: 'التصميم',
            audience: 'الجمهور',
            budget: 'الميزانية',
            schedule: 'الجدولة',
            delivery: 'العرض',
          })[a],
      )
      .join('، ');
    warnings.push({
      code: 'underperformance',
      severity,
      signals,
      actions,
      analysis_en: `Likely problem area(s): ${areaEn}. Nothing changes until you approve an action.`,
      analysis_ar: `منطقة المشكلة المرجحة: ${areaAr}. لا يتغير شيء حتى تعتمد إجراءً.`,
    });
  }

  for (const anomaly of detectAdAnomalies({
    metrics,
    budgetTotal: campaign.budgetTotal,
    endDate: campaign.endDate,
    status: campaign.status,
    now,
  })) {
    const actions: AdsAiRecommendedAction[] = [];
    if (anomaly.severity === 'severe') actions.push(recommendedAction('pause_campaign'));
    if (anomaly.code === 'spend_spike' || anomaly.code === 'early_budget_exhaustion') {
      actions.push(recommendedAction('reduce_daily_budget', { pct: 20 }));
    }
    if (anomaly.code === 'ctr_drop' || anomaly.code === 'cpc_doubling') {
      actions.push(recommendedAction('create_variant_draft'));
      actions.push(recommendedAction('narrow_audience_draft'));
    }
    if (anomaly.code === 'zero_delivery_day')
      actions.push(recommendedAction('widen_audience_draft'));
    warnings.push({
      code: `anomaly_${anomaly.code}`,
      severity: anomaly.severity,
      signals: [signal(anomaly, anomaly.severity, 'budget', anomaly.code, 0, null)],
      actions: actions.length ? actions : [recommendedAction('create_variant_draft')],
      analysis_en: 'Anomaly detected against this campaign’s own recent history.',
      analysis_ar: 'رُصد شذوذ مقارنة بسجل هذه الحملة الأخير.',
    });
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Safe apply planning (never resume, never increase spend)
// ---------------------------------------------------------------------------

export type AdsAiActionPlan =
  | { ok: true; kind: 'pause' }
  | {
      ok: true;
      kind: 'reduce_daily_budget';
      new_daily_budget: number;
      previous_daily_budget: number;
    }
  | { ok: true; kind: 'create_variant_draft'; angle: string }
  | {
      ok: true;
      kind: 'create_audience_draft';
      audience: AdAudience;
      budget_total: number;
      budget_daily: number | null;
    }
  | { ok: false; code: 'unsafe_action' | 'not_applicable'; message_en: string; message_ar: string };

export function planAdsAiAction(input: {
  action: string;
  campaign: CampaignForAnalysis;
  spentSoFar: number;
}): AdsAiActionPlan {
  const { campaign } = input;
  if (!isAdsAiAction(input.action)) {
    return {
      ok: false,
      code: 'unsafe_action',
      message_en: `Action “${input.action}” is not an approved safe action. AI recommendations can never resume delivery or increase spend.`,
      message_ar: `الإجراء «${input.action}» ليس إجراءً آمنًا معتمدًا. توصيات الذكاء لا تستأنف العرض ولا تزيد الإنفاق أبدًا.`,
    };
  }
  switch (input.action) {
    case 'pause_campaign':
      if (campaign.status !== 'active') {
        return {
          ok: false,
          code: 'not_applicable',
          message_en: 'Only an active campaign can be paused.',
          message_ar: 'يمكن إيقاف حملة نشطة فقط.',
        };
      }
      return { ok: true, kind: 'pause' };
    case 'reduce_daily_budget': {
      const totalDays = Math.max(1, daysBetween(campaign.startDate, campaign.endDate) + 1);
      const currentDaily = campaign.budgetDaily ?? round(campaign.budgetTotal / totalDays);
      const reduced = round(Math.max(1, currentDaily * 0.8));
      if (reduced >= currentDaily) {
        return {
          ok: false,
          code: 'not_applicable',
          message_en: 'Daily budget is already at the minimum; nothing to reduce.',
          message_ar: 'الميزانية اليومية عند الحد الأدنى أصلًا؛ لا شيء لخفضه.',
        };
      }
      return {
        ok: true,
        kind: 'reduce_daily_budget',
        new_daily_budget: reduced,
        previous_daily_budget: currentDaily,
      };
    }
    case 'create_variant_draft':
      return { ok: true, kind: 'create_variant_draft', angle: 'direct_benefit' };
    case 'refresh_creative_draft':
      return { ok: true, kind: 'create_variant_draft', angle: 'refresh' };
    case 'narrow_audience_draft':
    case 'widen_audience_draft': {
      const remaining = round(campaign.budgetTotal - input.spentSoFar);
      if (remaining <= 0) {
        return {
          ok: false,
          code: 'not_applicable',
          message_en: 'No approved budget remains, so no draft copy can be created.',
          message_ar: 'لا ميزانية معتمدة متبقية، فلا يمكن إنشاء نسخة مسودة.',
        };
      }
      const a = campaign.audience;
      const audience: AdAudience =
        input.action === 'narrow_audience_draft'
          ? {
              locations: a.locations,
              ageMin: Math.max(a.ageMin, 25),
              ageMax: Math.min(a.ageMax, 44),
              genders: a.genders,
              interests: a.interests.slice(0, 3),
              languages: a.languages,
            }
          : {
              locations: a.locations,
              ageMin: 18,
              ageMax: 65,
              genders: ['all'],
              interests: a.interests,
              languages: a.languages,
            };
      if (audience.ageMin > audience.ageMax) {
        audience.ageMin = a.ageMin;
        audience.ageMax = a.ageMax;
      }
      // Draft budget is capped at the unspent remainder of the approved
      // budget: applying a recommendation can never authorize new spend.
      return {
        ok: true,
        kind: 'create_audience_draft',
        audience,
        budget_total: remaining,
        budget_daily:
          campaign.budgetDaily === null ? null : Math.min(campaign.budgetDaily, remaining),
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Forecast, patterns, allocation
// ---------------------------------------------------------------------------

export type CampaignHistorySummary = {
  campaignId: string;
  platform: AdPlatform;
  objective: AdObjective;
  status: string;
  mode: string | null;
  /** demo | platform | mixed — where the metrics came from. */
  source: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  interests: string[];
  hookType: string | null;
  ctaType: string | null;
};

export type AdsForecast = {
  platform: AdPlatform;
  objective: AdObjective;
  budget_total: number;
  duration_days: number;
  predicted: {
    impressions: number;
    clicks: number;
    conversions: number;
    revenue: number;
    ctr: number;
    cpc: number;
    cpm: number;
    roas: number;
  };
  range: { impressions: [number, number]; clicks: [number, number]; conversions: [number, number] };
  confidence: 'low' | 'medium' | 'high';
  confidence_score: number;
  data_basis: {
    campaigns_used: number;
    spend_basis: number;
    sources: { demo: number; platform: number };
    fallback: 'benchmark' | null;
    label_en: string;
    label_ar: string;
  };
};

export function forecastNextCampaign(input: {
  history: CampaignHistorySummary[];
  platform: AdPlatform;
  objective: AdObjective;
  budgetTotal: number;
  durationDays: number;
}): AdsForecast {
  const usable = input.history.filter((h) => h.spend > 0 && h.impressions > 0);
  const tiers: CampaignHistorySummary[][] = [
    usable.filter((h) => h.platform === input.platform && h.objective === input.objective),
    usable.filter((h) => h.platform === input.platform),
    usable.filter((h) => h.objective === input.objective),
    usable,
  ];
  const chosen = tiers.find((t) => t.length > 0) ?? [];
  const bench = adBenchmarkFor(input.platform, input.objective);

  let ctr = bench.ctr;
  let cpm = bench.cpm;
  let conversionRate = bench.conversionRate;
  let roas = bench.roas;
  let spendBasis = 0;
  if (chosen.length) {
    const totals = chosen.reduce(
      (acc, h) => ({
        spend: acc.spend + h.spend,
        impressions: acc.impressions + h.impressions,
        clicks: acc.clicks + h.clicks,
        conversions: acc.conversions + h.conversions,
        revenue: acc.revenue + h.revenue,
      }),
      { spend: 0, impressions: 0, clicks: 0, conversions: 0, revenue: 0 },
    );
    spendBasis = round(totals.spend);
    ctr = totals.impressions > 0 ? totals.clicks / totals.impressions : bench.ctr;
    cpm = totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : bench.cpm;
    conversionRate = totals.clicks > 0 ? totals.conversions / totals.clicks : bench.conversionRate;
    roas = totals.spend > 0 ? totals.revenue / totals.spend : bench.roas;
    // Blend thin history toward the benchmark so one small campaign cannot
    // produce a wild forecast (deterministic shrinkage).
    const weight = clamp(spendBasis / (spendBasis + 200), 0, 0.9);
    ctr = ctr * weight + bench.ctr * (1 - weight);
    cpm = cpm * weight + bench.cpm * (1 - weight);
    conversionRate = conversionRate * weight + bench.conversionRate * (1 - weight);
    roas = roas * weight + bench.roas * (1 - weight);
  }

  const budget = Math.max(0, input.budgetTotal);
  const impressions = cpm > 0 ? Math.round((budget / cpm) * 1000) : 0;
  const clicks = Math.round(impressions * ctr);
  const conversions = Math.round(clicks * conversionRate);
  const revenue = round(budget * roas);
  const demoCount = chosen.filter((h) => h.source === 'demo').length;
  const platformCount = chosen.length - demoCount;
  const confidenceScore = round(
    clamp(
      chosen.length * 0.18 + Math.min(0.4, spendBasis / 1000) + (platformCount > 0 ? 0.2 : 0),
      0.05,
      0.95,
    ),
    2,
  );
  const confidence: AdsForecast['confidence'] =
    confidenceScore >= 0.65 ? 'high' : confidenceScore >= 0.35 ? 'medium' : 'low';
  const spread = confidence === 'high' ? 0.25 : confidence === 'medium' ? 0.4 : 0.6;
  const range = (v: number): [number, number] => [
    Math.round(v * (1 - spread)),
    Math.round(v * (1 + spread)),
  ];

  return {
    platform: input.platform,
    objective: input.objective,
    budget_total: budget,
    duration_days: input.durationDays,
    predicted: {
      impressions,
      clicks,
      conversions,
      revenue,
      ctr: round(ctr, 6),
      cpc: clicks > 0 ? round(budget / clicks, 4) : 0,
      cpm: round(cpm, 4),
      roas: round(roas, 4),
    },
    range: {
      impressions: range(impressions),
      clicks: range(clicks),
      conversions: range(conversions),
    },
    confidence,
    confidence_score: confidenceScore,
    data_basis: {
      campaigns_used: chosen.length,
      spend_basis: spendBasis,
      sources: { demo: demoCount, platform: platformCount },
      fallback: chosen.length ? null : 'benchmark',
      label_en: chosen.length
        ? `Based on ${chosen.length} past campaign(s) (${platformCount} platform, ${demoCount} demo) blended with objective benchmarks.`
        : 'No campaign history yet; based on objective benchmarks only.',
      label_ar: chosen.length
        ? `مبني على ${chosen.length} حملة سابقة (${platformCount} من المنصة، ${demoCount} تجريبية) ممزوجة بمرجعيات الهدف.`
        : 'لا سجل حملات بعد؛ مبني على مرجعيات الهدف فقط.',
    },
  };
}

function efficiencyScore(h: CampaignHistorySummary): number {
  const bench = adBenchmarkFor(h.platform, h.objective);
  const ctr = h.impressions > 0 ? h.clicks / h.impressions : 0;
  const roas = h.spend > 0 ? h.revenue / h.spend : 0;
  const convRate = h.clicks > 0 ? h.conversions / h.clicks : 0;
  return round(
    clamp(ctr / bench.ctr, 0, 3) * 40 +
      clamp(roas / Math.max(0.1, bench.roas), 0, 3) * 40 +
      clamp(convRate / bench.conversionRate, 0, 3) * 20,
    1,
  );
}

export type AdsPatterns = {
  best_platform: { platform: AdPlatform; score: number; campaigns: number } | null;
  best_objective: { objective: AdObjective; score: number; campaigns: number } | null;
  best_audience_interest: { interest: string; score: number; campaigns: number } | null;
  best_message_hook: { hook_type: string; score: number; campaigns: number } | null;
  ranked_campaigns: Array<{
    campaign_id: string;
    score: number;
    platform: AdPlatform;
    objective: AdObjective;
  }>;
};

function bestGroup<K extends string>(
  history: CampaignHistorySummary[],
  keysOf: (h: CampaignHistorySummary) => K[],
): { key: K; score: number; campaigns: number } | null {
  const groups = new Map<K, { weighted: number; spend: number; campaigns: number }>();
  for (const h of history) {
    if (h.spend <= 0) continue;
    for (const key of keysOf(h)) {
      const g = groups.get(key) ?? { weighted: 0, spend: 0, campaigns: 0 };
      g.weighted += efficiencyScore(h) * h.spend;
      g.spend += h.spend;
      g.campaigns += 1;
      groups.set(key, g);
    }
  }
  let best: { key: K; score: number; campaigns: number } | null = null;
  for (const [key, g] of groups) {
    const score = round(g.weighted / Math.max(1, g.spend), 1);
    if (!best || score > best.score) best = { key, score, campaigns: g.campaigns };
  }
  return best;
}

export function crossCampaignPatterns(history: CampaignHistorySummary[]): AdsPatterns {
  const platform = bestGroup(history, (h) => [h.platform]);
  const objective = bestGroup(history, (h) => [h.objective]);
  const interest = bestGroup(history, (h) => h.interests);
  const hook = bestGroup(history, (h) => (h.hookType ? [h.hookType] : []));
  return {
    best_platform: platform
      ? { platform: platform.key, score: platform.score, campaigns: platform.campaigns }
      : null,
    best_objective: objective
      ? { objective: objective.key, score: objective.score, campaigns: objective.campaigns }
      : null,
    best_audience_interest: interest
      ? { interest: interest.key, score: interest.score, campaigns: interest.campaigns }
      : null,
    best_message_hook: hook
      ? { hook_type: hook.key, score: hook.score, campaigns: hook.campaigns }
      : null,
    ranked_campaigns: history
      .filter((h) => h.spend > 0)
      .map((h) => ({
        campaign_id: h.campaignId,
        score: efficiencyScore(h),
        platform: h.platform,
        objective: h.objective,
      }))
      .sort((a, b) => b.score - a.score),
  };
}

export type BudgetAllocationSuggestion = {
  total_budget: number;
  allocations: Array<{
    platform: AdPlatform;
    objective: AdObjective;
    share_pct: number;
    amount: number;
    rationale_en: string;
    rationale_ar: string;
  }>;
  in_flight_reallocation: Array<{
    from_campaign_id: string;
    to_campaign_id: string;
    shift_pct: number;
    rationale_en: string;
    rationale_ar: string;
    requires_approval: true;
  }>;
};

export function suggestBudgetAllocation(input: {
  history: CampaignHistorySummary[];
  totalBudget: number;
}): BudgetAllocationSuggestion {
  const combos = new Map<
    string,
    { platform: AdPlatform; objective: AdObjective; weighted: number; spend: number }
  >();
  for (const h of input.history) {
    if (h.spend <= 0) continue;
    const key = `${h.platform}:${h.objective}`;
    const combo = combos.get(key) ?? {
      platform: h.platform,
      objective: h.objective,
      weighted: 0,
      spend: 0,
    };
    combo.weighted += efficiencyScore(h) * h.spend;
    combo.spend += h.spend;
    combos.set(key, combo);
  }
  let entries = [...combos.values()].map((c) => ({
    platform: c.platform,
    objective: c.objective,
    score: Math.max(10, c.weighted / Math.max(1, c.spend)),
  }));
  if (!entries.length) {
    entries = [
      { platform: 'meta' as AdPlatform, objective: 'traffic' as AdObjective, score: 50 },
      { platform: 'tiktok' as AdPlatform, objective: 'engagement' as AdObjective, score: 40 },
    ];
  }
  entries.sort((a, b) => b.score - a.score);
  entries = entries.slice(0, 4);
  const totalScore = entries.reduce((t, e) => t + e.score, 0);
  const minShare = entries.length > 1 ? 10 : 100;
  const maxShare = entries.length > 1 ? 60 : 100;
  let shares = entries.map((e) => (e.score / totalScore) * 100);
  // Water-filling: clamp to [min,max], redistribute the residual over the
  // still-uncapped entries, repeat until shares sum to 100 within caps.
  for (let iter = 0; iter < 10; iter += 1) {
    shares = shares.map((s) => clamp(s, minShare, maxShare));
    const residual = 100 - shares.reduce((t, s) => t + s, 0);
    if (Math.abs(residual) < 0.01) break;
    const free = shares
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => (residual > 0 ? s < maxShare : s > minShare));
    if (!free.length) break;
    const freeScore = free.reduce((t, f) => t + entries[f.i]!.score, 0);
    for (const f of free) {
      shares[f.i] = shares[f.i]! + residual * (entries[f.i]!.score / freeScore);
    }
  }
  shares = shares.map((s) => round(clamp(s, minShare, maxShare), 1));
  // Fix rounding drift on an entry that stays within caps.
  const drift = round(100 - shares.reduce((t, s) => t + s, 0), 1);
  if (drift !== 0) {
    const idx = shares.findIndex((s) => s + drift >= minShare && s + drift <= maxShare);
    if (idx >= 0) shares[idx] = round(shares[idx]! + drift, 1);
  }

  const ranked = crossCampaignPatterns(input.history).ranked_campaigns;
  const activeIds = new Set(
    input.history.filter((h) => h.status === 'active' && h.spend > 0).map((h) => h.campaignId),
  );
  const activeRanked = ranked.filter((r) => activeIds.has(r.campaign_id));
  const inFlight: BudgetAllocationSuggestion['in_flight_reallocation'] = [];
  if (activeRanked.length >= 2) {
    const best = activeRanked[0]!;
    const worst = activeRanked[activeRanked.length - 1]!;
    if (best.score >= worst.score * 1.5 && worst.score < 70) {
      inFlight.push({
        from_campaign_id: worst.campaign_id,
        to_campaign_id: best.campaign_id,
        shift_pct: 20,
        rationale_en:
          'The strongest active campaign is at least 1.5× as efficient as the weakest; consider shifting 20% of its remaining daily budget. Nothing moves until you approve.',
        rationale_ar:
          'أقوى حملة نشطة أكفأ بما لا يقل عن ١٫٥ ضعف أضعفها؛ فكّر في نقل ٢٠٪ من ميزانيتها اليومية المتبقية. لا يتحرك شيء حتى تعتمد.',
        requires_approval: true,
      });
    }
  }

  return {
    total_budget: input.totalBudget,
    allocations: entries.map((e, i) => ({
      platform: e.platform,
      objective: e.objective,
      share_pct: shares[i]!,
      amount: round((input.totalBudget * shares[i]!) / 100),
      rationale_en: input.history.some((h) => h.spend > 0)
        ? `Efficiency score ${round(e.score)} from past ${e.platform}/${e.objective} campaigns.`
        : 'Starter split until campaign history exists.',
      rationale_ar: input.history.some((h) => h.spend > 0)
        ? `درجة كفاءة ${round(e.score)} من حملات ${e.platform}/${e.objective} السابقة.`
        : 'تقسيم بداية حتى يتوفر سجل حملات.',
    })),
    in_flight_reallocation: inFlight,
  };
}

// ---------------------------------------------------------------------------
// Listening context + alerts
// ---------------------------------------------------------------------------

export type SentimentSummary = {
  total: number;
  positive: number;
  neutral: number;
  negative: number;
  positive_share: number;
  negative_share: number;
  negative_wave: boolean;
};

export function summarizeSentiment(counts: {
  positive: number;
  neutral: number;
  negative: number;
}): SentimentSummary {
  const total = counts.positive + counts.neutral + counts.negative;
  const negativeShare = total > 0 ? counts.negative / total : 0;
  return {
    total,
    ...counts,
    positive_share: total > 0 ? round(counts.positive / total, 4) : 0,
    negative_share: round(negativeShare, 4),
    negative_wave: total >= 20 && negativeShare >= 0.4,
  };
}

export type ListeningAlertDraft = AdsAiMessage & {
  severity: AdsAiSeverity;
  kind: 'trend' | 'topic' | 'competitor' | 'sentiment';
  term: string | null;
  suggested_action: 'promote_related_content' | 'pause_and_review' | 'monitor';
};

export function buildListeningAlerts(input: {
  trends: Array<{
    term: string;
    changePct: number | null;
    recent: number | null;
    rising: string[];
  }>;
  clusters: Array<{
    label: string;
    kind: string;
    trend: string;
    trendPct: number | null;
    mentions: number;
    positive: number;
    negative: number;
    engagement: number;
  }>;
  brandSentiment: SentimentSummary;
  competitorSentiment: SentimentSummary;
}): ListeningAlertDraft[] {
  const alerts: ListeningAlertDraft[] = [];
  for (const trend of input.trends) {
    if ((trend.changePct ?? 0) >= 25) {
      alerts.push({
        ...msg(
          'trend_rising',
          { term: trend.term, change_pct: trend.changePct ?? 0 },
          `Search interest in “${trend.term}” is up ${trend.changePct}% — a timely moment to promote related content.`,
          `اهتمام البحث بـ«${trend.term}» ارتفع ${trend.changePct}٪ — لحظة مناسبة لترويج محتوى ذي صلة.`,
        ),
        severity: (trend.changePct ?? 0) >= 60 ? 'warning' : 'info',
        kind: 'trend',
        term: trend.term,
        suggested_action: 'promote_related_content',
      });
    }
  }
  for (const cluster of input.clusters) {
    if (cluster.trend === 'up' && cluster.mentions >= 10 && cluster.positive >= cluster.negative) {
      alerts.push({
        ...msg(
          'topic_momentum',
          { label: cluster.label, mentions: cluster.mentions, trend_pct: cluster.trendPct ?? 0 },
          `Conversation about “${cluster.label}” is growing (${cluster.mentions} mentions) with mostly positive sentiment.`,
          `الحوار حول «${cluster.label}» ينمو (${cluster.mentions} ذكر) بمشاعر إيجابية غالبًا.`,
        ),
        severity: 'info',
        kind: 'topic',
        term: cluster.label,
        suggested_action: 'promote_related_content',
      });
    }
    if (cluster.kind === 'COMPLAINT' && cluster.mentions >= 10 && cluster.trend === 'up') {
      alerts.push({
        ...msg(
          'complaint_wave',
          { label: cluster.label, mentions: cluster.mentions },
          `Complaints about “${cluster.label}” are rising (${cluster.mentions} mentions). Review before promoting.`,
          `الشكاوى حول «${cluster.label}» ترتفع (${cluster.mentions} ذكر). راجع قبل الترويج.`,
        ),
        severity: 'severe',
        kind: 'sentiment',
        term: cluster.label,
        suggested_action: 'pause_and_review',
      });
    }
  }
  if (input.brandSentiment.negative_wave) {
    alerts.push({
      ...msg(
        'negative_wave',
        {
          negative_share_pct: round(input.brandSentiment.negative_share * 100),
          mentions: input.brandSentiment.total,
        },
        `${round(input.brandSentiment.negative_share * 100)}% of recent brand mentions are negative. Promoting now may amplify criticism.`,
        `${round(input.brandSentiment.negative_share * 100)}٪ من إشارات العلامة الأخيرة سلبية. الترويج الآن قد يضخّم الانتقاد.`,
      ),
      severity: 'severe',
      kind: 'sentiment',
      term: null,
      suggested_action: 'pause_and_review',
    });
  } else if (input.brandSentiment.total >= 20 && input.brandSentiment.positive_share >= 0.6) {
    alerts.push({
      ...msg(
        'positive_sentiment_moment',
        { positive_share_pct: round(input.brandSentiment.positive_share * 100) },
        `${round(input.brandSentiment.positive_share * 100)}% of recent brand mentions are positive — good moment to amplify.`,
        `${round(input.brandSentiment.positive_share * 100)}٪ من إشارات العلامة الأخيرة إيجابية — لحظة جيدة للتضخيم.`,
      ),
      severity: 'info',
      kind: 'sentiment',
      term: null,
      suggested_action: 'promote_related_content',
    });
  }
  if (input.competitorSentiment.total >= 20 && input.competitorSentiment.negative_share >= 0.45) {
    alerts.push({
      ...msg(
        'competitor_negative_sentiment',
        { negative_share_pct: round(input.competitorSentiment.negative_share * 100) },
        `Competitor mentions are ${round(input.competitorSentiment.negative_share * 100)}% negative — an opening to promote your alternative.`,
        `إشارات المنافسين سلبية بنسبة ${round(input.competitorSentiment.negative_share * 100)}٪ — فرصة لترويج بديلك.`,
      ),
      severity: 'info',
      kind: 'competitor',
      term: null,
      suggested_action: 'promote_related_content',
    });
  }
  return alerts.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

// ---------------------------------------------------------------------------
// Copy variants (deterministic templates; AI may enrich upstream)
// ---------------------------------------------------------------------------

export const AD_VARIANT_ANGLES = [
  'direct_benefit',
  'question_hook',
  'problem_solution',
  'social_proof',
  'offer',
  'curiosity',
  'refresh',
] as const;
export type AdVariantAngle = (typeof AD_VARIANT_ANGLES)[number];

export type AdCopyVariantDraft = {
  angle: AdVariantAngle;
  headline: string;
  primary_text: string;
  cta: string;
  language: 'en' | 'ar';
  source: 'template' | 'ai';
};

function firstSentence(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const sentence = clean.split(/(?<=[.!؟?])\s/)[0] ?? clean;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trim()}…` : sentence;
}

export function generateCopyVariants(input: {
  brandName: string;
  baseTitle: string | null;
  baseCaption: string | null;
  objective: AdObjective;
  destinationType: 'url' | 'whatsapp';
  language: 'en' | 'ar';
  count: number;
  toneOfVoice?: string;
  messaging?: string;
}): AdCopyVariantDraft[] {
  const ar = input.language === 'ar';
  const brand = input.brandName.trim() || (ar ? 'علامتنا' : 'Our brand');
  const base = (input.baseCaption || input.baseTitle || input.messaging || '').trim();
  const snippet = base ? firstSentence(base, 140) : '';
  const titleSnippet = input.baseTitle ? firstSentence(input.baseTitle, 60) : '';
  const hasOffer = /%|خصم|عرض|offer|discount|sale/i.test(base);
  const cta = ar
    ? input.destinationType === 'whatsapp'
      ? 'أرسل رسالة واتساب'
      : input.objective === 'sales'
        ? 'تسوّق الآن'
        : input.objective === 'leads'
          ? 'احجز الآن'
          : 'اعرف المزيد'
    : input.destinationType === 'whatsapp'
      ? 'Send WhatsApp message'
      : input.objective === 'sales'
        ? 'Shop now'
        : input.objective === 'leads'
          ? 'Book now'
          : 'Learn more';

  const templates: Record<AdVariantAngle, () => { headline: string; primary: string }> = {
    direct_benefit: () => ({
      headline: titleSnippet || (ar ? `${brand} — جرّب الفرق` : `${brand} — feel the difference`),
      primary:
        snippet ||
        (ar ? `اكتشف ما يقدمه ${brand} لك اليوم.` : `Discover what ${brand} can do for you today.`),
    }),
    question_hook: () => ({
      headline: ar ? `هل جرّبت ${brand} بعد؟` : `Have you tried ${brand} yet?`,
      primary:
        snippet ||
        (ar
          ? `سؤال بسيط: ما الذي يمنعك من تجربة ${brand} اليوم؟`
          : `One simple question: what is stopping you from trying ${brand} today?`),
    }),
    problem_solution: () => ({
      headline: ar ? `الحل يبدأ مع ${brand}` : `The solution starts with ${brand}`,
      primary: snippet
        ? ar
          ? `${snippet} — هذا ما صُمم ${brand} من أجله.`
          : `${snippet} — that is exactly what ${brand} is made for.`
        : ar
          ? `مهما كانت المشكلة، ${brand} هنا ليساعدك.`
          : `Whatever the problem, ${brand} is here to help.`,
    }),
    social_proof: () => ({
      headline: ar ? `لماذا يختار العملاء ${brand}` : `Why customers choose ${brand}`,
      primary:
        snippet ||
        (ar
          ? `انضم إلى من اختاروا ${brand} واكتشف السبب بنفسك.`
          : `Join the people who chose ${brand} and see why for yourself.`),
    }),
    offer: () =>
      hasOffer
        ? {
            headline: titleSnippet || (ar ? `عرض ${brand} الحالي` : `Current ${brand} offer`),
            primary: snippet,
          }
        : templates.direct_benefit(),
    curiosity: () => ({
      headline: ar ? `شيء جديد من ${brand}` : `Something new from ${brand}`,
      primary:
        snippet ||
        (ar
          ? `لدينا ما يستحق أن تراه من ${brand}. اضغط لتعرف المزيد.`
          : `We have something worth seeing from ${brand}. Tap to find out more.`),
    }),
    refresh: () => ({
      headline: titleSnippet || (ar ? `${brand} بصورة جديدة` : `${brand}, refreshed`),
      primary: snippet
        ? ar
          ? `نفس الجودة، رسالة أوضح: ${snippet}`
          : `Same quality, clearer message: ${snippet}`
        : ar
          ? `رسالة محدّثة من ${brand} — اكتشف الجديد.`
          : `An updated message from ${brand} — see what is new.`,
    }),
  };

  const count = clamp(Math.round(input.count) || 3, 1, 6);
  const angles: AdVariantAngle[] = [
    'direct_benefit',
    'question_hook',
    'problem_solution',
    'social_proof',
    'offer',
    'curiosity',
  ];
  return angles.slice(0, count).map((angle) => {
    const { headline, primary } = templates[angle]();
    return {
      angle,
      headline: headline.slice(0, 90),
      primary_text: primary.slice(0, 280),
      cta,
      language: input.language,
      source: 'template' as const,
    };
  });
}

export type VariantPerformance = {
  id: string;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
};

export function rankCopyVariants(variants: VariantPerformance[]): {
  winner_id: string | null;
  confidence: 'insufficient_data' | 'low' | 'medium' | 'high';
  reason_en: string;
  reason_ar: string;
  ranking: Array<{
    id: string;
    score: number;
    ctr: number;
    cpc: number;
    roas: number;
    conversion_rate: number;
  }>;
} {
  const ranking = variants
    .map((v) => {
      const derived = deriveAdMetrics({
        impressions: v.impressions,
        reach: 0,
        clicks: v.clicks,
        spend: v.spend,
        conversions: v.conversions,
        revenue: v.revenue,
      });
      const conversionRate = v.clicks > 0 ? v.conversions / v.clicks : 0;
      const score = round(
        derived.ctr * 4000 + conversionRate * 300 + Math.min(derived.roas, 5) * 8,
        2,
      );
      return {
        id: v.id,
        score,
        ctr: derived.ctr,
        cpc: derived.cpc,
        roas: derived.roas,
        conversion_rate: round(conversionRate, 6),
        impressions: v.impressions,
        clicks: v.clicks,
      };
    })
    .sort((a, b) => b.score - a.score);
  const top = ranking[0];
  const second = ranking[1];
  const enough = top && (top.impressions >= 500 || top.clicks >= 30);
  if (!top || !enough) {
    return {
      winner_id: null,
      confidence: 'insufficient_data',
      reason_en:
        'Not enough delivery yet to pick a winner (needs ~500 impressions or 30 clicks on the leader).',
      reason_ar: 'لا عرض كافٍ بعد لاختيار فائز (يحتاج القائد نحو ٥٠٠ ظهور أو ٣٠ نقرة).',
      ranking: ranking.map(({ impressions: _i, clicks: _c, ...rest }) => rest),
    };
  }
  const margin = second && second.score > 0 ? top.score / second.score : 2;
  const confidence = margin >= 1.5 ? 'high' : margin >= 1.2 ? 'medium' : 'low';
  return {
    winner_id: top.id,
    confidence,
    reason_en: `Leading variant scores ${top.score} vs ${second?.score ?? 0} for the runner-up.`,
    reason_ar: `النسخة المتقدمة درجتها ${top.score} مقابل ${second?.score ?? 0} للوصيفة.`,
    ranking: ranking.map(({ impressions: _i, clicks: _c, ...rest }) => rest),
  };
}

// ---------------------------------------------------------------------------
// Insights narrative (deterministic template)
// ---------------------------------------------------------------------------

export function buildInsightsNarrative(input: {
  brandName: string;
  activeCampaigns: number;
  totalCampaigns: number;
  spend: number;
  currency: string;
  ctr: number;
  roas: number;
  severeWarnings: number;
  warningCount: number;
  patterns: AdsPatterns;
  forecast: AdsForecast;
  dataSources: { demo: number; platform: number };
}): { en: string; ar: string; bullets_en: string[]; bullets_ar: string[] } {
  const bullets_en: string[] = [];
  const bullets_ar: string[] = [];
  if (input.patterns.best_platform) {
    bullets_en.push(
      `Best platform so far: ${input.patterns.best_platform.platform} (efficiency ${input.patterns.best_platform.score}).`,
    );
    bullets_ar.push(
      `أفضل منصة حتى الآن: ${input.patterns.best_platform.platform} (كفاءة ${input.patterns.best_platform.score}).`,
    );
  }
  if (input.patterns.best_audience_interest) {
    bullets_en.push(`Best audience interest: “${input.patterns.best_audience_interest.interest}”.`);
    bullets_ar.push(`أفضل اهتمام جمهور: «${input.patterns.best_audience_interest.interest}».`);
  }
  if (input.patterns.best_message_hook) {
    bullets_en.push(`Best message hook: ${input.patterns.best_message_hook.hook_type}.`);
    bullets_ar.push(`أفضل خطاف رسالة: ${input.patterns.best_message_hook.hook_type}.`);
  }
  bullets_en.push(
    `Next-campaign forecast (${input.forecast.platform}/${input.forecast.objective}, ${input.forecast.budget_total} ${input.currency}): ~${input.forecast.predicted.impressions} impressions, ~${input.forecast.predicted.clicks} clicks, confidence ${input.forecast.confidence}. ${input.forecast.data_basis.label_en}`,
  );
  bullets_ar.push(
    `توقع الحملة التالية (${input.forecast.platform}/${input.forecast.objective}، ${input.forecast.budget_total} ${input.currency}): نحو ${input.forecast.predicted.impressions} ظهور و${input.forecast.predicted.clicks} نقرة، الثقة ${input.forecast.confidence}. ${input.forecast.data_basis.label_ar}`,
  );
  if (input.severeWarnings > 0) {
    bullets_en.push(
      `${input.severeWarnings} severe warning(s) need a decision; nothing changes without your approval.`,
    );
    bullets_ar.push(`${input.severeWarnings} تحذير شديد يحتاج قرارًا؛ لا يتغير شيء دون اعتمادك.`);
  }
  const sourceNoteEn =
    input.dataSources.platform === 0 && input.dataSources.demo > 0
      ? ' Metrics are demo-simulated until a live ad account is connected.'
      : '';
  const sourceNoteAr =
    input.dataSources.platform === 0 && input.dataSources.demo > 0
      ? ' المقاييس محاكاة تجريبية حتى يُربط حساب إعلاني حي.'
      : '';
  return {
    en:
      `${input.brandName}: ${input.activeCampaigns} active of ${input.totalCampaigns} campaigns, ` +
      `spend ${round(input.spend)} ${input.currency}, CTR ${round(input.ctr * 100, 2)}%, ROAS ${round(input.roas, 2)}. ` +
      `${input.warningCount} open warning(s).${sourceNoteEn}`,
    ar:
      `${input.brandName}: ${input.activeCampaigns} حملة نشطة من ${input.totalCampaigns}، ` +
      `الإنفاق ${round(input.spend)} ${input.currency}، معدل النقر ${round(input.ctr * 100, 2)}٪، العائد ${round(input.roas, 2)}. ` +
      `${input.warningCount} تحذير مفتوح.${sourceNoteAr}`,
    bullets_en,
    bullets_ar,
  };
}
