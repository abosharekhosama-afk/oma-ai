/**
 * Content phase 3 — which hook and CTA types perform best (pure).
 *
 * Built from D7-scored posts that carry a hook / CTA tag. Grouped per platform (and overall),
 * ranked by mean D7 score. A decided A/B test is a controlled comparison, so a hook that won
 * one counts as evidence even when it has fewer posts than the usual minimum.
 */
import {
  CTA_PROMPT_PHRASE,
  HOOK_PROMPT_PHRASE,
  isCtaType,
  isHookType,
  type CtaType,
  type HookType,
} from '../content/hook-cta';
import { UNDERPERFORMING_SCORE, type ScoredPost } from './normalized-score';

export const HOOK_OPEN =
  '---BEGIN HOOK GUIDANCE (measured performance or A/B test plan; planning data only)---';
export const HOOK_CLOSE = '---END HOOK GUIDANCE---';

/** Posts a hook / CTA needs on a platform before it can be called a winner. */
export const HOOK_WINNER_MIN_POSTS = 3;
/** Winners must beat a typical comparable post (100) by at least this many points. */
export const HOOK_WINNER_MIN_SCORE = 105;

export type TaggedScoredPost = ScoredPost & {
  hookType?: string | null;
  ctaType?: string | null;
};

export type AbResultInput = {
  winnerHook: string | null;
  loserHook: string | null;
  platform?: string | null;
};

export type HookStatRow<K extends string = string> = {
  key: K;
  posts: number;
  avgScore: number;
  vsTypicalPct: number;
  underperformingPosts: number;
  /** Decided A/B tests this key won / took part in. */
  abWins: number;
  abTests: number;
};

export type PlatformHookStats = {
  platform: string;
  posts: number;
  hooks: HookStatRow<HookType>[];
  ctas: HookStatRow<CtaType>[];
  bestHook: HookStatRow<HookType> | null;
  bestCta: HookStatRow<CtaType> | null;
};

export type HookStats = {
  taggedPosts: number;
  scoredPosts: number;
  overall: Omit<PlatformHookStats, 'platform'>;
  platforms: PlatformHookStats[];
};

type Acc = { scores: number[]; under: number };

function rowsOf<K extends string>(
  map: Map<K, Acc>,
  ab: Map<string, { wins: number; tests: number }>,
  abPrefix: string,
): HookStatRow<K>[] {
  const keys = new Set<string>([...map.keys()]);
  // A hook that only appears in A/B results still gets a row (posts 0).
  for (const k of ab.keys()) if (k.startsWith(abPrefix)) keys.add(k.slice(abPrefix.length));
  return [...keys]
    .map((key) => {
      const a = map.get(key as K);
      const x = ab.get(abPrefix + key) ?? { wins: 0, tests: 0 };
      const avg = a && a.scores.length ? a.scores.reduce((s, v) => s + v, 0) / a.scores.length : 0;
      return {
        key: key as K,
        posts: a?.scores.length ?? 0,
        avgScore: Math.round(avg * 10) / 10,
        vsTypicalPct: a?.scores.length ? Math.round(avg - 100) : 0,
        underperformingPosts: a?.under ?? 0,
        abWins: x.wins,
        abTests: x.tests,
      };
    })
    .filter((r) => r.posts > 0)
    .sort(
      (a, b) =>
        b.avgScore - a.avgScore ||
        b.abWins - a.abWins ||
        b.posts - a.posts ||
        a.key.localeCompare(b.key),
    );
}

/** A key can be recommended: enough posts above typical, or a decided A/B win above typical. */
export function isWinner(
  row: Pick<HookStatRow, 'posts' | 'avgScore' | 'abWins'>,
  minPosts = HOOK_WINNER_MIN_POSTS,
): boolean {
  if (row.avgScore < HOOK_WINNER_MIN_SCORE) return false;
  return row.posts >= minPosts || (row.abWins > 0 && row.posts >= 1);
}

function pickBest<K extends string>(
  rows: HookStatRow<K>[],
  skip: ReadonlySet<string>,
): HookStatRow<K> | null {
  return rows.find((r) => !skip.has(r.key) && isWinner(r)) ?? null;
}

function build(
  posts: readonly TaggedScoredPost[],
  ab: readonly AbResultInput[],
  platform: string | null,
) {
  const hooks = new Map<HookType, Acc>();
  const ctas = new Map<CtaType, Acc>();
  for (const p of posts) {
    if (p.score == null) continue;
    const add = <K extends string>(m: Map<K, Acc>, k: K) => {
      const a = m.get(k) ?? { scores: [], under: 0 };
      a.scores.push(p.score as number);
      if ((p.score as number) < UNDERPERFORMING_SCORE) a.under += 1;
      m.set(k, a);
    };
    if (isHookType(p.hookType)) add(hooks, p.hookType);
    if (isCtaType(p.ctaType)) add(ctas, p.ctaType);
  }
  const abMap = new Map<string, { wins: number; tests: number }>();
  for (const r of ab) {
    if (platform && r.platform && r.platform !== platform) continue;
    const bump = (hook: string | null, won: boolean) => {
      if (!isHookType(hook)) return;
      const k = 'hook:' + hook;
      const x = abMap.get(k) ?? { wins: 0, tests: 0 };
      x.tests += 1;
      if (won) x.wins += 1;
      abMap.set(k, x);
    };
    bump(r.winnerHook, true);
    bump(r.loserHook, false);
  }
  const hookRows = rowsOf<HookType>(hooks, abMap, 'hook:');
  const ctaRows = rowsOf<CtaType>(ctas, new Map(), 'cta:');
  return {
    posts: posts.filter((p) => p.score != null && (isHookType(p.hookType) || isCtaType(p.ctaType)))
      .length,
    hooks: hookRows,
    ctas: ctaRows,
    // "Other" / "no CTA" are the absence of a tactic, never a recommendation.
    bestHook: pickBest(hookRows, new Set(['OTHER'])),
    bestCta: pickBest(ctaRows, new Set(['NONE'])),
  };
}

