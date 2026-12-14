import { bucketKey, bucketKeys, type AnalyticsRange } from './analytics-range';
import { delta, previousRange } from './analytics-content';

/**
 * Phase 1 — social metrics for the analytics overview, computed from MEASURED data only:
 * PostMetricSnapshot (latest insights of every published post, bucketed by publish date) and
 * SocialAccountDailySnapshot (followers / profile views per account per day). Nothing is
 * estimated; a metric with no measured value is listed in `unavailable`.
 */
export type SocialPostRow = {
  publishedAt: Date;
  network: string;
  reach: number | null;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
};

export type SocialAccountRow = {
  socialPageId: string;
  network: string;
  day: string;
  followers: number | null;
  profileViews: number | null;
  /** Reddit total karma (other networks: null / undefined). */
  karma?: number | null;
};

/** Latest karma per account summed (Reddit); null when no account reports karma. */
export function latestKarma(rows: readonly SocialAccountRow[]): number | null {
  const last = new Map<string, { day: string; v: number }>();
  for (const r of rows) {
    if (r.karma == null || !Number.isFinite(r.karma)) continue;
    const p = last.get(r.socialPageId);
    if (!p || r.day >= p.day) last.set(r.socialPageId, { day: r.day, v: r.karma });
  }
  if (!last.size) return null;
  let sum = 0;
  for (const v of last.values()) sum += v.v;
  return sum;
}

export const SOCIAL_METRICS = [
  'reach',
  'impressions',
  'engagements',
  'engagement_rate',
  'views',
  'followers',
  'profile_views',
] as const;
export type SocialMetric = (typeof SOCIAL_METRICS)[number];

const n0 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const has = (v: number | null | undefined) => typeof v === 'number' && Number.isFinite(v);

type Totals = {
  posts: number;
  reach: number;
  impressions: number;
  engagements: number;
  views: number;
  measured: { reach: boolean; impressions: boolean; engagements: boolean; views: boolean };
};

function emptyTotals(): Totals {
  return {
    posts: 0,
    reach: 0,
    impressions: 0,
    engagements: 0,
    views: 0,
    measured: { reach: false, impressions: false, engagements: false, views: false },
  };
}

function add(t: Totals, p: SocialPostRow) {
  t.posts += 1;
  t.reach += n0(p.reach);
  t.impressions += n0(p.impressions);
  t.engagements += n0(p.likes) + n0(p.comments) + n0(p.shares);
  t.views += n0(p.views);
  if (has(p.reach)) t.measured.reach = true;
  if (has(p.impressions)) t.measured.impressions = true;
  if (has(p.likes) || has(p.comments) || has(p.shares)) t.measured.engagements = true;
  if (has(p.views)) t.measured.views = true;
}

/** Engagements ÷ reach (impressions when no reach), as a fraction; null without a denominator. */
export function engagementRateOf(t: { engagements: number; reach: number; impressions: number }) {
  const den = t.reach > 0 ? t.reach : t.impressions;
  return den > 0 ? Math.round((t.engagements / den) * 10000) / 10000 : null;
}

/** Sum over accounts of each account's last known value on/before every day key (carry forward). */
function accountSeries(
  rows: readonly SocialAccountRow[],
  pick: (r: SocialAccountRow) => number | null,
  keyOf: (day: string) => string,
  keys: readonly string[],
): Array<number | null> {
  const byPage = new Map<string, Map<string, number>>();
  for (const r of [...rows].sort((a, b) => a.day.localeCompare(b.day))) {
    const v = pick(r);
    if (v == null) continue;
    const m = byPage.get(r.socialPageId) ?? new Map<string, number>();
    m.set(keyOf(r.day), v);
    byPage.set(r.socialPageId, m);
  }
  if (!byPage.size) return keys.map(() => null);
  const last = new Map<string, number>();
  return keys.map((k) => {
    for (const [page, m] of byPage) {
      const v = m.get(k);
      if (v != null) last.set(page, v);
    }
    if (!last.size) return null;
    let sum = 0;
    for (const v of last.values()) sum += v;
    return sum;
  });
}

/** Follower growth in [fromDay, toDay]: Σ(last − first) over accounts with 2+ readings. */
export function followerGrowth(rows: readonly SocialAccountRow[]): {
  start: number | null;
  end: number | null;
  growth: number | null;
} {
  const byPage = new Map<string, { first: number; last: number; n: number }>();
  for (const r of [...rows].sort((a, b) => a.day.localeCompare(b.day))) {
    if (r.followers == null) continue;
    const p = byPage.get(r.socialPageId);
    if (!p) byPage.set(r.socialPageId, { first: r.followers, last: r.followers, n: 1 });
    else {
      p.last = r.followers;
      p.n += 1;
    }
  }
  if (!byPage.size) return { start: null, end: null, growth: null };
  let start = 0;
  let end = 0;
  let growth = 0;
  let any = false;
  for (const p of byPage.values()) {
    start += p.first;
    end += p.last;
    if (p.n >= 2) {
      growth += p.last - p.first;
      any = true;
    }
  }
  return { start, end, growth: any ? growth : null };
}

