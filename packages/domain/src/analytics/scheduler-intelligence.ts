/**
 * Scheduler intelligence — deterministic, approval-only, written in-house.
 *
 * Multi-platform posting slots + queue fill, bulk-reschedule proposals,
 * cross-platform draft copies, evergreen recycling, a smart calendar
 * (window scores / heatmap / fatigue & gap warnings), weekly reach &
 * engagement forecasting with day/hour seasonality and confidence
 * intervals, anomaly detection with candidate causes, a publishing
 * performance board with CSV export, learned hashtag groups and winning
 * post templates, and the scope model for agent API keys.
 *
 * Nothing here publishes, spends, resumes or raises a budget: every
 * output is a proposal or a draft a human approves. Simulated/demo
 * observations are labelled and never raise confidence. Promotion is
 * not handled here at all (ads.manage territory, see publish-timing).
 *
 * Concepts were informed by studying permissively licensed references
 * (postiz-cheap MIT, Darts Apache-2.0, Prophet MIT, Vowpal Wabbit /
 * MABWiser / contextualbandits) — no third-party code was copied and no
 * dependency was added. AGPL projects (Postiz, Mixpost, Brightbean)
 * and unconfirmed-license TryPost were not used. See
 * docs/THIRD_PARTY_NOTICES.md.
 */
import {
  buildActivityHeatmap,
  fatigueReport,
  localDayHour,
  timingConfidence,
  type ActivityHeatmap,
  type TimingObservation,
} from './publish-timing';

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/* ------------------------------------------------------------------ */
/* 1. Posting slots + queue fill + bulk reschedule + platform copies   */
/* ------------------------------------------------------------------ */

export type PostingSlotRule = {
  id: string;
  platform: string;
  /** 0 Sunday .. 6 Saturday, audience-local. */
  dayOfWeek: number;
  /** HH:mm audience-local. */
  timeLocal: string;
  enabled: boolean;
};

export type PostingSlot = {
  ruleId: string;
  platform: string;
  dayOfWeek: number;
  timeLocal: string;
  /** ISO instant of this occurrence. */
  at: string;
  /** Heatmap score 0..100 when measured, else null. */
  score: number | null;
  occupiedByContentId: string | null;
};

/** Offset (ms) of `timezone` from UTC at `date`, via Intl. */
function tzOffsetMs(date: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') % 24,
      get('minute'),
      get('second'),
    );
    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
  } catch {
    return 0;
  }
}

