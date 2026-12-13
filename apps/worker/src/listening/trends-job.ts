import {
  getPrisma,
  saveTrendFailure,
  saveTrendSuccess,
  trendTermsForBrand,
  type BrandTrendTerms,
} from '@oma/db';
import { hasArabic, safeSourceError, summarizeInterest } from '@oma/domain';
import {
  GoogleTrendsClient,
  TrendsRateLimitedError,
  type TrendsFetchResult,
} from './google-trends';

/**
 * Weekly Google Trends job: interest over time + rising related queries for each brand's product
 * categories and keywords, in the brand's country. State lives in ListeningTrend (fetchedAt,
 * failCount, nextRetryAt), so it catches up after downtime by itself: first tick 5 min after boot,
 * then every 6 h; a term is only fetched again after TRENDS_REFRESH_DAYS.
 *
 * Env:
 * - GOOGLE_TRENDS_JOB=false disables it (default on).
 * - SERPAPI_KEY: use SerpAPI's google_trends engine (falls back to the free endpoints on error).
 * - TRENDS_DEFAULT_GEO: ISO country when the brand's country cannot be derived (else worldwide).
 * - TRENDS_REFRESH_DAYS (3–30, default 7), TRENDS_MAX_TERMS_PER_TICK (1–200, default 30),
 *   TRENDS_BRANDS_PER_TICK (1–100, default 10), TRENDS_MIN_INTERVAL_MS (500–60000, default 2500).
 */
export function trendsJobEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.GOOGLE_TRENDS_JOB ?? 'true').trim().toLowerCase();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && raw !== undefined && raw !== ''
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
}

const DAY_MS = 86_400_000;
/** Never try the same term twice within this window, whatever the outcome. */
const MIN_RETRY_GAP_MS = 12 * 3_600_000;

export type TrendRowState = {
  term: string;
  status: string;
  fetchedAt: Date | null;
  attemptedAt: Date | null;
  nextRetryAt: Date | null;
};

/** Terms that need a fetch now (never fetched, stale, or failed and past their backoff). Pure. */
export function trendsDue(input: {
  terms: ReadonlyArray<{ term: string; kind: 'CATEGORY' | 'KEYWORD' }>;
  rows: ReadonlyArray<TrendRowState>;
  now: Date;
  refreshDays: number;
}): Array<{ term: string; kind: 'CATEGORY' | 'KEYWORD' }> {
  const byTerm = new Map(input.rows.map((r) => [r.term, r]));
  const due = input.terms.filter((t) => {
    const row = byTerm.get(t.term);
    if (!row) return true;
    if (row.attemptedAt && input.now.getTime() - row.attemptedAt.getTime() < MIN_RETRY_GAP_MS) {
      return false;
    }
    if (row.status === 'FAILED') {
      return !row.nextRetryAt || row.nextRetryAt.getTime() <= input.now.getTime();
    }
    return (
      !row.fetchedAt || input.now.getTime() - row.fetchedAt.getTime() >= input.refreshDays * DAY_MS
    );
  });
  // Never-fetched first, then the stalest; categories before keywords.
  return due.sort((a, b) => {
    const ra = byTerm.get(a.term)?.fetchedAt?.getTime() ?? 0;
    const rb = byTerm.get(b.term)?.fetchedAt?.getTime() ?? 0;
    return ra - rb || (a.kind === b.kind ? 0 : a.kind === 'CATEGORY' ? -1 : 1);
  });
}

export type TrendsTickResult = {
  skipped: boolean;
  reason?: string;
  brands: number;
  due: number;
  fetched: number;
  cached: number;
  failed: number;
  rateLimited: boolean;
};

export type TrendsDeps = {
  client?: Pick<GoogleTrendsClient, 'fetchTerm'>;
  termsFor?: (tenantId: string, brandId: string) => Promise<BrandTrendTerms>;
};

/** In-process cache so brands sharing a term + country never refetch within a day. */
const sharedCache = new Map<string, { at: number; result: TrendsFetchResult }>();

