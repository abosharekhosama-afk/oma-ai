import { getPrisma, tenantWhere } from '@oma/db';
import { DomainError, fromSocialEnum } from '@oma/domain';
import { channelInsightsUnsupported, insightsHealthView } from './channel-analytics';

/**
 * Per-post "Analytics & Engagement" view (post card tab).
 *
 * One entry per publish target (platform account). Numbers come from the stored insights
 * (ContentPublishTarget.insightsJson), the post-age windows in PostMetricHistory (H24 / D7 / D30)
 * and the brand's own PostMetricSnapshot rows (for the "vs brand average" comparison). Nothing
 * here calls a social network: fetching stays in the worker insights queue (#292).
 */

export const POST_METRIC_KEYS = [
  'impressions',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'saves',
  'clicks',
  'engagement_rate',
] as const;
export type PostMetricKey = (typeof POST_METRIC_KEYS)[number];
export type PostMetrics = Record<PostMetricKey, number | null>;

export type PostAnalyticsStatus =
  | 'not_published'
  | 'not_connected'
  | 'no_external_id'
  | 'no_data_yet'
  | 'unsupported'
  | 'needs_reconnect'
  | 'fetch_failed'
  | 'ready';

export type ComparisonVerdict = 'above' | 'on_par' | 'below' | 'insufficient';

/** Brand average needs at least this many other posts before a verdict is shown. */
export const MIN_BASELINE_SAMPLE = 3;
/** A metric within ±10% of the average is "on par". */
export const ON_PAR_BAND = 0.1;
/** Baseline window and cap. */
export const BASELINE_DAYS = 90;
export const BASELINE_MAX_ROWS = 500;
/** A target fetched more recently than this cannot be refreshed again. */
export const REFRESH_MIN_INTERVAL_MS = 5 * 60_000;
/** Per-user cap on refresh requests (all posts together). */
export const REFRESH_USER_LIMIT = { max: 20, windowMs: 60_000 };

const emptyMetrics = (): PostMetrics => ({
  impressions: null,
  reach: null,
  views: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
  clicks: null,
  engagement_rate: null,
});

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Engagement rate (likes + comments + shares + saves) / max(reach, impressions); null w/o denominator. */
export function computeEngagementRate(m: Omit<PostMetrics, 'engagement_rate'>): number | null {
  const denom = Math.max(m.reach ?? 0, m.impressions ?? 0);
  if (m.reach == null && m.impressions == null) return null;
  const sum = (m.likes ?? 0) + (m.comments ?? 0) + (m.shares ?? 0) + (m.saves ?? 0);
  return sum / Math.max(denom, 1);
}

/** Metrics from the stored insights JSON (adds saves / clicks that the snapshot columns lack). */
export function metricsFromInsightsJson(raw: string | null | undefined): {
  metrics: PostMetrics;
  fetchedAt: string | null;
} | null {
  if (!raw) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const base = {
    impressions: finite(v.impressions),
    reach: finite(v.reach),
    views: finite(v.views),
    likes: finite(v.likes),
    comments: finite(v.comments),
    shares: finite(v.shares),
    saves: finite(v.saves),
    clicks: finite(v.clicks),
  };
  const hasAny = Object.values(base).some((x) => x != null);
  if (!hasAny) return null;
  return {
    metrics: { ...base, engagement_rate: computeEngagementRate(base) },
    fetchedAt: typeof v.fetchedAt === 'string' ? v.fetchedAt : null,
  };
}

/** Video-only metrics (YouTube Analytics) kept in insightsJson; null when none are present. */
export type VideoMetrics = {
  watch_time_minutes: number | null;
  avg_view_duration_sec: number | null;
  avg_view_percentage: number | null;
  subscribers_gained: number | null;
  impressions_ctr: number | null;
};

export function videoMetricsFromInsightsJson(raw: string | null | undefined): VideoMetrics | null {
  if (!raw) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const out: VideoMetrics = {
    watch_time_minutes: finite(v.watchTimeMinutes),
    avg_view_duration_sec: finite(v.avgViewDurationSec),
    avg_view_percentage: finite(v.avgViewPercentage),
    subscribers_gained: finite(v.subscribersGained),
    impressions_ctr: finite(v.impressionsCtr),
  };
  return Object.values(out).some((x) => x != null) ? out : null;
}

type HistoryRow = {
  window: 'H24' | 'D7' | 'D30';
  capturedAt: Date;
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  engagementRate: number | null;
};