export function buildSocialOverview(input: {
  range: AnalyticsRange;
  granularity: 'day' | 'week';
  posts: readonly SocialPostRow[];
  accounts: readonly SocialAccountRow[];
  connectedAccounts: number;
}) {
  const { range } = input;
  const prev = previousRange(range);
  const keys = bucketKeys({ ...range, bucket: input.granularity });
  const bucketOf = (d: Date) => bucketKey(d, input.granularity, range.tz);
  // Day keys are UTC dates; bucket them at noon UTC so the account timezone never shifts a day.
  const dayBucket = (day: string) => bucketOf(new Date(day + 'T12:00:00.000Z'));
  const within = (d: Date, r: { from: Date; to: Date }) => d >= r.from && d <= r.to;
  const cur = emptyTotals();
  const old = emptyTotals();
  const series = new Map(keys.map((k) => [k, emptyTotals()]));
  const networks = new Map<string, Totals>();
  for (const p of input.posts) {
    if (within(p.publishedAt, range)) {
      add(cur, p);
      const s = series.get(bucketOf(p.publishedAt));
      if (s) add(s, p);
      const net = (p.network || 'unknown').toLowerCase();
      const nt = networks.get(net) ?? emptyTotals();
      add(nt, p);
      networks.set(net, nt);
    } else if (within(p.publishedAt, prev)) add(old, p);
  }
  const dayOf = (d: Date) => d.toISOString().slice(0, 10);
  const curAccounts = input.accounts.filter(
    (a) => a.day >= dayOf(range.from) && a.day <= dayOf(range.to),
  );
  const prevAccounts = input.accounts.filter(
    (a) => a.day >= dayOf(prev.from) && a.day <= dayOf(prev.to),
  );
  const growth = followerGrowth(curAccounts);
  const prevGrowth = followerGrowth(prevAccounts);
  const followerSeries = accountSeries(curAccounts, (r) => r.followers, dayBucket, keys);
  const viewsSum = (rows: readonly SocialAccountRow[]) => {
    const vals = rows.map((r) => r.profileViews).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((s, v) => s + v, 0) : null;
  };
  const profileViews = viewsSum(curAccounts);
  const prevProfileViews = viewsSum(prevAccounts);
  const kpi = (value: number | null, previous: number | null) => ({
    value,
    previous,
    delta: value == null || previous == null ? null : delta(value, previous),
  });
  const er = engagementRateOf(cur);
  const prevEr = engagementRateOf(old);
  const unavailable: SocialMetric[] = [];
  if (!cur.measured.reach) unavailable.push('reach');
  if (!cur.measured.impressions) unavailable.push('impressions');
  if (!cur.measured.engagements) unavailable.push('engagements');
  if (er == null) unavailable.push('engagement_rate');
  if (!cur.measured.views) unavailable.push('views');
  if (growth.end == null) unavailable.push('followers');
  if (profileViews == null) unavailable.push('profile_views');
  const measuredPosts = cur.posts > 0;
  return {
    connected: input.connectedAccounts > 0,
    connected_accounts: input.connectedAccounts,
    source: 'measured' as const,
    unavailable,
    posts_measured: cur.posts,
    kpis: {
      reach: kpi(cur.measured.reach ? cur.reach : null, old.measured.reach ? old.reach : null),
      impressions: kpi(
        cur.measured.impressions ? cur.impressions : null,
        old.measured.impressions ? old.impressions : null,
      ),
      engagements: kpi(
        cur.measured.engagements ? cur.engagements : null,
        old.measured.engagements ? old.engagements : null,
      ),
      engagement_rate: {
        value: er,
        previous: prevEr,
        delta: er == null || prevEr == null ? null : Math.round((er - prevEr) * 10000) / 100,
      },
      views: kpi(cur.measured.views ? cur.views : null, old.measured.views ? old.views : null),
      followers: kpi(growth.end, prevGrowth.end),
      follower_growth: kpi(growth.growth, prevGrowth.growth),
      profile_views: kpi(profileViews, prevProfileViews),
    },
    series: keys.map((k, i) => {
      const s = series.get(k)!;
      return {
        bucket: k,
        posts: s.posts,
        reach: measuredPosts ? s.reach : null,
        impressions: measuredPosts ? s.impressions : null,
        engagements: measuredPosts ? s.engagements : null,
        engagement_rate: engagementRateOf(s),
        views: measuredPosts ? s.views : null,
        followers: followerSeries[i] ?? null,
      };
    }),
    by_network: [...networks.entries()]
      .map(([network, t]) => {
        const netAccounts = curAccounts.filter((a) => a.network.toLowerCase() === network);
        const g = followerGrowth(netAccounts);
        const karma = latestKarma(netAccounts);
        return {
          network,
          posts: t.posts,
          reach: t.reach,
          impressions: t.impressions,
          engagements: t.engagements,
          engagement_rate: engagementRateOf(t),
          followers: g.end,
          follower_growth: g.growth,
          ...(karma != null ? { karma } : {}),
        };
      })
      .sort((a, b) => b.reach - a.reach || b.posts - a.posts),
  };
}

export type SocialOverview = ReturnType<typeof buildSocialOverview>;
