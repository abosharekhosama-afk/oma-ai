import { loadBrandHookStats } from '@oma/db';
import {
  HOOK_WINNER_MIN_POSTS,
  HOOK_WINNER_MIN_SCORE,
  type HookStatRow,
  type HookStats,
} from '@oma/domain';

const row = (r: HookStatRow | null) =>
  r
    ? {
        key: r.key,
        posts: r.posts,
        avg_score: r.avgScore,
        vs_typical_pct: r.vsTypicalPct,
        underperforming_posts: r.underperformingPosts,
        ab_wins: r.abWins,
        ab_tests: r.abTests,
      }
    : null;

type Scope = Omit<HookStats['overall'], never> & { platform?: string };

function scopeView(s: Scope) {
  return {
    ...(s.platform ? { platform: s.platform } : {}),
    posts: s.posts,
    hooks: s.hooks.map(row),
    ctas: s.ctas.map(row),
    best_hook: row(s.bestHook),
    best_cta: row(s.bestCta),
  };
}

/** Which hook / CTA types perform best by D7 score, overall and per platform. */
export async function hookStatsForBrand(tenantId: string, brandId: string, days?: unknown) {
  const n = Number(days);
  const windowDays = Number.isFinite(n) ? Math.min(180, Math.max(14, Math.round(n))) : 90;
  const stats = await loadBrandHookStats({ tenantId, brandId, windowDays });
  return {
    data: {
      window_days: windowDays,
      tagged_posts: stats.taggedPosts,
      scored_posts: stats.scoredPosts,
      winner_rule: { min_posts: HOOK_WINNER_MIN_POSTS, min_score: HOOK_WINNER_MIN_SCORE },
      overall: scopeView(stats.overall),
      platforms: stats.platforms.map((p) => scopeView(p)),
    },
  };
}