export async function runListeningTrendsTick(
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  deps: TrendsDeps = {},
): Promise<TrendsTickResult> {
  const result: TrendsTickResult = {
    skipped: false,
    brands: 0,
    due: 0,
    fetched: 0,
    cached: 0,
    failed: 0,
    rateLimited: false,
  };
  if (!trendsJobEnabled(env)) return { ...result, skipped: true, reason: 'disabled' };
  const refreshDays = intEnv(env.TRENDS_REFRESH_DAYS, 7, 3, 30);
  const maxTerms = intEnv(env.TRENDS_MAX_TERMS_PER_TICK, 30, 1, 200);
  const maxBrands = intEnv(env.TRENDS_BRANDS_PER_TICK, 10, 1, 100);
  const client =
    deps.client ??
    new GoogleTrendsClient({
      env,
      minIntervalMs: intEnv(env.TRENDS_MIN_INTERVAL_MS, 2500, 500, 60_000),
    });
  const termsFor = deps.termsFor ?? ((t, b) => trendTermsForBrand(t, b, env));

  const prisma = getPrisma();
  const [withProducts, withTopics] = await Promise.all([
    prisma.brandProduct.findMany({
      where: { kind: 'PRODUCT', currentSnapshotId: { not: null } },
      distinct: ['tenantId', 'brandId'],
      select: { tenantId: true, brandId: true },
      take: 500,
    }),
    prisma.listeningRule.findMany({
      where: { kind: 'TOPIC', isLive: true, brandId: { not: null } },
      distinct: ['tenantId', 'brandId'],
      select: { tenantId: true, brandId: true },
      take: 500,
    }),
  ]);
  const seen = new Set<string>();
  const candidates: Array<{ tenantId: string; brandId: string }> = [];
  for (const c of [...withProducts, ...withTopics]) {
    if (!c.brandId || seen.has(c.tenantId + ':' + c.brandId)) continue;
    seen.add(c.tenantId + ':' + c.brandId);
    candidates.push({ tenantId: c.tenantId, brandId: c.brandId });
  }
  const live = candidates.length
    ? await prisma.brandWorkspace.findMany({
        where: { id: { in: candidates.map((c) => c.brandId) }, archivedAt: null, deletedAt: null },
        select: { id: true },
      })
    : [];
  const liveSet = new Set(live.map((b) => b.id));
  let budget = maxTerms;

  for (const brand of candidates.filter((c) => liveSet.has(c.brandId)).slice(0, maxBrands)) {
    if (budget <= 0 || result.rateLimited) break;
    result.brands += 1;
    let plan: BrandTrendTerms;
    try {
      plan = await termsFor(brand.tenantId, brand.brandId);
    } catch {
      continue;
    }
    if (!plan.terms.length) continue;
    const rows = await prisma.listeningTrend.findMany({
      where: { tenantId: brand.tenantId, brandId: brand.brandId, geo: plan.geo },
      select: { term: true, status: true, fetchedAt: true, attemptedAt: true, nextRetryAt: true },
    });
    const due = trendsDue({ terms: plan.terms, rows, now, refreshDays });
    result.due += due.length;
    for (const item of due) {
      if (budget <= 0) break;
      const cacheKey = plan.geo + '|' + item.term.toLowerCase();
      const hit = sharedCache.get(cacheKey);
      try {
        let res: TrendsFetchResult;
        if (hit && now.getTime() - hit.at < DAY_MS) {
          res = hit.result;
          result.cached += 1;
        } else {
          budget -= 1;
          res = await client.fetchTerm(item.term, plan.geo, hasArabic(item.term) ? 'ar' : 'en-US');
          sharedCache.set(cacheKey, { at: now.getTime(), result: res });
          if (sharedCache.size > 500) sharedCache.delete(sharedCache.keys().next().value!);
        }
        await saveTrendSuccess({
          tenantId: brand.tenantId,
          brandId: brand.brandId,
          geo: plan.geo,
          term: item.term,
          kind: item.kind,
          provider: res.provider,
          interest: summarizeInterest(res.points.slice(-52)),
          rising: res.rising,
          now,
        });
        result.fetched += 1;
      } catch (err) {
        result.failed += 1;
        await saveTrendFailure({
          tenantId: brand.tenantId,
          brandId: brand.brandId,
          geo: plan.geo,
          term: item.term,
          kind: item.kind,
          error: safeSourceError(err),
          now,
        }).catch(() => undefined);
        if (err instanceof TrendsRateLimitedError) {
          result.rateLimited = true;
          break;
        }
      }
    }
  }
  return result;
}

/** Test hook. */
export function clearTrendsCache() {
  sharedCache.clear();
}
