/**
 * Google Trends (category level) — pure parsing and scoring.
 *
 * Two providers return the same normalized shape:
 *  - the public explore / widgetdata JSON endpoints (no key), and
 *  - SerpAPI's google_trends engine when SERPAPI_KEY is set.
 * Nothing here does I/O; the worker owns fetching, backoff, rate limiting and caching.
 */
import { tokenizeText } from './text';

export type TrendPoint = { t: number; value: number };
export type RisingQuery = { query: string; value: number | null; breakout: boolean };

export type TrendInterest = {
  points: TrendPoint[];
  /** Mean interest (0–100) over the whole window. */
  avg: number;
  latest: number;
  /** Mean of the most recent 4 points vs the 4 before, in percent; null without enough data. */
  recent: number;
  previous: number;
  changePct: number | null;
  direction: 'up' | 'down' | 'flat' | 'none';
};

/** Strips Google's anti-JSON-hijacking prefix (")]}'") and parses. Returns null on failure. */
export function parseTrendsJson(text: string): unknown {
  const cleaned = String(text ?? '')
    .replace(/^\)\]\}'?,?\s*/, '')
    .trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

type Widget = { id?: string; token?: string; request?: unknown };

export type ExploreWidgets = {
  timeseries: { token: string; request: unknown } | null;
  related: { token: string; request: unknown } | null;
};

export function extractExploreWidgets(json: unknown): ExploreWidgets {
  const widgets = (json as { widgets?: Widget[] } | null)?.widgets;
  const out: ExploreWidgets = { timeseries: null, related: null };
  if (!Array.isArray(widgets)) return out;
  for (const w of widgets) {
    if (!w?.token || !w.request) continue;
    if (w.id === 'TIMESERIES' && !out.timeseries)
      out.timeseries = { token: w.token, request: w.request };
    if (w.id === 'RELATED_QUERIES' && !out.related)
      out.related = { token: w.token, request: w.request };
  }
  return out;
}

