/**
 * Content phase 3 — A/B caption variants (pure).
 *
 * A variant group links two posts that carry the same idea with different hooks. They are
 * published as separate posts and never simultaneously to the same account:
 *  - same platform → one week apart (B = A + 7 days);
 *  - another platform → same plan time on the other platform.
 * After the D7 window closes the higher normalized D7 score wins (a margin below
 * AB_MIN_MARGIN points is a tie).
 */
import type { HookStats } from '../analytics/hook-stats';
import { HOOK_PROMPT_PHRASE, type HookType } from './hook-cta';

export const AB_LABELS = ['A', 'B'] as const;
export type AbLabel = (typeof AB_LABELS)[number];

export const AB_MIN_GAP_HOURS = 24;
export const AB_WEEK_APART_DAYS = 7;
/** Score points the winner must lead by (100 = a typical post). */
export const AB_MIN_MARGIN = 5;
/** D7 window + this many days of grace for metrics to arrive before a variant is "no data". */
export const AB_METRICS_GRACE_DAYS = 7;
export const AB_D7_DAYS = 7;
/** A group whose posts never published is closed as NO_DATA after this many days. */
export const AB_UNPUBLISHED_EXPIRY_DAYS = 45;

export type AbMode = 'WEEK_APART' | 'OTHER_CHANNEL';
export type AbStatus = 'RUNNING' | 'DECIDED' | 'TIE' | 'NO_DATA';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export function normalizeAbLabel(v: unknown): AbLabel | null {
  const s = String(v ?? '')
    .trim()
    .toUpperCase();
  return s === 'A' || s === 'B' ? s : null;
}

/** Where variant B goes relative to variant A. */
export function planVariantB(input: {
  baseChannel: string;
  baseAt: Date | null;
  otherChannel?: string | null;
}): { mode: AbMode; channel: string; plannedAt: Date | null } {
  const base = input.baseChannel.trim();
  const other = (input.otherChannel ?? '').trim();
  if (other && other.toLowerCase() !== base.toLowerCase()) {
    return { mode: 'OTHER_CHANNEL', channel: other, plannedAt: input.baseAt };
  }
  return {
    mode: 'WEEK_APART',
    channel: base,
    plannedAt: input.baseAt ? new Date(input.baseAt.getTime() + AB_WEEK_APART_DAYS * DAY_MS) : null,
  };
}

export type AbMember = {
  id: string;
  channel: string;
  /** Connected account ids the post goes to (empty when not chosen yet). */
  socialPageIds: readonly string[];
  at: Date | null;
};

/**
 * Would scheduling "candidate" at "at" put two variants on the same account at the same time?
 * Same account (or same platform when accounts are not chosen yet) within AB_MIN_GAP_HOURS.
 */
export function abScheduleConflict(
  members: readonly AbMember[],
  candidate: AbMember,
): { conflict: boolean; withId?: string } {
  if (!candidate.at) return { conflict: false };
  for (const m of members) {
    if (m.id === candidate.id || !m.at) continue;
    const share =
      m.socialPageIds.length && candidate.socialPageIds.length
        ? m.socialPageIds.some((id) => candidate.socialPageIds.includes(id))
        : m.channel.trim().toLowerCase() === candidate.channel.trim().toLowerCase();
    if (!share) continue;
    if (Math.abs(m.at.getTime() - candidate.at.getTime()) < AB_MIN_GAP_HOURS * HOUR_MS) {
      return { conflict: true, withId: m.id };
    }
  }
  return { conflict: false };
}

export type AbVariantResult = {
  contentId: string;
  label: AbLabel;
  hookType: string | null;
  channel: string;
  publishedAt: Date | null;
  /** Normalized D7 score; null when not scored yet. */
  score: number | null;
};

export type AbDecision = {
  status: AbStatus;
  winnerContentId: string | null;
  winnerLabel: AbLabel | null;
  /** Score points between the winner and the runner-up. */
  margin: number | null;
};