/** Instant whose audience-local wall time is `dateKey` (YYYY-MM-DD) + `timeLocal`. */
export function zonedInstant(dateKey: string, timeLocal: string, timezone: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  const [hh, mm] = timeLocal.split(':').map(Number);
  const guess = Date.UTC(y!, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  const offset = tzOffsetMs(new Date(guess), timezone);
  return new Date(guess - offset);
}

function localDateKey(date: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '01';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Expand weekly slot rules into concrete occurrences over the horizon,
 * scored by the measured heatmap and marked occupied when an already
 * scheduled post on the same platform sits within 30 minutes.
 */
export function expandPostingSlots(input: {
  rules: PostingSlotRule[];
  timezone: string;
  now: Date;
  horizonDays?: number;
  heatmap?: ActivityHeatmap | null;
  scheduled?: Array<{ contentId: string; platform: string; at: string }>;
}): PostingSlot[] {
  const horizon = clamp(input.horizonDays ?? 14, 1, 31);
  const slots: PostingSlot[] = [];
  for (const rule of input.rules) {
    if (!rule.enabled) continue;
    const platform = rule.platform.toLowerCase();
    for (let add = 0; add <= horizon; add += 1) {
      const day = new Date(input.now.getTime() + add * 86_400_000);
      const at = zonedInstant(localDateKey(day, input.timezone), rule.timeLocal, input.timezone);
      if (at <= input.now) continue;
      if (localDayHour(at.toISOString(), input.timezone).dayOfWeek !== rule.dayOfWeek) continue;
      const hour = Number(rule.timeLocal.split(':')[0] ?? 0);
      const cell = input.heatmap?.cells.find(
        (c) =>
          c.platform === platform &&
          c.dayOfWeek === rule.dayOfWeek &&
          c.hour === hour &&
          c.realSamples > 0,
      );
      const occupant = (input.scheduled ?? []).find(
        (s) =>
          s.platform.toLowerCase() === platform &&
          Math.abs(new Date(s.at).getTime() - at.getTime()) <= 30 * 60_000,
      );
      slots.push({
        ruleId: rule.id,
        platform,
        dayOfWeek: rule.dayOfWeek,
        timeLocal: rule.timeLocal,
        at: at.toISOString(),
        score: cell ? cell.score : null,
        occupiedByContentId: occupant?.contentId ?? null,
      });
    }
  }
  return slots.sort((a, b) => a.at.localeCompare(b.at) || a.platform.localeCompare(b.platform));
}

export type QueueCandidate = {
  id: string;
  title: string;
  platform: string;
  approved: boolean;
  /** Higher fills earlier slots first. */
  priority?: number;
};

export type SlotAssignment = {
  contentId: string;
  title: string;
  platform: string;
  slotAt: string;
  score: number | null;
  reasonEn: string;
  reasonAr: string;
  requiresHumanApproval: true;
};

/**
 * Proposed fill: approved, unscheduled queue items into the earliest
 * free slots of their own platform (best-scored first within a day).
 * Unapproved items are never assigned. Proposal only.
 */
export function fillSlotsFromQueue(
  queue: QueueCandidate[],
  slots: PostingSlot[],
): {
  assignments: SlotAssignment[];
  unassigned: Array<{ contentId: string; reasonEn: string; reasonAr: string }>;
} {
  const free = slots.filter((s) => !s.occupiedByContentId);
  const used = new Set<string>();
  const assignments: SlotAssignment[] = [];
  const unassigned: Array<{ contentId: string; reasonEn: string; reasonAr: string }> = [];
  const ordered = [...queue].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const item of ordered) {
    if (!item.approved) {
      unassigned.push({
        contentId: item.id,
        reasonEn: 'Not approved yet — only approved posts enter the queue fill',
        reasonAr: 'غير معتمد بعد — لا يدخل ملء الطابور إلا المعتمد',
      });
      continue;
    }
    const platform = item.platform.toLowerCase();
    const pool = free
      .filter((s) => s.platform === platform && !used.has(`${s.ruleId}|${s.at}`))
      .sort((a, b) => a.at.localeCompare(b.at) || (b.score ?? 0) - (a.score ?? 0));
    const slot = pool[0];
    if (!slot) {
      unassigned.push({
        contentId: item.id,
        reasonEn: `No free ${platform} slot in the horizon — add a posting slot`,
        reasonAr: `لا خانة ${platform} حرة في الأفق — أضف خانة نشر`,
      });
      continue;
    }
    used.add(`${slot.ruleId}|${slot.at}`);
    assignments.push({
      contentId: item.id,
      title: item.title,
      platform,
      slotAt: slot.at,
      score: slot.score,
      reasonEn:
        slot.score !== null
          ? `Earliest free ${platform} slot, measured score ${slot.score}/100`
          : `Earliest free ${platform} slot (no measured score yet)`,
      reasonAr:
        slot.score !== null
          ? `أقرب خانة ${platform} حرة، درجتها المقاسة ${slot.score}/100`
          : `أقرب خانة ${platform} حرة (لا درجة مقاسة بعد)`,
      requiresHumanApproval: true,
    });
  }
  return { assignments, unassigned };
}

export type RescheduleMove = {
  contentId: string;
  title: string;
  platform: string;
  fromAt: string;
  toAt: string;
  reasonEn: string;
  reasonAr: string;
};

/**
 * Bulk reschedule proposal: shift every listed scheduled post by
 * `shiftDays` (may be negative, never into the past), or re-pack them
 * into the next free slots of their platform when `slots` are given.
 * Proposal only — a human approves before anything moves.
 */
export function proposeBulkReschedule(input: {
  items: Array<{ id: string; title: string; platform: string; scheduledAt: string }>;
  shiftDays: number;
  now: Date;
  slots?: PostingSlot[];
}): {
  moves: RescheduleMove[];
  skipped: Array<{ contentId: string; reasonEn: string; reasonAr: string }>;
} {
  const moves: RescheduleMove[] = [];
  const skipped: Array<{ contentId: string; reasonEn: string; reasonAr: string }> = [];
  const usedSlots = new Set<string>();
  const ordered = [...input.items].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  for (const item of ordered) {
    const from = new Date(item.scheduledAt);
    let to: Date | null = null;
    let reasonEn = '';
    let reasonAr = '';
    if (input.slots?.length) {
      const slot = input.slots.find(
        (s) =>
          s.platform === item.platform.toLowerCase() &&
          !s.occupiedByContentId &&
          !usedSlots.has(`${s.ruleId}|${s.at}`) &&
          new Date(s.at) > input.now,
      );
      if (slot) {
        usedSlots.add(`${slot.ruleId}|${slot.at}`);
        to = new Date(slot.at);
        reasonEn = 'Re-packed into the next free posting slot';
        reasonAr = 'أعيد ترتيبه في أقرب خانة نشر حرة';
      }
    }
    if (!to) {
      to = new Date(from.getTime() + input.shiftDays * 86_400_000);
      reasonEn = `Shifted ${input.shiftDays > 0 ? '+' : ''}${input.shiftDays} day(s) with the batch`;
      reasonAr = `أُزيح ${input.shiftDays > 0 ? '+' : ''}${input.shiftDays} يوم مع المجموعة`;
    }
    if (to <= input.now) {
      skipped.push({
        contentId: item.id,
        reasonEn: 'Would land in the past — left untouched',
        reasonAr: 'سيقع في الماضي — تُرك كما هو',
      });
      continue;
    }
    moves.push({
      contentId: item.id,
      title: item.title,
      platform: item.platform.toLowerCase(),
      fromAt: from.toISOString(),
      toAt: to.toISOString(),
      reasonEn,
      reasonAr,
    });
  }
  return { moves, skipped };
}

/** Per-platform copy constraints used when drafting cross-platform copies. */
export const PLATFORM_COPY_LIMITS: Record<string, { maxChars: number; maxHashtags: number }> = {
  x: { maxChars: 280, maxHashtags: 3 },
  twitter: { maxChars: 280, maxHashtags: 3 },
  instagram: { maxChars: 2200, maxHashtags: 15 },
  facebook: { maxChars: 3000, maxHashtags: 8 },
  tiktok: { maxChars: 2200, maxHashtags: 10 },
  linkedin: { maxChars: 3000, maxHashtags: 5 },
  youtube: { maxChars: 1000, maxHashtags: 5 },
  threads: { maxChars: 500, maxHashtags: 5 },
};

export type AdaptedCopy = {
  platform: string;
  caption: string;
  hashtags: string[];
  truncated: boolean;
  noteEn: string;
  noteAr: string;
};

/**
 * Adapt one caption into a per-platform draft copy: enforce the
 * platform character limit (word-boundary truncation with ellipsis),
 * cap hashtags, and move hashtags to the end. Draft only.
 */
export function adaptCopyForPlatform(caption: string, platform: string): AdaptedCopy {
  const key = platform.toLowerCase();
  const limits = PLATFORM_COPY_LIMITS[key] ?? { maxChars: 2000, maxHashtags: 8 };
  const tags = [...caption.matchAll(/#[\p{L}\p{N}_]+/gu)].map((m) => m[0]);
  const keptTags = [...new Set(tags)].slice(0, limits.maxHashtags);
  let body = caption
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const suffix = keptTags.length ? `\n${keptTags.join(' ')}` : '';
  let truncated = false;
  if (body.length + suffix.length > limits.maxChars) {
    const room = Math.max(0, limits.maxChars - suffix.length - 1);
    const cut = body.slice(0, room);
    body = `${cut.slice(0, Math.max(0, cut.lastIndexOf(' ')) || room).trim()}…`;
    truncated = true;
  }
  return {
    platform: key,
    caption: `${body}${suffix}`.trim(),
    hashtags: keptTags,
    truncated,
    noteEn: truncated
      ? `Trimmed to the ${key} ${limits.maxChars}-character limit; review the draft`
      : `Fits ${key} limits (${limits.maxChars} chars, ${limits.maxHashtags} hashtags)`,
    noteAr: truncated
      ? `قُصّ إلى حد ${key} البالغ ${limits.maxChars} حرفاً؛ راجع المسودة`
      : `ضمن حدود ${key} (${limits.maxChars} حرفاً، ${limits.maxHashtags} وسوم)`,
  };
}

/* ------------------------------------------------------------------ */
/* 2. Evergreen recycling                                              */
/* ------------------------------------------------------------------ */

export type EvergreenCandidate = {
  contentId: string;
  title: string;
  platform: string;
  format: string;
  publishedAt: string;
  /** 0..1 measured reward. */
  reward: number;
  simulated: boolean;
  repeatCount: number;
  lastRecycledAt: string | null;
};

export type EvergreenPlanItem = {
  contentId: string;
  title: string;
  platform: string;
  intervalDays: number;
  maxRepeats: number;
  repeatCount: number;
  nextEligibleAt: string;
  eligibleNow: boolean;
  blockedReasonEn: string | null;
  blockedReasonAr: string | null;
  requiresHumanApproval: true;
};

/**
 * Evergreen library plan: stronger measured posts recycle on a shorter
 * computed interval with a hard repeat cap; recycling is blocked while
 * listening shows a negative wave, once the cap is hit, or before the
 * interval since last publish/recycle has elapsed. Simulated posts are
 * never eligible. Every recycle still needs human approval.
 */
export function evergreenPlan(input: {
  candidates: EvergreenCandidate[];
  now: Date;
  negativeWave: boolean;
  minReward?: number;
}): EvergreenPlanItem[] {
  const minReward = input.minReward ?? 0.45;
  const items: EvergreenPlanItem[] = [];
  for (const c of input.candidates) {
    if (c.simulated || c.reward < minReward) continue;
    // Interval shrinks with strength: reward 1 → 14d, reward .45 → ~45d.
    const intervalDays = Math.round(clamp(56 - c.reward * 42, 14, 45));
    const maxRepeats = c.reward >= 0.75 ? 6 : c.reward >= 0.6 ? 4 : 3;
    const anchor = new Date(c.lastRecycledAt ?? c.publishedAt).getTime();
    const nextEligibleAt = new Date(anchor + intervalDays * 86_400_000);
    let blockedEn: string | null = null;
    let blockedAr: string | null = null;
    if (input.negativeWave) {
      blockedEn = 'Listening shows a negative wave — recycling paused';
      blockedAr = 'الاستماع يُظهر موجة سلبية — أُوقف التدوير';
    } else if (c.repeatCount >= maxRepeats) {
      blockedEn = `Repeat cap reached (${c.repeatCount}/${maxRepeats})`;
      blockedAr = `بلغ حد التكرار (${c.repeatCount}/${maxRepeats})`;
    } else if (nextEligibleAt > input.now) {
      blockedEn = `Interval not elapsed — eligible ${nextEligibleAt.toISOString().slice(0, 10)}`;
      blockedAr = `لم ينقضِ الفاصل — مؤهل في ${nextEligibleAt.toISOString().slice(0, 10)}`;
    }
    items.push({
      contentId: c.contentId,
      title: c.title,
      platform: c.platform.toLowerCase(),
      intervalDays,
      maxRepeats,
      repeatCount: c.repeatCount,
      nextEligibleAt: nextEligibleAt.toISOString(),
      eligibleNow: blockedEn === null,
      blockedReasonEn: blockedEn,
      blockedReasonAr: blockedAr,
      requiresHumanApproval: true,
    });
  }
  return items.sort(
    (a, b) =>
      Number(b.eligibleNow) - Number(a.eligibleNow) ||
      a.nextEligibleAt.localeCompare(b.nextEligibleAt),
  );
}

/** Negative-wave detector over recent listening sentiment shares. */
export function negativeWave(input: {
  recentNegative: number;
  recentTotal: number;
  baselineNegativeShare?: number;
}): { negative: boolean; share: number; reasonEn: string; reasonAr: string } {
  const share = input.recentTotal > 0 ? input.recentNegative / input.recentTotal : 0;
  const baseline = input.baselineNegativeShare ?? 0.25;
  const negative = input.recentTotal >= 5 && share >= Math.max(0.45, baseline * 1.8);
  return {
    negative,
    share: round(share),
    reasonEn: negative
      ? `Negative mentions are ${Math.round(share * 100)}% of recent listening`
      : `Negative mentions are ${Math.round(share * 100)}% of recent listening (normal range)`,
    reasonAr: negative
      ? `المنشورات السلبية ${Math.round(share * 100)}٪ من الاستماع الأخير`
      : `المنشورات السلبية ${Math.round(share * 100)}٪ من الاستماع الأخير (ضمن الطبيعي)`,
  };
}

/* ------------------------------------------------------------------ */
/* 3. Smart calendar                                                   */
/* ------------------------------------------------------------------ */

export type CalendarDay = {
  date: string;
  dayOfWeek: number;
  /** Best measured window score that day, 0..100, null when unmeasured. */
  bestScore: number | null;
  bestHour: number | null;
  scheduledCount: number;
  warningEn: string | null;
  warningAr: string | null;
};

export type SmartCalendar = {
  timezone: string;
  week: CalendarDay[];
  month: CalendarDay[];
  heatmap: ActivityHeatmap;
  fatigue: ReturnType<typeof fatigueReport>;
  gaps: Array<{
    fromDate: string;
    toDate: string;
    days: number;
    messageEn: string;
    messageAr: string;
  }>;
};

/** Week + month smart calendar: window scores, heatmap, fatigue/gaps. */
export function smartCalendar(input: {
  observations: TimingObservation[];
  timezone: string;
  now: Date;
  scheduledAt: string[];
}): SmartCalendar {
  const heatmap = buildActivityHeatmap(input.observations, input.timezone);
  const scheduledKeys = input.scheduledAt.map((iso) => localDateKey(new Date(iso), input.timezone));
  const build = (days: number): CalendarDay[] => {
    const out: CalendarDay[] = [];
    for (let add = 0; add < days; add += 1) {
      const date = new Date(input.now.getTime() + add * 86_400_000);
      const key = localDateKey(date, input.timezone);
      const { dayOfWeek } = localDayHour(date.toISOString(), input.timezone);
      const cells = heatmap.cells.filter((c) => c.dayOfWeek === dayOfWeek && c.realSamples > 0);
      const best = cells.sort((a, b) => b.score - a.score)[0] ?? null;
      const scheduledCount = scheduledKeys.filter((k) => k === key).length;
      let warningEn: string | null = null;
      let warningAr: string | null = null;
      if (scheduledCount >= 4) {
        warningEn = 'Audience fatigue risk: 4+ posts this day';
        warningAr = 'خطر إرهاق الجمهور: 4 منشورات أو أكثر في هذا اليوم';
      } else if (best && best.score >= 65 && scheduledCount === 0) {
        warningEn = 'Strong measured window with nothing scheduled';
        warningAr = 'نافذة مقاسة قوية ولا شيء مجدول فيها';
      }
      out.push({
        date: key,
        dayOfWeek,
        bestScore: best ? best.score : null,
        bestHour: best ? best.hour : null,
        scheduledCount,
        warningEn,
        warningAr,
      });
    }
    return out;
  };
  const month = build(28);
  const gaps: SmartCalendar['gaps'] = [];
  let runStart: string | null = null;
  let runDays = 0;
  for (const day of month) {
    if (day.scheduledCount === 0) {
      runStart ??= day.date;
      runDays += 1;
    } else {
      if (runStart && runDays >= 4) {
        gaps.push({
          fromDate: runStart,
          toDate: day.date,
          days: runDays,
          messageEn: `${runDays}-day publishing gap from ${runStart}`,
          messageAr: `فجوة نشر ${runDays} أيام من ${runStart}`,
        });
      }
      runStart = null;
      runDays = 0;
    }
  }
  if (runStart && runDays >= 4) {
    gaps.push({
      fromDate: runStart,
      toDate: month[month.length - 1]!.date,
      days: runDays,
      messageEn: `${runDays}-day publishing gap from ${runStart}`,
      messageAr: `فجوة نشر ${runDays} أيام من ${runStart}`,
    });
  }
  return {
    timezone: input.timezone,
    week: month.slice(0, 7),
    month,
    heatmap,
    fatigue: fatigueReport(input.scheduledAt, input.now),
    gaps,
  };
}

/* ------------------------------------------------------------------ */
/* 4. Forecast + anomaly detection (deterministic, no Python)          */
/* ------------------------------------------------------------------ */

export type DailyMetric = { date: string; reach: number; engagement: number; simulated: boolean };

export type ForecastDay = {
  date: string;
  dayOfWeek: number;
  reach: number;
  reachLow: number;
  reachHigh: number;
  engagement: number;
  engagementLow: number;
  engagementHigh: number;
};

export type WeeklyForecast = {
  days: ForecastDay[];
  totalReach: number;
  totalEngagement: number;
  confidence: number;
  realSamples: number;
  simulatedSamples: number;
  simulated: boolean;
  /** Hour-of-day seasonality factors (24), 1 = average hour. */
  hourSeasonality: number[];
  methodEn: string;
  methodAr: string;
};

/**
 * Next-7-days reach/engagement forecast: level (recent median) ×
 * day-of-week seasonality × damped trend, with a ±1.28σ interval from
 * residual spread. Confidence comes from real samples only; simulated
 * history is counted/labelled and never raises it.
 */
export function forecastWeekly(input: {
  history: DailyMetric[];
  observations?: TimingObservation[];
  timezone: string;
  now: Date;
}): WeeklyForecast {
  const real = input.history.filter((h) => !h.simulated);
  const simulatedSamples = input.history.length - real.length;
  const confidence = timingConfidence(real.length);
  const byDow = new Map<number, { reach: number[]; engagement: number[] }>();
  for (const h of real) {
    const dow = new Date(`${h.date}T12:00:00Z`).getUTCDay();
    const bucket = byDow.get(dow) ?? { reach: [], engagement: [] };
    bucket.reach.push(h.reach);
    bucket.engagement.push(h.engagement);
    byDow.set(dow, bucket);
  }
  const overallReach = median(real.map((h) => h.reach));
  const overallEngagement = median(real.map((h) => h.engagement));
  // Damped trend: compare the last 7 real days with the 7 before, cap ±20%/week.
  const sorted = [...real].sort((a, b) => a.date.localeCompare(b.date));
  const recent = sorted.slice(-7).map((h) => h.reach);
  const prior = sorted.slice(-14, -7).map((h) => h.reach);
  const trend =
    prior.length >= 3 && mean(prior) > 0 ? clamp(mean(recent) / mean(prior) - 1, -0.2, 0.2) : 0;
  const residuals = real.map((h) => {
    const dow = new Date(`${h.date}T12:00:00Z`).getUTCDay();
    const factor =
      overallReach > 0 ? median(byDow.get(dow)?.reach ?? [overallReach]) / overallReach : 1;
    return h.reach - overallReach * clamp(factor, 0.4, 2.2);
  });
  const sigma = Math.max(stdev(residuals), overallReach * 0.15);
  const days: ForecastDay[] = [];
  for (let add = 1; add <= 7; add += 1) {
    const date = new Date(input.now.getTime() + add * 86_400_000);
    const key = localDateKey(date, input.timezone);
    const dow = new Date(`${key}T12:00:00Z`).getUTCDay();
    const bucket = byDow.get(dow);
    const reachFactor =
      overallReach > 0 && bucket ? clamp(median(bucket.reach) / overallReach, 0.4, 2.2) : 1;
    const engFactor =
      overallEngagement > 0 && bucket
        ? clamp(median(bucket.engagement) / overallEngagement, 0.4, 2.2)
        : 1;
    const reach = Math.max(0, overallReach * reachFactor * (1 + trend * (add / 7)));
    const engagement = Math.max(0, overallEngagement * engFactor * (1 + trend * (add / 7)));
    const band = 1.28 * sigma * (1 + (1 - confidence) * 0.8);
    days.push({
      date: key,
      dayOfWeek: dow,
      reach: Math.round(reach),
      reachLow: Math.round(Math.max(0, reach - band)),
      reachHigh: Math.round(reach + band),
      engagement: Math.round(engagement),
      engagementLow: Math.round(Math.max(0, engagement - band * 0.2)),
      engagementHigh: Math.round(engagement + band * 0.2),
    });
  }
  // Hour seasonality from measured observations (real only).
  const hourSums = new Array(24).fill(0) as number[];
  const hourCounts = new Array(24).fill(0) as number[];
  for (const obs of input.observations ?? []) {
    if (obs.simulated) continue;
    const { hour } = localDayHour(obs.publishedAt, input.timezone);
    hourSums[hour] = (hourSums[hour] ?? 0) + obs.reward;
    hourCounts[hour] = (hourCounts[hour] ?? 0) + 1;
  }
  const hourMeans = hourSums.map((s, h) => (hourCounts[h] ? s / hourCounts[h]! : null));
  const present = hourMeans.filter((v): v is number => v !== null);
  const hourBase = present.length ? mean(present) : 0;
  const hourSeasonality = hourMeans.map((v) =>
    v === null || hourBase <= 0 ? 1 : round(clamp(v / hourBase, 0.3, 2.5), 3),
  );
  return {
    days,
    totalReach: days.reduce((a, d) => a + d.reach, 0),
    totalEngagement: days.reduce((a, d) => a + d.engagement, 0),
    confidence,
    realSamples: real.length,
    simulatedSamples,
    simulated: real.length === 0,
    hourSeasonality,
    methodEn:
      'Median level × day-of-week seasonality × damped trend; interval from residual spread. Simulated history never raises confidence.',
    methodAr:
      'مستوى وسيط × موسمية يوم الأسبوع × اتجاه مخفف؛ الفاصل من انتشار البواقي. المحاكاة لا ترفع الثقة أبداً.',
  };
}

export type SchedulerAnomaly = {
  date: string;
  metric: 'reach' | 'engagement';
  direction: 'drop' | 'spike';
  value: number;
  expected: number;
  /** Robust z-score (median/MAD). */
  zScore: number;
  candidateCauseEn: string;
  candidateCauseAr: string;
};

/**
 * Robust anomaly detection (median + MAD) over daily reach/engagement.
 * The candidate cause is a labelled hypothesis from context signals —
 * never asserted as fact.
 */
export function detectAnomalies(input: {
  history: DailyMetric[];
  context?: { negativeWave?: boolean; postingGapDays?: number; risingTrendTerm?: string | null };
}): SchedulerAnomaly[] {
  const real = input.history
    .filter((h) => !h.simulated)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (real.length < 7) return [];
  const anomalies: SchedulerAnomaly[] = [];
  for (const metric of ['reach', 'engagement'] as const) {
    const values = real.map((h) => h[metric]);
    const med = median(values);
    const mad = median(values.map((v) => Math.abs(v - med))) || med * 0.1 || 1;
    real.forEach((h, i) => {
      if (i < real.length - 14) return; // report the recent fortnight only
      const z = (0.6745 * (h[metric] - med)) / mad;
      if (Math.abs(z) < 3) return;
      const direction = z < 0 ? 'drop' : 'spike';
      let causeEn: string;
      let causeAr: string;
      if (direction === 'drop' && input.context?.negativeWave) {
        causeEn = 'Candidate cause: negative listening wave may be suppressing reach';
        causeAr = 'سبب مرشح: موجة استماع سلبية قد تكبح الوصول';
      } else if (direction === 'drop' && (input.context?.postingGapDays ?? 0) >= 3) {
        causeEn = 'Candidate cause: publishing gap before this day';
        causeAr = 'سبب مرشح: فجوة نشر قبل هذا اليوم';
      } else if (direction === 'spike' && input.context?.risingTrendTerm) {
        causeEn = `Candidate cause: rising listening trend “${input.context.risingTrendTerm}”`;
        causeAr = `سبب مرشح: اتجاه استماع صاعد «${input.context.risingTrendTerm}»`;
      } else {
        causeEn =
          direction === 'spike'
            ? 'Candidate cause: a post broke out or was shared externally — verify in analytics'
            : 'Candidate cause: weaker content or dead-slot timing — verify in analytics';
        causeAr =
          direction === 'spike'
            ? 'سبب مرشح: منشور اخترق أو شُورك خارجياً — تحقق في التحليلات'
            : 'سبب مرشح: محتوى أضعف أو توقيت ميت — تحقق في التحليلات';
      }
      anomalies.push({
        date: h.date,
        metric,
        direction,
        value: h[metric],
        expected: Math.round(med),
        zScore: round(z, 2),
        candidateCauseEn: causeEn,
        candidateCauseAr: causeAr,
      });
    });
  }
  return anomalies.sort((a, b) => b.date.localeCompare(a.date));
}

/* ------------------------------------------------------------------ */
/* 5. Publishing performance board + CSV                               */
/* ------------------------------------------------------------------ */

export type BoardPost = {
  contentId: string;
  title: string;
  platform: string;
  format: string;
  publishedAt: string;
  reach: number;
  engagement: number;
  reward: number;
  simulated: boolean;
  /** Heatmap score of the slot it was published in, when known. */
  slotScore?: number | null;
};

export type PerformanceBoard = {
  bestTimes: Array<{
    dayOfWeek: number;
    hour: number;
    platform: string;
    score: number;
    samples: number;
  }>;
  bestFormats: Array<{ format: string; avgReward: number; avgReach: number; samples: number }>;
  bestPlatforms: Array<{ platform: string; avgReward: number; avgReach: number; samples: number }>;
  /** 0..100, null when no scored predictions exist. */
  forecastAccuracyPct: number | null;
  forecastSamples: number;
  /** Reward lift of peak-slot posts vs off-peak, %; null when unmeasurable. */
  timingEffectPct: number | null;
  realSamples: number;
  simulatedSamples: number;
  simulated: boolean;
};

export function performanceBoard(input: {
  posts: BoardPost[];
  timezone: string;
  predictions?: Array<{ predictedScore: number; actualReward: number | null; simulated: boolean }>;
}): PerformanceBoard {
  const real = input.posts.filter((p) => !p.simulated);
  const heatmap = buildActivityHeatmap(
    real.map((p) => ({
      publishedAt: p.publishedAt,
      platform: p.platform,
      reward: p.reward,
      reach: p.reach,
      engagement: p.engagement,
      simulated: false,
    })),
    input.timezone,
  );
  const group = (key: (p: BoardPost) => string) => {
    const map = new Map<string, BoardPost[]>();
    for (const p of real) map.set(key(p), [...(map.get(key(p)) ?? []), p]);
    return [...map.entries()]
      .map(([name, rows]) => ({
        name,
        avgReward: round(mean(rows.map((r) => r.reward))),
        avgReach: Math.round(mean(rows.map((r) => r.reach))),
        samples: rows.length,
      }))
      .sort((a, b) => b.avgReward - a.avgReward);
  };
  const scored = (input.predictions ?? []).filter((p) => p.actualReward !== null && !p.simulated);
  const forecastAccuracyPct = scored.length
    ? Math.round(
        clamp(
          100 - mean(scored.map((p) => Math.abs(p.predictedScore - p.actualReward! * 100))),
          0,
          100,
        ),
      )
    : null;
  const peak = real.filter((p) => (p.slotScore ?? 0) >= 65);
  const offPeak = real.filter(
    (p) => p.slotScore !== null && p.slotScore !== undefined && p.slotScore < 45,
  );
  const timingEffectPct =
    peak.length >= 2 && offPeak.length >= 2 && mean(offPeak.map((p) => p.reward)) > 0
      ? Math.round((mean(peak.map((p) => p.reward)) / mean(offPeak.map((p) => p.reward)) - 1) * 100)
      : null;
  return {
    bestTimes: heatmap.peak.map((c) => ({
      dayOfWeek: c.dayOfWeek,
      hour: c.hour,
      platform: c.platform,
      score: c.score,
      samples: c.realSamples,
    })),
    bestFormats: group((p) => p.format.toLowerCase()).map((g) => ({
      format: g.name,
      avgReward: g.avgReward,
      avgReach: g.avgReach,
      samples: g.samples,
    })),
    bestPlatforms: group((p) => p.platform.toLowerCase()).map((g) => ({
      platform: g.name,
      avgReward: g.avgReward,
      avgReach: g.avgReach,
      samples: g.samples,
    })),
    forecastAccuracyPct,
    forecastSamples: scored.length,
    timingEffectPct,
    realSamples: real.length,
    simulatedSamples: input.posts.length - real.length,
    simulated: real.length === 0,
  };
}

const csvCell = (v: string | number | boolean | null | undefined) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV for the board + forecast (UTF-8 BOM so Arabic opens cleanly in Excel). */
export function schedulerCsv(input: {
  board: PerformanceBoard;
  forecast: WeeklyForecast;
  locale: 'ar' | 'en';
}): string {
  const ar = input.locale === 'ar';
  const lines: string[] = [];
  lines.push(
    [
      ar ? 'القسم' : 'section',
      ar ? 'البند' : 'item',
      ar ? 'القيمة' : 'value',
      ar ? 'عينات' : 'samples',
    ]
      .map(csvCell)
      .join(','),
  );
  for (const t of input.board.bestTimes)
    lines.push(
      [
        ar ? 'أفضل وقت' : 'best_time',
        `${t.platform} d${t.dayOfWeek} ${t.hour}:00`,
        t.score,
        t.samples,
      ]
        .map(csvCell)
        .join(','),
    );
  for (const f of input.board.bestFormats)
    lines.push(
      [ar ? 'أفضل صيغة' : 'best_format', f.format, f.avgReward, f.samples].map(csvCell).join(','),
    );
  for (const p of input.board.bestPlatforms)
    lines.push(
      [ar ? 'أفضل منصة' : 'best_platform', p.platform, p.avgReward, p.samples]
        .map(csvCell)
        .join(','),
    );
  if (input.board.forecastAccuracyPct !== null)
    lines.push(
      [
        ar ? 'دقة التوقع' : 'forecast_accuracy_pct',
        '',
        input.board.forecastAccuracyPct,
        input.board.forecastSamples,
      ]
        .map(csvCell)
        .join(','),
    );
  if (input.board.timingEffectPct !== null)
    lines.push(
      [
        ar ? 'أثر التوقيت ٪' : 'timing_effect_pct',
        '',
        input.board.timingEffectPct,
        input.board.realSamples,
      ]
        .map(csvCell)
        .join(','),
    );
  for (const d of input.forecast.days)
    lines.push(
      [ar ? 'توقع وصول' : 'forecast_reach', d.date, d.reach, input.forecast.realSamples]
        .map(csvCell)
        .join(','),
    );
  return `\uFEFF${lines.join('\n')}\n`;
}

/* ------------------------------------------------------------------ */
/* 6. Agent API key scopes (draft / propose / read — never publish)    */
/* ------------------------------------------------------------------ */

export const AGENT_SCOPES = ['draft.create', 'schedule.propose', 'analytics.read'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

/** Scopes that must never be grantable to an agent key. */
export const AGENT_FORBIDDEN_SCOPES = [
  'content.publish',
  'content.schedule',
  'ads.manage',
  'tenant.manage',
  'content.approve',
  'strategy.approve',
  'billing.manage',
] as const;

export function validateAgentScopes(
  scopes: string[],
): { ok: true; scopes: AgentScope[] } | { ok: false; invalid: string[] } {
  const invalid = scopes.filter((s) => !(AGENT_SCOPES as readonly string[]).includes(s));
  if (invalid.length || scopes.length === 0)
    return { ok: false, invalid: invalid.length ? invalid : ['<empty>'] };
  return { ok: true, scopes: [...new Set(scopes)] as AgentScope[] };
}

export function agentKeyUsable(
  key: {
    revokedAt: string | null;
    expiresAt: string | null;
    scopes: string[];
  },
  scope: AgentScope,
  now: Date,
): { ok: boolean; reason: 'revoked' | 'expired' | 'scope' | null } {
  if (key.revokedAt) return { ok: false, reason: 'revoked' };
  if (key.expiresAt && new Date(key.expiresAt) <= now) return { ok: false, reason: 'expired' };
  if (!key.scopes.includes(scope)) return { ok: false, reason: 'scope' };
  return { ok: true, reason: null };
}

/* ------------------------------------------------------------------ */
/* 7. Learned hashtag groups + winning templates                       */
/* ------------------------------------------------------------------ */

export type HashtagGroup = {
  nameEn: string;
  nameAr: string;
  tags: string[];
  avgReward: number;
  samples: number;
};

/**
 * Learn hashtag groups from measured performance: tags that repeatedly
 * co-occur in above-median posts are grouped (greedy co-occurrence),
 * scored by the mean reward of posts carrying the whole group.
 */
export function learnHashtagGroups(
  posts: Array<{ caption: string; reward: number; simulated: boolean }>,
): HashtagGroup[] {
  const real = posts.filter((p) => !p.simulated);
  if (real.length < 3) return [];
  const med = median(real.map((p) => p.reward));
  const tagPosts = new Map<string, number[]>();
  real.forEach((p, i) => {
    const tags = [
      ...new Set([...p.caption.matchAll(/#[\p{L}\p{N}_]+/gu)].map((m) => m[0].toLowerCase())),
    ];
    for (const tag of tags) tagPosts.set(tag, [...(tagPosts.get(tag) ?? []), i]);
  });
  const strong = [...tagPosts.entries()]
    .filter(([, idx]) => idx.length >= 2 && mean(idx.map((i) => real[i]!.reward)) > med)
    .sort(
      (a, b) => mean(b[1].map((i) => real[i]!.reward)) - mean(a[1].map((i) => real[i]!.reward)),
    );
  const groups: HashtagGroup[] = [];
  const usedTags = new Set<string>();
  for (const [tag, idx] of strong) {
    if (usedTags.has(tag) || groups.length >= 5) continue;
    const partners = strong
      .map(([other]) => other)
      .filter(
        (other) =>
          other !== tag &&
          !usedTags.has(other) &&
          (tagPosts.get(other) ?? []).filter((i) => idx.includes(i)).length >= 2,
      )
      .slice(0, 4);
    const tags = [tag, ...partners];
    const carriers = real.filter((p) => {
      const own = new Set(
        [...p.caption.matchAll(/#[\p{L}\p{N}_]+/gu)].map((m) => m[0].toLowerCase()),
      );
      return tags.every((t) => own.has(t));
    });
    if (carriers.length < 2) continue;
    tags.forEach((t) => usedTags.add(t));
    groups.push({
      nameEn: `Learned group ${groups.length + 1}`,
      nameAr: `مجموعة متعلمة ${groups.length + 1}`,
      tags,
      avgReward: round(mean(carriers.map((p) => p.reward))),
      samples: carriers.length,
    });
  }
  return groups;
}

export type WinningTemplate = {
  sourceContentId: string;
  nameEn: string;
  nameAr: string;
  platform: string;
  format: string;
  /** Caption with numbers/links replaced by {slot} placeholders. */
  templateCaption: string;
  hashtags: string[];
  reward: number;
};

/** Extract reusable templates from the strongest measured posts. */
export function winningTemplates(
  posts: Array<{
    id: string;
    title: string;
    caption: string;
    platform: string;
    format: string;
    reward: number;
    simulated: boolean;
  }>,
  limit = 5,
): WinningTemplate[] {
  return posts
    .filter((p) => !p.simulated && p.reward >= 0.55 && p.caption.trim())
    .sort((a, b) => b.reward - a.reward)
    .slice(0, limit)
    .map((p) => ({
      sourceContentId: p.id,
      nameEn: `Winner template: ${p.title}`.slice(0, 80),
      nameAr: `قالب فائز: ${p.title}`.slice(0, 80),
      platform: p.platform.toLowerCase(),
      format: p.format.toLowerCase(),
      templateCaption: p.caption
        .replace(/https?:\/\/\S+/g, '{link}')
        .replace(/\d+(?:[.,]\d+)?%?/g, '{number}'),
      hashtags: [...new Set([...p.caption.matchAll(/#[\p{L}\p{N}_]+/gu)].map((m) => m[0]))],
      reward: round(p.reward),
    }));
}
