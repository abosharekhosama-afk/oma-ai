import { actionableFindings, type MonthlyReviewFinding } from './monthly-review';
import { normalizePlanChannel } from './optimal-plan-times';

/**
 * Phase 4: one-click "apply the monthly review to next week". The measured findings are turned
 * into small, deterministic edits of next week's planned posts (never published/scheduled ones):
 *   - top format / weak format → swap the format of open drafts;
 *   - pillar drift / top or weak pillar → move one open draft to the pillar that needs it;
 *   - cadence shortfall → add the missing slots for that channel (up to the weekly cadence).
 * KPI / paid / experiment findings are not plan-slot edits; they are reported as skipped (the
 * monthly review's draft revision handles them).
 */

export const PLAN_CONTENT_TYPES = ['POST', 'REEL', 'CAROUSEL', 'STATIC', 'STORY'] as const;
export type PlanContentType = (typeof PLAN_CONTENT_TYPES)[number];

const FORMAT_ALIASES: Record<string, PlanContentType> = {
  VIDEO: 'REEL',
  REELS: 'REEL',
  SHORT: 'REEL',
  SHORTS: 'REEL',
  IMAGE: 'STATIC',
  PHOTO: 'STATIC',
  SINGLE_IMAGE: 'STATIC',
  CAROUSELS: 'CAROUSEL',
  ALBUM: 'CAROUSEL',
  STORIES: 'STORY',
  TEXT: 'POST',
};

/** "reel", "Reels", "video" → REEL; null for anything that is not a content type. */
export function normalizePlanFormat(raw: string | null | undefined): PlanContentType | null {
  const key = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if ((PLAN_CONTENT_TYPES as readonly string[]).includes(key)) return key as PlanContentType;
  return FORMAT_ALIASES[key] ?? null;
}

export type NextWeekPlanItem = {
  id: string;
  channel: string;
  content_type: string;
  pillar_key: string | null;
  planned_at: string;
  /** Open draft: not in review, not scheduled, not published. */
  editable: boolean;
};

export type ReviewApplyContext = {
  pillars: ReadonlyArray<{ key: string; name_en?: string | null; name_ar?: string | null }>;
  cadence: ReadonlyArray<{ channel: string; posts_per_week: number; formats?: string[] }>;
};

export type ReviewSkipReason =
  | 'not_plan_actionable'
  | 'informational'
  | 'no_editable_slot'
  | 'week_already_full'
  | 'unknown_format'
  | 'unknown_pillar'
  | 'no_better_format'
  | 'add_limit';

export type PlanAdjustment =
  | {
      kind: 'format_swap';
      content_id: string;
      channel: string;
      planned_at: string;
      from: string;
      to: PlanContentType;
      finding: MonthlyReviewFinding['code'];
      subject: string;
    }
  | {
      kind: 'pillar_shift';
      content_id: string;
      channel: string;
      planned_at: string;
      from: string | null;
      to: string;
      finding: MonthlyReviewFinding['code'];
      subject: string;
    }
  | {
      kind: 'add_slot';
      channel: string;
      format: PlanContentType;
      pillar_key: string | null;
      /** 0 = Monday of next week … 6 = Sunday. */
      day_offset: number;
      finding: MonthlyReviewFinding['code'];
      subject: string;
    }
  | {
      kind: 'skipped';
      finding: MonthlyReviewFinding['code'];
      subject: string;
      reason: ReviewSkipReason;
    };

export const REVIEW_APPLY_LIMITS = { maxAdds: 7 } as const;

const NOT_SLOT_EDITS = new Set([
  'KPI_BEHIND',
  'KPI_AT_RISK',
  'FLIGHT_OVERSPENDING',
  'FLIGHT_UNDERSPENDING',
  'EXPERIMENT_WINNER',
]);

/** Day of week offset from Monday (0–6) of an ISO instant in UTC-shifted local terms. */
function dayOffset(plannedAt: string, weekStartMs: number): number {
  const d = Math.floor((Date.parse(plannedAt) - weekStartMs) / 86_400_000);
  return Math.max(0, Math.min(6, d));
}