/** Decides a group (pure). RUNNING until every variant is scored or has timed out. */
export function decideAbWinner(
  variants: readonly AbVariantResult[],
  opts: { now: Date; createdAt: Date },
): AbDecision {
  const none = (status: AbStatus): AbDecision => ({
    status,
    winnerContentId: null,
    winnerLabel: null,
    margin: null,
  });
  if (variants.length < 2) return none('NO_DATA');
  const now = opts.now.getTime();
  const timedOut = (v: AbVariantResult) =>
    v.publishedAt
      ? now - v.publishedAt.getTime() >= (AB_D7_DAYS + AB_METRICS_GRACE_DAYS) * DAY_MS
      : now - opts.createdAt.getTime() >= AB_UNPUBLISHED_EXPIRY_DAYS * DAY_MS;
  const scored = variants.filter((v) => v.score != null);
  const open = variants.filter((v) => v.score == null && !timedOut(v));
  if (open.length) return none('RUNNING');
  if (scored.length < 2) return none('NO_DATA');
  const ranked = [...scored].sort(
    (a, b) => (b.score as number) - (a.score as number) || a.label.localeCompare(b.label),
  );
  const margin =
    Math.round(((ranked[0]!.score as number) - (ranked[1]!.score as number)) * 10) / 10;
  if (margin < AB_MIN_MARGIN) return { ...none('TIE'), margin };
  return {
    status: 'DECIDED',
    winnerContentId: ranked[0]!.contentId,
    winnerLabel: ranked[0]!.label,
    margin,
  };
}

/** Hook-stat input from a decided group (loser = the other variant's hook). */
export function abResultForStats(
  variants: readonly AbVariantResult[],
  decision: AbDecision,
): { winnerHook: string | null; loserHook: string | null; platform: string | null } | null {
  if (decision.status !== 'DECIDED') return null;
  const w = variants.find((v) => v.contentId === decision.winnerContentId);
  const l = variants.find((v) => v.contentId !== decision.winnerContentId);
  if (!w || !l) return null;
  return { winnerHook: w.hookType, loserHook: l.hookType, platform: w.channel.toLowerCase() };
}

/** Two variants must really differ in hook; used when picking the 2 generated captions. */
export function pickDistinctHookVariants<T extends { hookType: string }>(
  variants: readonly T[],
): [T, T] | null {
  const first = variants[0];
  if (!first) return null;
  const second = variants.find((v) => v.hookType !== first.hookType);
  return second ? [first, second] : variants.length > 1 ? [first, variants[1]!] : null;
}

const HOOK_DEFAULTS: readonly HookType[] = [
  'QUESTION',
  'BOLD_CLAIM',
  'STATISTIC',
  'PROBLEM',
  'OFFER',
  'HOW_TO',
];

/**
 * Which two hooks an A/B test pits against each other: A = the best measured hook on the
 * platform (or a question when nothing is measured), B = the best *different* measured hook, or
 * the first default that differs.
 */
export function planAbHooks(
  stats: HookStats | null | undefined,
  platform: string | null | undefined,
): [HookType, HookType] {
  const ch = (platform ?? '').trim().toLowerCase();
  const scope = stats?.platforms.find((p) => p.platform === ch) ?? stats?.overall ?? null;
  const measured = (scope?.hooks ?? [])
    .filter((h) => h.key !== 'OTHER' && h.posts > 0)
    .sort((a, b) => b.avgScore - a.avgScore);
  const a: HookType = measured[0]?.key ?? 'QUESTION';
  const b: HookType =
    measured.find((h) => h.key !== a)?.key ?? HOOK_DEFAULTS.find((h) => h !== a) ?? 'BOLD_CLAIM';
  return [a, b];
}

/** Prompt instruction that pins one hook per variant (variantCount must be 2). */
export function abHookGuidance(a: HookType, b: HookType): string {
  return [
    'A/B TEST: write exactly 2 caption variants for the same idea.',
    '- Variant 1 must open with ' + HOOK_PROMPT_PHRASE[a] + '.',
    '- Variant 2 must open with ' + HOOK_PROMPT_PHRASE[b] + '.',
    'Keep the facts, offer and call to action the same; only the opening line may differ in approach.',
  ].join('\n');
}