export function parseTimeline(json: unknown): TrendPoint[] {
  const rows = (json as { default?: { timelineData?: unknown[] } } | null)?.default?.timelineData;
  if (!Array.isArray(rows)) return [];
  const out: TrendPoint[] = [];
  for (const r of rows) {
    const row = r as { time?: string; value?: unknown[]; isPartial?: boolean };
    const t = Number(row.time);
    const v = Number(Array.isArray(row.value) ? row.value[0] : NaN);
    // The last, still-open period is partial and would fake a drop.
    if (Number.isFinite(t) && Number.isFinite(v) && !row.isPartial) out.push({ t, value: v });
  }
  return out;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseRelatedQueries(json: unknown): { top: RisingQuery[]; rising: RisingQuery[] } {
  const lists = (json as { default?: { rankedList?: Array<{ rankedKeyword?: unknown[] }> } } | null)
    ?.default?.rankedList;
  const read = (list: { rankedKeyword?: unknown[] } | undefined, rising: boolean): RisingQuery[] =>
    (list?.rankedKeyword ?? [])
      .map((k) => {
        const row = k as { query?: string; value?: unknown; formattedValue?: string };
        const query = String(row.query ?? '').trim();
        const breakout = rising && /breakout/i.test(String(row.formattedValue ?? ''));
        return { query, value: num(row.value), breakout };
      })
      .filter((q) => q.query);
  return { top: read(lists?.[0], false).slice(0, 10), rising: read(lists?.[1], true).slice(0, 10) };
}

/* SerpAPI (engine=google_trends) */
export function parseSerpApiTimeline(json: unknown): TrendPoint[] {
  const rows = (json as { interest_over_time?: { timeline_data?: unknown[] } } | null)
    ?.interest_over_time?.timeline_data;
  if (!Array.isArray(rows)) return [];
  const out: TrendPoint[] = [];
  for (const r of rows) {
    const row = r as {
      timestamp?: string;
      values?: Array<{ extracted_value?: unknown; value?: unknown }>;
      partial_data?: boolean;
    };
    const t = Number(row.timestamp);
    const v = num(row.values?.[0]?.extracted_value ?? row.values?.[0]?.value);
    if (Number.isFinite(t) && v != null && !row.partial_data) out.push({ t, value: v });
  }
  return out;
}

export function parseSerpApiRelated(json: unknown): { top: RisingQuery[]; rising: RisingQuery[] } {
  const rq = (json as { related_queries?: { top?: unknown[]; rising?: unknown[] } } | null)
    ?.related_queries;
  const read = (list: unknown[] | undefined, rising: boolean): RisingQuery[] =>
    (list ?? [])
      .map((k) => {
        const row = k as { query?: string; extracted_value?: unknown; value?: unknown };
        const query = String(row.query ?? '').trim();
        const breakout = rising && /breakout/i.test(String(row.value ?? ''));
        return { query, value: num(row.extracted_value), breakout };
      })
      .filter((q) => q.query);
  return { top: read(rq?.top, false).slice(0, 10), rising: read(rq?.rising, true).slice(0, 10) };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Mean interest, and the most recent 4 points against the 4 before them. */
export function summarizeInterest(points: readonly TrendPoint[]): TrendInterest {
  const pts = [...points].sort((a, b) => a.t - b.t);
  const values = pts.map((p) => p.value);
  const recent = values.slice(-4);
  const previous = values.slice(-8, -4);
  const r = mean(recent);
  const p = mean(previous);
  const enough = recent.length >= 3 && previous.length >= 3;
  const changePct = enough && p > 0 ? Math.round(((r - p) / p) * 100) : null;
  return {
    points: pts,
    avg: Math.round(mean(values) * 10) / 10,
    latest: values.length ? values[values.length - 1]! : 0,
    recent: Math.round(r * 10) / 10,
    previous: Math.round(p * 10) / 10,
    changePct,
    direction:
      changePct == null ? 'none' : changePct >= 15 ? 'up' : changePct <= -15 ? 'down' : 'flat',
  };
}

export const TREND_RISING_MIN_PCT = 25;
export const TREND_RISING_MIN_INTEREST = 10;
/** A rising related query counts when it grew by at least this many percent (or broke out). */
export const TREND_QUERY_MIN_PCT = 100;

export type TrendLike = {
  term: string;
  kind?: 'CATEGORY' | 'KEYWORD' | string;
  recent: number;
  changePct: number | null;
  rising?: RisingQuery[];
};

/** Interest is meaningfully up, or related searches broke out while the term has real volume. */
export function isRisingTrend(t: Pick<TrendLike, 'recent' | 'changePct' | 'rising'>): boolean {
  if (
    t.changePct != null &&
    t.changePct >= TREND_RISING_MIN_PCT &&
    t.recent >= TREND_RISING_MIN_INTEREST
  ) {
    return true;
  }
  return (
    t.recent >= 5 &&
    (t.rising ?? []).some((q) => q.breakout || (q.value != null && q.value >= TREND_QUERY_MIN_PCT))
  );
}

function stems(...texts: Array<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const text of texts) {
    for (const s of tokenizeText(text ?? '')) {
      for (const t of s.tokens) if (t.stem.length >= 3) out.add(t.stem);
    }
  }
  return out;
}

/**
 * Does a trend term describe a product? Every stem of the term must appear in the product's
 * category (strong) or name (weaker); returns 2 / 1 / 0.
 */
export function trendProductMatch(
  term: string,
  product: { name?: string | null; category?: string | null },
): 0 | 1 | 2 {
  const t = stems(term);
  if (!t.size) return 0;
  const cat = stems(product.category);
  const name = stems(product.name);
  const all = (hay: Set<string>) => [...t].every((s) => hay.has(s));
  if (all(cat)) return 2;
  if (all(new Set([...cat, ...name]))) return 1;
  return 0;
}

/** Rising trends matching a product, best match first. */
export function risingTrendsForProduct<T extends TrendLike>(
  trends: readonly T[],
  product: { name?: string | null; category?: string | null },
): Array<{ trend: T; match: 1 | 2 }> {
  const out: Array<{ trend: T; match: 1 | 2 }> = [];
  for (const trend of trends) {
    if (!isRisingTrend(trend)) continue;
    const m = trendProductMatch(trend.term, product);
    if (m > 0) out.push({ trend, match: m as 1 | 2 });
  }
  return out.sort(
    (a, b) => b.match - a.match || (b.trend.changePct ?? 0) - (a.trend.changePct ?? 0),
  );
}

/* ───────────────────────────── geo resolution ───────────────────────────── */

const CURRENCY_GEO: Record<string, string> = {
  SAR: 'SA',
  AED: 'AE',
  EGP: 'EG',
  JOD: 'JO',
  ILS: 'IL',
  KWD: 'KW',
  QAR: 'QA',
  BHD: 'BH',
  OMR: 'OM',
  LBP: 'LB',
  IQD: 'IQ',
  MAD: 'MA',
  DZD: 'DZ',
  TND: 'TN',
  LYD: 'LY',
  GBP: 'GB',
  TRY: 'TR',
  INR: 'IN',
  PKR: 'PK',
  CAD: 'CA',
  AUD: 'AU',
};
const TLD_GEO: Record<string, string> = { uk: 'GB', ps: 'PS' };
const NON_COUNTRY_TLDS = new Set([
  'io',
  'co',
  'ai',
  'tv',
  'me',
  'fm',
  'ly',
  'ws',
  'cc',
  'to',
  'gg',
  'sh',
]);

/**
 * Best-effort ISO country for a brand (there is no explicit brand country in the product):
 * website ccTLD, then the most common price currency, then an operator default. '' = worldwide.
 */
export function resolveTrendsGeo(input: {
  websiteHost?: string | null;
  currencies?: ReadonlyArray<string | null | undefined>;
  defaultGeo?: string | null;
}): { geo: string; source: 'tld' | 'currency' | 'default' | 'none' } {
  const host = String(input.websiteHost ?? '')
    .toLowerCase()
    .replace(/^www\./, '');
  const tld = host.split('.').pop() ?? '';
  if (tld.length === 2 && !NON_COUNTRY_TLDS.has(tld) && /^[a-z]{2}$/.test(tld)) {
    return { geo: TLD_GEO[tld] ?? tld.toUpperCase(), source: 'tld' };
  }
  const counts = new Map<string, number>();
  for (const c of input.currencies ?? []) {
    const g = CURRENCY_GEO[String(c ?? '').toUpperCase()];
    if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) return { geo: best[0], source: 'currency' };
  const def = String(input.defaultGeo ?? '')
    .trim()
    .toUpperCase();
  if (/^[A-Z]{2}$/.test(def)) return { geo: def, source: 'default' };
  return { geo: '', source: 'none' };
}

/** Compact evidence-pack summary of the strongest rising terms. */
export type EvidenceTrend = {
  term: string;
  kind: string;
  change_pct: number | null;
  rising_queries: string[];
};

export function evidenceTrends(
  trends: ReadonlyArray<TrendLike & { geo?: string }>,
  max = 4,
): EvidenceTrend[] {
  return trends
    .filter((t) => isRisingTrend(t))
    .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0))
    .slice(0, max)
    .map((t) => ({
      term: t.term.slice(0, 40),
      kind: String(t.kind ?? 'CATEGORY').toLowerCase(),
      change_pct: t.changePct,
      rising_queries: (t.rising ?? []).slice(0, 2).map((q) => q.query.slice(0, 40)),
    }));
}