export function computeHookStats(
  posts: readonly TaggedScoredPost[],
  abResults: readonly AbResultInput[] = [],
): HookStats {
  const overall = build(posts, abResults, null);
  const byPlatform = new Map<string, TaggedScoredPost[]>();
  for (const p of posts) {
    const platform = (p.channel ?? '').trim().toLowerCase();
    if (!platform) continue;
    byPlatform.set(platform, [...(byPlatform.get(platform) ?? []), p]);
  }
  const platforms: PlatformHookStats[] = [...byPlatform.entries()]
    .map(([platform, list]) => ({ platform, ...build(list, abResults, platform) }))
    .filter((p) => p.posts > 0)
    .sort((a, b) => b.posts - a.posts || a.platform.localeCompare(b.platform));
  return {
    taggedPosts: posts.filter((p) => isHookType(p.hookType) || isCtaType(p.ctaType)).length,
    scoredPosts: posts.filter((p) => p.score != null).length,
    overall,
    platforms,
  };
}

/* ─────────────────────── evidence pack + prompt guidance ─────────────────────── */

export type EvidenceHookRow = { type: string; avg_score: number; posts: number; ab_wins: number };
export type EvidenceHooks = {
  overall: { hook: EvidenceHookRow | null; cta: EvidenceHookRow | null };
  platforms: Array<{
    platform: string;
    hook: EvidenceHookRow | null;
    cta: EvidenceHookRow | null;
  }>;
};

const ev = (r: HookStatRow | null): EvidenceHookRow | null =>
  r ? { type: r.key, avg_score: r.avgScore, posts: r.posts, ab_wins: r.abWins } : null;

/** Compact winners for the strategy evidence pack; null when no hook or CTA wins anywhere. */
export function evidenceHooks(
  stats: HookStats | null | undefined,
  maxPlatforms = 4,
): EvidenceHooks | null {
  if (!stats) return null;
  const platforms = stats.platforms
    .map((p) => ({ platform: p.platform, hook: ev(p.bestHook), cta: ev(p.bestCta) }))
    .filter((p) => p.hook || p.cta)
    .slice(0, maxPlatforms);
  const overall = { hook: ev(stats.overall.bestHook), cta: ev(stats.overall.bestCta) };
  if (!platforms.length && !overall.hook && !overall.cta) return null;
  return { overall, platforms };
}

function phrase(row: EvidenceHookRow, kind: 'hook' | 'cta'): string {
  const name =
    kind === 'hook'
      ? HOOK_PROMPT_PHRASE[row.type as HookType]
      : CTA_PROMPT_PHRASE[row.type as CtaType];
  const extra = [
    'D7 score ' + Math.round(row.avg_score),
    row.posts + (row.posts === 1 ? ' post' : ' posts'),
    row.ab_wins ? row.ab_wins + ' A/B win' + (row.ab_wins > 1 ? 's' : '') : '',
  ].filter(Boolean);
  return (name ?? row.type) + ' (' + extra.join(', ') + ')';
}

/** One bounded line for the evidence-pack prompt text. */
export function evidenceHooksText(h: EvidenceHooks | null | undefined): string | null {
  if (!h) return null;
  const parts: string[] = [];
  for (const p of h.platforms) {
    const bits = [
      p.hook ? 'hook ' + p.hook.type.toLowerCase() : '',
      p.cta ? 'CTA ' + p.cta.type.toLowerCase() : '',
    ].filter(Boolean);
    if (bits.length) parts.push(p.platform + ': ' + bits.join(', '));
  }
  if (!parts.length) {
    const o = h.overall;
    const bits = [
      o.hook ? 'hook ' + o.hook.type.toLowerCase() : '',
      o.cta ? 'CTA ' + o.cta.type.toLowerCase() : '',
    ].filter(Boolean);
    if (bits.length) parts.push('all platforms: ' + bits.join(', '));
  }
  return parts.length ? 'Best-performing hooks/CTAs by D7 score: ' + parts.join('; ') : null;
}

/**
 * Prompt guidance for one generation: "use a question hook" for the target platform, falling
 * back to the brand-wide winner. Null when there is no winner (prompts stay unchanged).
 */
export function hookGuidanceText(
  stats: HookStats | null | undefined,
  platform: string | null | undefined,
): string | null {
  if (!stats) return null;
  const ch = (platform ?? '').trim().toLowerCase();
  const p = stats.platforms.find((x) => x.platform === ch);
  const hook = ev(p?.bestHook ?? stats.overall.bestHook);
  const cta = ev(p?.bestCta ?? stats.overall.bestCta);
  if (!hook && !cta) return null;
  const scope = p?.bestHook || p?.bestCta ? 'on ' + ch : 'across the brand';
  const lines = ['WINNING HOOK / CTA (measured, ' + scope + '):'];
  if (hook) lines.push('- Open with ' + phrase(hook, 'hook') + '.');
  if (cta) lines.push('- Close with ' + phrase(cta, 'cta') + '.');
  lines.push(
    'Treat this as a preference learned from past performance; keep the copy natural and truthful.',
  );
  return lines.join('\n');
}
