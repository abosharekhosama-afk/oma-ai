import { KPI_METRIC_UNITS, type StrategyKpiMetric } from './kpi-scorecard';

/**
 * Phase 4: dynamic KPI targets from the brand's own history.
 *
 * AUTO (default): target = median of the same metric over the previous N windows of the same
 * length (the brand's baseline) × (1 + uplift). When there is not enough history (new brands),
 * the static target the user typed is used; with no static target a plan-based default
 * (posts_published from cadence, publish_rate 90%) applies; otherwise there is no target.
 * FIXED: the user's static target, always (an explicit pin).
 */
export const KPI_TARGET_MODES = ['AUTO', 'FIXED'] as const;
export type KpiTargetMode = (typeof KPI_TARGET_MODES)[number];

export function isKpiTargetMode(value: unknown): value is KpiTargetMode {
  return typeof value === 'string' && (KPI_TARGET_MODES as readonly string[]).includes(value);
}

export const KPI_DYNAMIC_DEFAULTS = {
  /** Previous windows measured for the baseline. */
  historyWindows: 3,
  /** Windows with data needed before the baseline replaces the static target. */
  minWindows: 2,
  /** Default growth over the baseline, percent. */
  upliftPct: 10,
  /** Default publish rate target for new brands, percent. */
  publishRatePct: 90,
} as const;

export type KpiTargetSource = 'dynamic' | 'fixed' | 'static_fallback' | 'default' | 'none';

export type KpiTargetResult = {
  target: number | null;
  source: KpiTargetSource;
  /** Median of the historical windows (null when not enough history). */
  baseline: number | null;
  /** Historical windows that had data. */
  history_windows: number;
  uplift_pct: number | null;
};

/** The N windows of the same length immediately before `window`, newest first. */
export function previousKpiWindows(
  window: { from: Date; to: Date },
  count: number = KPI_DYNAMIC_DEFAULTS.historyWindows,
): Array<{ from: Date; to: Date }> {
  const len = Math.max(1, window.to.getTime() - window.from.getTime());
  const out: Array<{ from: Date; to: Date }> = [];
  for (let i = 1; i <= count; i += 1) {
    const to = new Date(window.from.getTime() - (i - 1) * len - 1);
    out.push({ from: new Date(to.getTime() - len + 1), to });
  }
  return out;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Plan-based default for brands without history (null = no sensible default). */
export function defaultKpiTarget(
  metric: StrategyKpiMetric,
  ctx: { postsPerWeek?: number | null; days: number },
): number | null {
  if (metric === 'posts_published') {
    const ppw = ctx.postsPerWeek ?? 0;
    return ppw > 0 ? Math.max(1, Math.round((ppw * ctx.days) / 7)) : null;
  }
  if (metric === 'publish_rate') return KPI_DYNAMIC_DEFAULTS.publishRatePct;
  return null;
}

/** Resolves the target a KPI is measured against. Pure; no data is invented. */
export function resolveKpiTarget(input: {
  metric: StrategyKpiMetric;
  mode: string | null | undefined;
  staticTarget: number | null;
  /** Historical values, newest first (null = no data in that window). */
  history: ReadonlyArray<number | null>;
  fallback?: number | null;
  upliftPct?: number;
  minWindows?: number;
}): KpiTargetResult {
  const uplift = input.upliftPct ?? KPI_DYNAMIC_DEFAULTS.upliftPct;
  const minWindows = input.minWindows ?? KPI_DYNAMIC_DEFAULTS.minWindows;
  const valid = input.history.filter((v): v is number => v != null && Number.isFinite(v));
  const staticTarget =
    input.staticTarget != null && input.staticTarget > 0 ? input.staticTarget : null;
  if (input.mode === 'FIXED') {
    return {
      target: staticTarget,
      source: staticTarget != null ? 'fixed' : 'none',
      baseline: valid.length >= minWindows ? round(median(valid), 2) : null,
      history_windows: valid.length,
      uplift_pct: null,
    };
  }
  if (valid.length >= minWindows) {
    const baseline = median(valid);
    if (baseline > 0) {
      const percent = KPI_METRIC_UNITS[input.metric] === 'percent';
      let target = baseline * (1 + uplift / 100);
      if (percent) target = Math.min(100, round(target, 2));
      else target = Math.max(1, Math.ceil(target));
      return {
        target,
        source: 'dynamic',
        baseline: round(baseline, 2),
        history_windows: valid.length,
        uplift_pct: uplift,
      };
    }
  }
  if (staticTarget != null) {
    return {
      target: staticTarget,
      source: 'static_fallback',
      baseline: null,
      history_windows: valid.length,
      uplift_pct: null,
    };
  }
  const fallback = input.fallback != null && input.fallback > 0 ? input.fallback : null;
  return {
    target: fallback,
    source: fallback != null ? 'default' : 'none',
    baseline: null,
    history_windows: valid.length,
    uplift_pct: null,
  };
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Uplift percent from an env-style string (0–100), else the default. */
export function parseKpiUpliftPct(raw: string | null | undefined): number {
  const n = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(n) && n >= 0 && n <= 100
    ? n
    : KPI_DYNAMIC_DEFAULTS.upliftPct;
}