/** Deterministic plan edits for next week from a review's findings. */
export function reviewPlanAdjustments(input: {
  findings: ReadonlyArray<MonthlyReviewFinding>;
  items: ReadonlyArray<NextWeekPlanItem>;
  context: ReviewApplyContext;
  /** Monday 00:00 of next week (brand timezone) as an instant; used to spread added slots. */
  weekStart: Date;
  maxAdds?: number;
}): PlanAdjustment[] {
  const out: PlanAdjustment[] = [];
  const findings = actionableFindings([...input.findings]);
  const items = input.items
    .map((i) => ({ ...i }))
    .sort(
      (a, b) => Date.parse(a.planned_at) - Date.parse(b.planned_at) || a.id.localeCompare(b.id),
    );
  const touched = new Set<string>();
  const open = () => items.filter((i) => i.editable && !touched.has(i.id));
  const cadenceOf = (channel: string) =>
    input.context.cadence.find(
      (c) => normalizePlanChannel(c.channel) === normalizePlanChannel(channel),
    );
  const allows = (channel: string, format: PlanContentType) => {
    const formats = (cadenceOf(channel)?.formats ?? [])
      .map((f) => normalizePlanFormat(f))
      .filter((f): f is PlanContentType => f != null);
    return !formats.length || formats.includes(format);
  };
  const pillarKey = (subject: string): string | null => {
    const s = subject.trim().toLowerCase();
    const hit = input.context.pillars.find(
      (p) =>
        p.key.toLowerCase() === s ||
        (p.name_en ?? '').trim().toLowerCase() === s ||
        (p.name_ar ?? '').trim().toLowerCase() === s,
    );
    return hit?.key ?? null;
  };

  // --- formats -------------------------------------------------------------------------
  const topF = findings.find((f) => f.code === 'PERFORMANCE_TOP_FORMAT');
  const weakF = findings.find((f) => f.code === 'PERFORMANCE_WEAK_FORMAT');
  const top = topF ? normalizePlanFormat(topF.subject) : null;
  const weak = weakF ? normalizePlanFormat(weakF.subject) : null;
  if (topF && !top)
    out.push({
      kind: 'skipped',
      finding: topF.code,
      subject: topF.subject,
      reason: 'unknown_format',
    });
  if (weakF && !weak)
    out.push({
      kind: 'skipped',
      finding: weakF.code,
      subject: weakF.subject,
      reason: 'unknown_format',
    });
  let swappedFromWeak = 0;
  if (weakF && weak) {
    if (!top || top === weak) {
      out.push({
        kind: 'skipped',
        finding: weakF.code,
        subject: weakF.subject,
        reason: 'no_better_format',
      });
    } else {
      const candidates = open().filter(
        (i) => normalizePlanFormat(i.content_type) === weak && allows(i.channel, top),
      );
      const n = candidates.length ? Math.max(1, Math.ceil(candidates.length / 2)) : 0;
      for (const item of candidates.slice(0, n)) {
        touched.add(item.id);
        swappedFromWeak += 1;
        out.push({
          kind: 'format_swap',
          content_id: item.id,
          channel: item.channel,
          planned_at: item.planned_at,
          from: item.content_type,
          to: top,
          finding: weakF.code,
          subject: weakF.subject,
        });
      }
      if (!n)
        out.push({
          kind: 'skipped',
          finding: weakF.code,
          subject: weakF.subject,
          reason: 'no_editable_slot',
        });
    }
  }
  if (topF && top && !swappedFromWeak) {
    const item = open().find(
      (i) => normalizePlanFormat(i.content_type) !== top && allows(i.channel, top),
    );
    if (item) {
      touched.add(item.id);
      out.push({
        kind: 'format_swap',
        content_id: item.id,
        channel: item.channel,
        planned_at: item.planned_at,
        from: item.content_type,
        to: top,
        finding: topF.code,
        subject: topF.subject,
      });
    } else {
      out.push({
        kind: 'skipped',
        finding: topF.code,
        subject: topF.subject,
        reason: 'no_editable_slot',
      });
    }
  }

  // --- pillars -------------------------------------------------------------------------
  const boost: Array<{ key: string; f: MonthlyReviewFinding }> = [];
  const reduce: Array<{ key: string; f: MonthlyReviewFinding }> = [];
  for (const f of findings) {
    const isDrift = f.code === 'PILLAR_DRIFT';
    if (!isDrift && f.code !== 'PERFORMANCE_TOP_PILLAR' && f.code !== 'PERFORMANCE_WEAK_PILLAR')
      continue;
    const key = pillarKey(f.subject);
    if (!key) {
      out.push({ kind: 'skipped', finding: f.code, subject: f.subject, reason: 'unknown_pillar' });
      continue;
    }
    const drift = Number(f.facts.drift_pct ?? 0);
    const up = isDrift ? drift < 0 : f.code === 'PERFORMANCE_TOP_PILLAR';
    const list = up ? boost : reduce;
    if (!list.some((x) => x.key === key)) list.push({ key, f });
  }
  const pillarCount = () => {
    const counts = new Map<string, number>(input.context.pillars.map((p) => [p.key, 0]));
    for (const i of items)
      if (i.pillar_key) counts.set(i.pillar_key, (counts.get(i.pillar_key) ?? 0) + 1);
    return counts;
  };
  const reduceKeys = new Set(reduce.map((r) => r.key));
  const relieved = new Set<string>();
  const shift = (item: NextWeekPlanItem, to: string, f: MonthlyReviewFinding) => {
    touched.add(item.id);
    if (item.pillar_key) relieved.add(item.pillar_key);
    out.push({
      kind: 'pillar_shift',
      content_id: item.id,
      channel: item.channel,
      planned_at: item.planned_at,
      from: item.pillar_key,
      to,
      finding: f.code,
      subject: f.subject,
    });
    (item as { pillar_key: string | null }).pillar_key = to;
  };
  for (const b of boost) {
    let item = open().find(
      (i) => i.pillar_key && reduceKeys.has(i.pillar_key) && i.pillar_key !== b.key,
    );
    if (!item) {
      const counts = pillarCount();
      const busiest = [...counts.entries()]
        .filter(([k, n]) => k !== b.key && n >= 2)
        .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0];
      item = busiest ? open().find((i) => i.pillar_key === busiest) : undefined;
    }
    if (item) shift(item, b.key, b.f);
    else
      out.push({
        kind: 'skipped',
        finding: b.f.code,
        subject: b.f.subject,
        reason: 'no_editable_slot',
      });
  }
  for (const r of reduce) {
    if (relieved.has(r.key)) continue;
    const counts = pillarCount();
    const target = [...counts.entries()]
      .filter(([k]) => k !== r.key && !reduceKeys.has(k))
      .sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]))[0]?.[0];
    const item = target ? open().find((i) => i.pillar_key === r.key) : undefined;
    if (item && target) shift(item, target, r.f);
    else
      out.push({
        kind: 'skipped',
        finding: r.f.code,
        subject: r.f.subject,
        reason: 'no_editable_slot',
      });
  }

  // --- cadence -------------------------------------------------------------------------
  let adds = 0;
  const maxAdds = input.maxAdds ?? REVIEW_APPLY_LIMITS.maxAdds;
  const weekStartMs = input.weekStart.getTime();
  for (const f of findings) {
    if (f.code === 'CADENCE_AHEAD') {
      out.push({ kind: 'skipped', finding: f.code, subject: f.subject, reason: 'informational' });
      continue;
    }
    if (f.code !== 'CADENCE_SHORTFALL' && f.code !== 'CADENCE_MISSED') continue;
    const row = cadenceOf(f.subject);
    const channelItems = items.filter(
      (i) => normalizePlanChannel(i.channel) === normalizePlanChannel(f.subject),
    );
    const missing = Math.max(0, Math.floor(row?.posts_per_week ?? 0) - channelItems.length);
    if (!row || missing === 0) {
      out.push({
        kind: 'skipped',
        finding: f.code,
        subject: f.subject,
        reason: 'week_already_full',
      });
      continue;
    }
    const formats = (row.formats ?? [])
      .map((x) => normalizePlanFormat(x))
      .filter((x): x is PlanContentType => x != null);
    const usedDays = new Map<number, number>();
    for (const i of channelItems) {
      const d = dayOffset(i.planned_at, weekStartMs);
      usedDays.set(d, (usedDays.get(d) ?? 0) + 1);
    }
    for (let j = 0; j < missing; j += 1) {
      if (adds >= maxAdds) {
        out.push({ kind: 'skipped', finding: f.code, subject: f.subject, reason: 'add_limit' });
        break;
      }
      const counts = pillarCount();
      for (const a of out)
        if (a.kind === 'add_slot' && a.pillar_key)
          counts.set(a.pillar_key, (counts.get(a.pillar_key) ?? 0) + 1);
      const pillar =
        [...counts.entries()].sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]))[0]?.[0] ??
        null;
      // Spread: the emptiest day for this channel, earliest first.
      let day = 0;
      for (let d = 0; d < 7; d += 1) if ((usedDays.get(d) ?? 0) < (usedDays.get(day) ?? 0)) day = d;
      usedDays.set(day, (usedDays.get(day) ?? 0) + 1);
      adds += 1;
      out.push({
        kind: 'add_slot',
        channel: row.channel,
        format: formats.length ? formats[(channelItems.length + j) % formats.length]! : 'POST',
        pillar_key: pillar,
        day_offset: day,
        finding: f.code,
        subject: f.subject,
      });
    }
  }

  for (const f of findings) {
    if (NOT_SLOT_EDITS.has(f.code))
      out.push({
        kind: 'skipped',
        finding: f.code,
        subject: f.subject,
        reason: 'not_plan_actionable',
      });
  }
  return out;
}

/** Monday (YYYY-MM-DD) of the week after the local date `todayKey`. */
export function nextWeekStartKey(todayKey: string): string {
  const d = new Date(todayKey + 'T00:00:00.000Z');
  const dow = d.getUTCDay(); // 0 = Sunday
  const add = (8 - dow) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}