function metricsFromRow(r: Omit<HistoryRow, 'window' | 'capturedAt'>): PostMetrics {
  return {
    ...emptyMetrics(),
    impressions: r.impressions,
    reach: r.reach,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    shares: r.shares,
    engagement_rate: r.engagementRate,
  };
}

export type SeriesPoint = {
  at: string;
  label: 'H24' | 'D7' | 'D30' | 'latest';
  metrics: PostMetrics;
};

/**
 * Metric history over time: the post-age windows (one row each) plus the latest fetch.
 * Oldest first; a latest point that duplicates a window capture is dropped.
 */
export function buildSeries(
  history: HistoryRow[],
  latest: { at: Date; metrics: PostMetrics } | null,
): SeriesPoint[] {
  const points: SeriesPoint[] = history
    .map((h) => ({
      at: h.capturedAt.toISOString(),
      label: h.window as SeriesPoint['label'],
      metrics: metricsFromRow(h),
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
  if (latest) {
    const at = latest.at.toISOString();
    const dup = points.some((p) => p.at === at);
    if (!dup) points.push({ at, label: 'latest', metrics: latest.metrics });
  }
  return points.sort((a, b) => a.at.localeCompare(b.at));
}

export type BaselineRow = {
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  views: number | null;
  engagementRate: number | null;
  contentType?: string | null;
};

export type MetricComparison = {
  value: number | null;
  average: number | null;
  delta_pct: number | null;
  verdict: ComparisonVerdict;
};

export type Comparison = {
  /** platform_format = same network and content type; platform = same network only. */
  scope: 'platform_format' | 'platform' | 'none';
  sample_size: number;
  content_type: string | null;
  metrics: Partial<Record<PostMetricKey, MetricComparison>>;
};

const COMPARED: PostMetricKey[] = [
  'impressions',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'engagement_rate',
];

const ROW_FIELD: Record<string, keyof BaselineRow> = {
  impressions: 'impressions',
  reach: 'reach',
  views: 'views',
  likes: 'likes',
  comments: 'comments',
  shares: 'shares',
  engagement_rate: 'engagementRate',
};

function average(rows: BaselineRow[], field: keyof BaselineRow): number | null {
  const vals = rows.map((r) => r[field]).filter((x): x is number => typeof x === 'number');
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

export function verdictFor(value: number | null, avg: number | null, sample: number) {
  if (value == null || avg == null || avg <= 0 || sample < MIN_BASELINE_SAMPLE) {
    return { delta: null as number | null, verdict: 'insufficient' as ComparisonVerdict };
  }
  const delta = (value - avg) / avg;
  const verdict: ComparisonVerdict =
    delta > ON_PAR_BAND ? 'above' : delta < -ON_PAR_BAND ? 'below' : 'on_par';
  return { delta: Math.round(delta * 1000) / 10, verdict };
}

/**
 * Brand average for the same platform and format. Falls back to the platform alone when fewer
 * than MIN_BASELINE_SAMPLE posts share the format. Rows must already exclude this post.
 */
export function buildComparison(
  metrics: PostMetrics | null,
  contentType: string | null,
  platformRows: BaselineRow[],
): Comparison {
  const type = contentType ? contentType.toUpperCase() : null;
  const sameFormat = type
    ? platformRows.filter((r) => (r.contentType ? r.contentType.toUpperCase() : null) === type)
    : [];
  let scope: Comparison['scope'] = 'none';
  let rows: BaselineRow[] = [];
  if (sameFormat.length >= MIN_BASELINE_SAMPLE) {
    scope = 'platform_format';
    rows = sameFormat;
  } else if (platformRows.length > 0) {
    scope = 'platform';
    rows = platformRows;
  }
  const out: Comparison['metrics'] = {};
  for (const key of COMPARED) {
    const value = metrics ? metrics[key] : null;
    const avg = average(rows, ROW_FIELD[key]!);
    const { delta, verdict } = verdictFor(value, avg, rows.length);
    out[key] = { value, average: avg, delta_pct: delta, verdict };
  }
  return { scope, sample_size: rows.length, content_type: type, metrics: out };
}

type TargetForStatus = {
  publishState: string;
  publishedAt: Date | null;
  externalPostId: string | null;
  insightsStatus: string | null;
  socialPage: { network: string; status: string } | null;
  hasMetrics: boolean;
};

export function targetAnalyticsStatus(t: TargetForStatus, network: string): PostAnalyticsStatus {
  if (t.publishState !== 'PUBLISHED') return 'not_published';
  if (channelInsightsUnsupported(network) || t.insightsStatus === 'unsupported') {
    return 'unsupported';
  }
  if (t.hasMetrics) return 'ready';
  if (!t.socialPage || t.socialPage.status !== 'CONNECTED') {
    return t.insightsStatus === 'reauth' || t.insightsStatus === 'permission'
      ? 'needs_reconnect'
      : 'not_connected';
  }
  if (!t.externalPostId) return 'no_external_id';
  if (t.insightsStatus === 'reauth' || t.insightsStatus === 'permission') return 'needs_reconnect';
  if (
    t.insightsStatus === 'failed' ||
    t.insightsStatus === 'no_data' ||
    t.insightsStatus === 'rate_limited'
  ) {
    return 'fetch_failed';
  }
  return 'no_data_yet';
}

export type RefreshState = {
  allowed: boolean;
  /** Why not: reason code the UI maps to a message. */
  reason: 'queued' | 'recent' | 'rate_limited' | 'needs_reconnect' | 'not_trackable' | null;
  retry_at: string | null;
};

/** Whether "refresh now" may queue a fetch for this target right now (no side effects). */
export function refreshState(
  t: {
    publishState: string;
    externalPostId: string | null;
    insightsStatus: string | null;
    lastInsightsAt: Date | null;
    nextInsightsAt: Date | null;
    socialPage: { network: string; status: string } | null;
  },
  now: Date,
): RefreshState {
  const net = t.socialPage ? String(fromSocialEnum(t.socialPage.network)) : '';
  if (
    t.publishState !== 'PUBLISHED' ||
    !t.externalPostId ||
    !t.socialPage ||
    channelInsightsUnsupported(net) ||
    t.insightsStatus === 'unsupported' ||
    t.insightsStatus === 'no_external_id'
  ) {
    return { allowed: false, reason: 'not_trackable', retry_at: null };
  }
  if (
    t.socialPage.status !== 'CONNECTED' ||
    t.insightsStatus === 'reauth' ||
    t.insightsStatus === 'permission'
  ) {
    return { allowed: false, reason: 'needs_reconnect', retry_at: null };
  }
  if (t.insightsStatus === 'refresh_requested') {
    return { allowed: false, reason: 'queued', retry_at: null };
  }
  if (
    t.insightsStatus === 'rate_limited' &&
    t.nextInsightsAt &&
    t.nextInsightsAt.getTime() > now.getTime()
  ) {
    return { allowed: false, reason: 'rate_limited', retry_at: t.nextInsightsAt.toISOString() };
  }
  if (t.lastInsightsAt) {
    const until = t.lastInsightsAt.getTime() + REFRESH_MIN_INTERVAL_MS;
    if (until > now.getTime()) {
      return { allowed: false, reason: 'recent', retry_at: new Date(until).toISOString() };
    }
  }
  return { allowed: true, reason: null, retry_at: null };
}

// In-memory per-user limiter (the DB interval above is the cross-instance guard).
const refreshHits = new Map<string, { count: number; resetAt: number }>();
export function checkRefreshUserLimit(userId: string, now = Date.now()): boolean {
  const e = refreshHits.get(userId);
  if (!e || e.resetAt <= now) {
    refreshHits.set(userId, { count: 1, resetAt: now + REFRESH_USER_LIMIT.windowMs });
    return true;
  }
  if (e.count >= REFRESH_USER_LIMIT.max) return false;
  e.count += 1;
  return true;
}
export function resetRefreshUserLimit() {
  refreshHits.clear();
}

async function loadItem(tenantId: string, contentId: string) {
  const item = await getPrisma().contentItem.findFirst({
    where: tenantWhere(tenantId, { id: contentId }),
    include: {
      publishTargets: { include: { socialPage: true }, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!item) throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
  return item;
}

export async function loadPostAnalytics(
  tenantId: string,
  contentId: string,
  opts: {
    now?: Date;
    /** True for client/guest audiences, who must not see hide-from-clients posts. */
    isClientAudience?: (brandId: string) => Promise<boolean>;
  } = {},
) {
  const now = opts.now ?? new Date();
  const prisma = getPrisma();
  // Brand scope is enforced by the Prisma extension (ContentItem is brand-owned).
  const item = await loadItem(tenantId, contentId);
  if (
    item.clientVisible === false &&
    opts.isClientAudience &&
    (await opts.isClientAudience(item.brandId))
  ) {
    throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
  }
  const targetIds = item.publishTargets.map((t) => t.id);
  const contentType = item.contentType ? String(item.contentType) : null;

  const [history, snapshots] = targetIds.length
    ? await Promise.all([
        prisma.postMetricHistory.findMany({
          where: { tenantId, publishTargetId: { in: targetIds } },
        }),
        prisma.postMetricSnapshot.findMany({
          where: { tenantId, publishTargetId: { in: targetIds } },
        }),
      ])
    : [[], []];

  const since = new Date(now.getTime() - BASELINE_DAYS * 24 * 3600_000);
  const networks = [
    ...new Set(item.publishTargets.map((t) => t.socialPage?.network).filter(Boolean)),
  ] as Array<NonNullable<(typeof item.publishTargets)[number]['socialPage']>['network']>;
  const baselineByNetwork = new Map<string, BaselineRow[]>();
  await Promise.all(
    networks.map(async (network) => {
      const rows = await prisma.postMetricSnapshot.findMany({
        where: {
          tenantId,
          brandId: item.brandId,
          excluded: false,
          publishedAt: { gte: since },
          socialPage: { network },
          NOT: { publishTargetId: { in: targetIds } },
        },
        orderBy: { publishedAt: 'desc' },
        take: BASELINE_MAX_ROWS,
        select: {
          impressions: true,
          reach: true,
          likes: true,
          comments: true,
          shares: true,
          views: true,
          engagementRate: true,
          contentType: true,
        },
      });
      baselineByNetwork.set(String(network), rows);
    }),
  );

  const targets = item.publishTargets.map((t) => {
    const network = t.socialPage ? String(fromSocialEnum(t.socialPage.network)) : 'unknown';
    const fromJson = metricsFromInsightsJson(t.insightsJson);
    const snap = snapshots.find((s) => s.publishTargetId === t.id) ?? null;
    const latestMetrics: PostMetrics | null = fromJson
      ? fromJson.metrics
      : snap
        ? metricsFromRow(snap)
        : null;
    const latestAt = t.lastInsightsAt ?? snap?.capturedAt ?? null;
    const rows = history.filter((h) => h.publishTargetId === t.id);
    const windows = {
      H24: null as null | { captured_at: string; metrics: PostMetrics },
      D7: null as null | { captured_at: string; metrics: PostMetrics },
      D30: null as null | { captured_at: string; metrics: PostMetrics },
    };
    for (const h of rows) {
      windows[h.window] = { captured_at: h.capturedAt.toISOString(), metrics: metricsFromRow(h) };
    }
    const status = targetAnalyticsStatus(
      {
        publishState: String(t.publishState),
        publishedAt: t.publishedAt,
        externalPostId: t.externalPostId,
        insightsStatus: t.insightsStatus,
        socialPage: t.socialPage
          ? { network: String(t.socialPage.network), status: String(t.socialPage.status) }
          : null,
        hasMetrics: Boolean(latestMetrics),
      },
      network,
    );
    const nextAt = t.nextInsightsAt;
    return {
      target_id: t.id,
      social_page_id: t.socialPageId,
      network,
      account_name: t.socialPage?.name ?? null,
      account_status: t.socialPage ? String(t.socialPage.status) : null,
      publish_state: String(t.publishState),
      published_at: (t.publishedAt ?? item.publishedAt)?.toISOString() ?? null,
      external_post_url: t.externalPostUrl ?? null,
      status,
      metrics: latestMetrics,
      video_metrics: videoMetricsFromInsightsJson(t.insightsJson),
      metrics_at: latestAt ? latestAt.toISOString() : null,
      windows,
      series: buildSeries(
        rows.map((h) => ({
          window: h.window,
          capturedAt: h.capturedAt,
          impressions: h.impressions,
          reach: h.reach,
          likes: h.likes,
          comments: h.comments,
          shares: h.shares,
          views: h.views,
          engagementRate: h.engagementRate,
        })),
        latestMetrics && latestAt ? { at: latestAt, metrics: latestMetrics } : null,
      ),
      tracking: {
        ...insightsHealthView({
          insightsStatus: t.insightsStatus,
          lastInsightsError: t.lastInsightsError,
          nextInsightsAt: nextAt,
          insightsFailureCount: t.insightsFailureCount,
        }),
        last_fetched_at: t.lastInsightsAt ? t.lastInsightsAt.toISOString() : null,
        next_fetch_at:
          nextAt && t.insightsStatus !== 'refresh_requested' ? nextAt.toISOString() : null,
        complete: t.insightsStatus === 'complete',
        refresh_queued: t.insightsStatus === 'refresh_requested',
      },
      refresh: refreshState(
        {
          publishState: String(t.publishState),
          externalPostId: t.externalPostId,
          insightsStatus: t.insightsStatus,
          lastInsightsAt: t.lastInsightsAt,
          nextInsightsAt: t.nextInsightsAt,
          socialPage: t.socialPage
            ? { network: String(t.socialPage.network), status: String(t.socialPage.status) }
            : null,
        },
        now,
      ),
      comparison: buildComparison(
        latestMetrics,
        contentType,
        t.socialPage ? (baselineByNetwork.get(String(t.socialPage.network)) ?? []) : [],
      ),
    };
  });

  const withMetrics = targets.filter((t) => t.metrics);
  const sum = (k: PostMetricKey) => {
    const vals = withMetrics.map((t) => t.metrics![k]).filter((x): x is number => x != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const totals: PostMetrics = {
    impressions: sum('impressions'),
    reach: sum('reach'),
    views: sum('views'),
    likes: sum('likes'),
    comments: sum('comments'),
    shares: sum('shares'),
    saves: sum('saves'),
    clicks: sum('clicks'),
    engagement_rate: null,
  };
  const { engagement_rate: _er, ...totalsBase } = totals;
  totals.engagement_rate = withMetrics.length ? computeEngagementRate(totalsBase) : null;

  return {
    content_id: item.id,
    brand_id: item.brandId,
    content_type: contentType,
    published: item.publishTargets.some((t) => t.publishState === 'PUBLISHED'),
    published_at: item.publishedAt ? item.publishedAt.toISOString() : null,
    has_targets: item.publishTargets.length > 0,
    totals: withMetrics.length ? totals : null,
    targets,
    generated_at: now.toISOString(),
  };
}

/**
 * Queue an immediate insights fetch for a post: marks the eligible targets
 * insightsStatus = 'refresh_requested' and nextInsightsAt = now, which the worker's insights
 * tick (#292 queue, every few minutes) picks up first.
 */
export async function queuePostInsightsRefresh(
  tenantId: string,
  userId: string,
  contentId: string,
  opts: { targetId?: string | null; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  if (!checkRefreshUserLimit(userId, now.getTime())) {
    throw new DomainError(
      'RATE_LIMITED',
      'Too many refresh requests. Try again in a minute.',
      429,
      'errors.rate_limited',
    );
  }
  const item = await loadItem(tenantId, contentId);
  const candidates = opts.targetId
    ? item.publishTargets.filter((t) => t.id === opts.targetId)
    : item.publishTargets;
  if (opts.targetId && candidates.length === 0) {
    throw new DomainError('NOT_FOUND', 'Publish target not found', 404, 'errors.not_found');
  }
  const prisma = getPrisma();
  const queued: string[] = [];
  const skipped: Array<{
    target_id: string;
    reason: NonNullable<RefreshState['reason']>;
    retry_at: string | null;
  }> = [];
  for (const t of candidates) {
    const state = refreshState(t, now);
    if (!state.allowed) {
      if (state.reason)
        skipped.push({ target_id: t.id, reason: state.reason, retry_at: state.retry_at });
      continue;
    }
    // Compare-and-set on the version we evaluated so a double click queues once.
    const res = await prisma.contentPublishTarget.updateMany({
      where: {
        id: t.id,
        tenantId,
        lastInsightsAt: t.lastInsightsAt,
        NOT: { insightsStatus: 'refresh_requested' },
      },
      data: { insightsStatus: 'refresh_requested', nextInsightsAt: now },
    });
    if (res.count === 1) queued.push(t.id);
  }
  if (queued.length === 0 && skipped.length > 0 && !skipped.some((s) => s.reason === 'queued')) {
    const first = skipped[0]!;
    const tooSoon = first.reason === 'recent' || first.reason === 'rate_limited';
    throw new DomainError(
      tooSoon ? 'RATE_LIMITED' : 'CONFLICT_STATE',
      first.reason === 'needs_reconnect'
        ? 'Reconnect the account to resume insights'
        : first.reason === 'not_trackable'
          ? 'This post has no trackable insights'
          : 'Insights were refreshed recently; try again later',
      tooSoon ? 429 : 409,
      'errors.insights_refresh_unavailable',
    );
  }
  return { queued, skipped, min_interval_ms: REFRESH_MIN_INTERVAL_MS };
}
