import { PLAN_LIMIT_ALIASES, canonicalLimitKey, type PlanLimitKey, type PlanLimits } from './plans';

/**
 * Proactive plan-limit warnings (OMA-030).
 *
 * Pure computation over the existing usage metering snapshot and the effective
 * plan limits (plan catalog/DB limits after tenant overrides). A warning is
 * emitted once usage reaches a threshold band so the UI can warn *before* a
 * creation attempt fails with PLAN_LIMIT_REACHED.
 */

export const PLAN_USAGE_WARNING_THRESHOLDS = [80, 90, 100] as const;
export type PlanUsageWarningThreshold = (typeof PLAN_USAGE_WARNING_THRESHOLDS)[number];

export type PlanUsageWarningSeverity = 'approaching' | 'near' | 'reached';

export type PlanUsageWarning = {
  /** Canonical limit key (aliases such as social_channels are collapsed). */
  key: PlanLimitKey;
  used: number;
  limit: number;
  /** Whole percent of the limit used; may exceed 100 when usage is over. */
  pct: number;
  /** Highest threshold band reached: 80, 90 or 100. */
  threshold: PlanUsageWarningThreshold;
  severity: PlanUsageWarningSeverity;
  /** Remaining headroom before the limit blocks new work (0 when reached). */
  remaining: number;
};

/** Limit keys that are meaningful as usage warnings (approval_level is a mode, not usage). */
const WARNING_LIMIT_KEYS = [
  'brands',
  'social_accounts',
  'seats',
  'guests',
  'scheduled_posts_per_month',
  'posts_total',
  'storage_bytes',
  'ai_credits_per_month',
  'listening_keywords',
  'mentions_per_month',
] as const satisfies readonly PlanLimitKey[];

function severityFor(threshold: PlanUsageWarningThreshold): PlanUsageWarningSeverity {
  if (threshold >= 100) return 'reached';
  if (threshold >= 90) return 'near';
  return 'approaching';
}

/**
 * Warnings for every limit at or above 80% usage, most severe first
 * (highest pct, then key for a stable order). Unlimited (null) and
 * non-positive limits never warn; a zero limit with usage counts as reached
 * only when the caller explicitly passes it as 0 with used > 0.
 */
export function planUsageWarnings(
  usage: Partial<Record<string, number>>,
  limits: Partial<Record<string, number | null>> | PlanLimits,
): PlanUsageWarning[] {
  const warnings: PlanUsageWarning[] = [];
  const seen = new Set<string>();
  for (const rawKey of WARNING_LIMIT_KEYS) {
    const key = canonicalLimitKey(rawKey);
    if (seen.has(key)) continue;
    seen.add(key);
    const limit = (limits as Record<string, number | null | undefined>)[key];
    if (limit == null || !Number.isFinite(limit) || limit < 0) continue;
    const alias = Object.keys(PLAN_LIMIT_ALIASES).find((a) => PLAN_LIMIT_ALIASES[a] === key);
    const usedRaw = usage[key] ?? usage[rawKey] ?? (alias ? usage[alias] : undefined) ?? 0;
    const used = Number.isFinite(usedRaw) ? Math.max(0, usedRaw) : 0;
    if (limit === 0) {
      if (used > 0) {
        warnings.push({
          key,
          used,
          limit,
          pct: 100,
          threshold: 100,
          severity: 'reached',
          remaining: 0,
        });
      }
      continue;
    }
    const pct = Math.floor((used / limit) * 100);
    const threshold = [...PLAN_USAGE_WARNING_THRESHOLDS]
      .reverse()
      .find((band) => used * 100 >= band * limit);
    if (!threshold) continue;
    warnings.push({
      key,
      used,
      limit,
      pct,
      threshold,
      severity: severityFor(threshold),
      remaining: Math.max(0, limit - used),
    });
  }
  return warnings.sort((a, b) => b.pct - a.pct || a.key.localeCompare(b.key));
}
