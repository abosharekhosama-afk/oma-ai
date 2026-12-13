import {
  newId,
  resolveTrendsGeo,
  type RisingQuery,
  type TrendInterest,
  type TrendLike,
} from '@oma/domain';
import { getPrisma } from './prisma.service';

/** Stored trends older than this are ignored by consumers (the weekly job refreshes them). */
export const TREND_MAX_AGE_DAYS = 21;
export const TREND_MAX_TERMS_PER_BRAND = 16;
const MAX_CATEGORIES = 8;
const MAX_TOPIC_KEYWORDS = 6;
const MAX_SEARCH_QUERIES = 4;

export type StoredTrend = TrendLike & {
  id: string;
  geo: string;
  kind: 'CATEGORY' | 'KEYWORD';
  provider: string | null;
  avg: number | null;
  previous: number | null;
  points: Array<[number, number]>;
  rising: RisingQuery[];
  fetchedAt: Date;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Fresh, successful trends of the brand, strongest growth first. Never throws. */
export async function loadBrandCategoryTrends(
  tenantId: string,
  brandId: string,
  now: Date = new Date(),
): Promise<StoredTrend[]> {
  try {
    const rows = await getPrisma().listeningTrend.findMany({
      where: {
        tenantId,
        brandId,
        status: 'OK',
        fetchedAt: { gte: new Date(now.getTime() - TREND_MAX_AGE_DAYS * 86_400_000) },
      },
      take: 100,
    });
    return rows
      .filter((r) => r.fetchedAt)
      .map((r) => ({
        id: r.id,
        geo: r.geo,
        term: r.term,
        kind: (r.kind === 'KEYWORD' ? 'KEYWORD' : 'CATEGORY') as 'CATEGORY' | 'KEYWORD',
        provider: r.provider,
        avg: r.avg,
        previous: r.previous,
        recent: r.recent ?? 0,
        changePct: r.changePct,
        points: parseJson<Array<[number, number]>>(r.interestJson, []),
        rising: parseJson<RisingQuery[]>(r.risingJson, []),
        fetchedAt: r.fetchedAt!,
      }))
      .sort((a, b) => (b.changePct ?? -999) - (a.changePct ?? -999));
  } catch {
    return [];
  }
}

function lastSegment(category: string): string {
  const parts = category.split(/\s*(?:>|\/|\||»|›)\s*/).filter(Boolean);
  return (parts[parts.length - 1] ?? '').replace(/\s+/g, ' ').trim();
}

export type BrandTrendTerms = {
  geo: string;
  geoSource: 'tld' | 'currency' | 'default' | 'none';
  terms: Array<{ term: string; kind: 'CATEGORY' | 'KEYWORD' }>;
};

/**
 * What to look up for a brand: its product categories (most products first), its TOPIC listening
 * keywords and top Search Console queries, in the brand's country (website ccTLD → price currency
 * → TRENDS_DEFAULT_GEO → worldwide). Never throws.
 */
export async function trendTermsForBrand(
  tenantId: string,
  brandId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BrandTrendTerms> {
  const empty: BrandTrendTerms = { geo: '', geoSource: 'none', terms: [] };
  try {
    const prisma = getPrisma();
    const [brand, products, topicRules, queries] = await Promise.all([
      prisma.brandWorkspace.findFirst({
        where: { id: brandId, tenantId },
        select: { primaryWebsiteSourceId: true },
      }),
      prisma.brandProduct.findMany({
        where: { tenantId, brandId, kind: 'PRODUCT', currentSnapshotId: { not: null } },
        select: { currentSnapshot: { select: { category: true, priceCurrency: true } } },
        take: 3000,
      }),
      prisma.listeningRule.findMany({
        where: { tenantId, brandId, kind: 'TOPIC', isLive: true },
        select: { keywordsJson: true },
        take: 20,
      }),
      prisma.keywordRankObservation.findMany({
        where: { tenantId, brandId, capturedAt: { gte: new Date(Date.now() - 28 * 86_400_000) } },
        orderBy: [{ impressions: { sort: 'desc', nulls: 'last' } }],
        take: 40,
        select: { keyword: true },
      }),
    ]);
    const source = brand?.primaryWebsiteSourceId
      ? await prisma.websiteSource.findFirst({
          where: { id: brand.primaryWebsiteSourceId },
          select: { host: true },
        })
      : null;
    const geo = resolveTrendsGeo({
      websiteHost: source?.host ?? null,
      currencies: products.map((p) => p.currentSnapshot?.priceCurrency),
      defaultGeo: env.TRENDS_DEFAULT_GEO,
    });

    const counts = new Map<string, { term: string; n: number }>();
    for (const p of products) {
      const raw = p.currentSnapshot?.category;
      if (!raw) continue;
      const term = lastSegment(raw);
      if (term.length < 3 || term.length > 40) continue;
      const k = term.toLowerCase();
      const cur = counts.get(k) ?? { term, n: 0 };
      cur.n += 1;
      counts.set(k, cur);
    }
    const categories = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, MAX_CATEGORIES);
    const seen = new Set(categories.map((c) => c.term.toLowerCase()));
    const terms: BrandTrendTerms['terms'] = categories.map((c) => ({
      term: c.term,
      kind: 'CATEGORY' as const,
    }));
    const addKeyword = (raw: string, cap: number, bucket: { n: number }) => {
      const term = raw.replace(/\s+/g, ' ').trim();
      const k = term.toLowerCase();
      if (term.length < 3 || term.length > 50 || seen.has(k) || bucket.n >= cap) return;
      seen.add(k);
      bucket.n += 1;
      terms.push({ term, kind: 'KEYWORD' });
    };
    const topicBucket = { n: 0 };
    for (const r of topicRules) {
      for (const kw of parseJson<string[]>(r.keywordsJson, [])) {
        addKeyword(String(kw).replace(/^#/, ''), MAX_TOPIC_KEYWORDS, topicBucket);
      }
    }
    const queryBucket = { n: 0 };
    for (const q of queries) addKeyword(q.keyword, MAX_SEARCH_QUERIES, queryBucket);
    return {
      geo: geo.geo,
      geoSource: geo.source,
      terms: terms.slice(0, TREND_MAX_TERMS_PER_BRAND),
    };
  } catch {
    return empty;
  }
}

export async function saveTrendSuccess(input: {
  tenantId: string;
  brandId: string;
  geo: string;
  term: string;
  kind: 'CATEGORY' | 'KEYWORD';
  provider: string;
  interest: TrendInterest;
  rising: RisingQuery[];
  now: Date;
}): Promise<void> {
  const noData = input.interest.points.length === 0;
  const data = {
    kind: input.kind,
    provider: input.provider,
    status: noData ? 'NO_DATA' : 'OK',
    interestJson: JSON.stringify(input.interest.points.map((p) => [p.t, p.value])),
    avg: input.interest.avg,
    recent: input.interest.recent,
    previous: input.interest.previous,
    changePct: input.interest.changePct,
    risingJson: JSON.stringify(input.rising.slice(0, 10)),
    fetchedAt: input.now,
    attemptedAt: input.now,
    failCount: 0,
    nextRetryAt: null,
    lastError: null,
  };
  await getPrisma().listeningTrend.upsert({
    where: {
      tenantId_brandId_geo_term: {
        tenantId: input.tenantId,
        brandId: input.brandId,
        geo: input.geo,
        term: input.term,
      },
    },
    create: {
      id: newId(),
      tenantId: input.tenantId,
      brandId: input.brandId,
      geo: input.geo,
      term: input.term,
      ...data,
    },
    update: data,
  });
}

/** Exponential retry delay after failures: 6h, 12h, 24h … capped at 3 days. */
export function trendRetryDelayMs(failCount: number): number {
  return Math.min(3 * 86_400_000, 6 * 3_600_000 * 2 ** Math.max(0, failCount - 1));
}

export async function saveTrendFailure(input: {
  tenantId: string;
  brandId: string;
  geo: string;
  term: string;
  kind: 'CATEGORY' | 'KEYWORD';
  error: string;
  now: Date;
}): Promise<void> {
  const prisma = getPrisma();
  const key = {
    tenantId_brandId_geo_term: {
      tenantId: input.tenantId,
      brandId: input.brandId,
      geo: input.geo,
      term: input.term,
    },
  };
  const existing = await prisma.listeningTrend.findUnique({ where: key });
  const failCount = (existing?.failCount ?? 0) + 1;
  const data = {
    status: 'FAILED',
    attemptedAt: input.now,
    failCount,
    nextRetryAt: new Date(input.now.getTime() + trendRetryDelayMs(failCount)),
    lastError: input.error.slice(0, 160),
  };
  if (existing) await prisma.listeningTrend.update({ where: { id: existing.id }, data });
  else {
    await prisma.listeningTrend.create({
      data: {
        id: newId(),
        tenantId: input.tenantId,
        brandId: input.brandId,
        geo: input.geo,
        term: input.term,
        kind: input.kind,
        ...data,
      },
    });
  }
}
