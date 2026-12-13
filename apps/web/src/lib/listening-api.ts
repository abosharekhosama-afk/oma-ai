import { api } from './api';

export type ListeningRule = {
  id: string;
  name: string;
  kind?: 'BRAND' | 'COMPETITOR' | 'TOPIC';
  workspaceId: string;
  brandId: string | null;
  keywords: string[];
  hashtags: string[];
  platforms: string[];
  isLive: boolean;
  contextJson?: string | null;
  lastPollAt?: string | null;
  syncStatus?: string;
  lastSyncStartedAt?: string | null;
  lastSyncFinishedAt?: string | null;
  lastSyncIngested?: number;
  lastSyncError?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ListeningSource = {
  id: string;
  mode: string;
  readiness: 'configured' | 'not_configured' | 'needs_account' | 'public' | 'inbox_only';
  limitation: string;
};

export type ListeningSyncResult = {
  status: string;
  alreadyQueued?: boolean;
  error?: string;
};

export type ListeningHit = {
  id: string;
  ruleId: string | null;
  platform: string;
  externalPostId: string;
  authorName: string | null;
  authorHandle: string | null;
  authorAvatar: string | null;
  content: string;
  url: string | null;
  mediaUrls: string[];
  sentiment: string | null;
  isHighPriority: boolean;
  isHidden: boolean;
  isExcluded: boolean;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  sentimentLocked?: boolean;
  matchedKeywords: string[];
  capturedAt: string;
};

export type ListeningStats = {
  from: string;
  to: string;
  mentions: number;
  mentionsTrendPct: number | null;
  engagement: number;
  engagementTrendPct: number | null;
  sentiment: { positive: number; neutral: number; negative: number; total: number };
  volume: Array<{
    key: string;
    label: string;
    positive: number;
    neutral: number;
    negative: number;
    total: number;
  }>;
  lastPollAt: string | null;
  sync?: {
    ruleId: string;
    isLive: boolean;
    status: string;
    lastSyncStartedAt: string | null;
    lastSyncFinishedAt: string | null;
    lastSyncIngested: number;
    lastSyncError: string | null;
  } | null;
};

export function listListeningRules(brandId?: string | null) {
  const q = brandId ? `?brandId=${encodeURIComponent(brandId)}` : '';
  return api<{ items: ListeningRule[] }>(`/api/v1/listening/rules${q}`);
}

export function createListeningRule(body: {
  name: string;
  kind: 'BRAND' | 'COMPETITOR' | 'TOPIC';
  keywords?: string[];
  hashtags?: string[];
  platforms?: string[];
  isLive?: boolean;
  brandId?: string | null;
  contextJson?: string | null;
}) {
  return api<{ id: string; sync: ListeningSyncResult | null }>('/api/v1/listening/rules', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateListeningRule(
  id: string,
  body: Partial<{
    name: string;
    keywords: string[];
    hashtags: string[];
    platforms: string[];
    isLive: boolean;
    contextJson: string | null;
    kind: 'BRAND' | 'COMPETITOR' | 'TOPIC';
    brandId: string | null;
  }>,
) {
  return api<{ id: string; isLive: boolean; sync: ListeningSyncResult | null }>(
    `/api/v1/listening/rules/${id}`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function getListeningSources(brandId?: string | null) {
  const q = brandId ? `?brandId=${encodeURIComponent(brandId)}` : '';
  return api<{ sources: ListeningSource[]; channelsPath: string }>(`/api/v1/listening/sources${q}`);
}

export function getListeningStats(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v);
  }
  const q = qs.toString();
  return api<ListeningStats>(`/api/v1/listening/stats${q ? `?${q}` : ''}`);
}

export function syncListening(body: { ruleId?: string; brandId?: string | null } = {}) {
  return api<{
    queued: number;
    rules: number;
    status: string;
    items: Array<{ id: string } & ListeningSyncResult>;
  }>('/api/v1/listening/sync', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function listListeningHits(
  params: Record<string, string | number | boolean | undefined> = {},
) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '' || v === false) continue;
    qs.set(k, String(v));
  }
  const q = qs.toString();
  return api<{ page: number; limit: number; total: number; items: ListeningHit[] }>(
    `/api/v1/listening/hits${q ? `?${q}` : ''}`,
  );
}

export function patchListeningHit(
  id: string,
  body: {
    sentiment?: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
    isHidden?: boolean;
    isExcluded?: boolean;
  },
) {
  return api<ListeningHit>(`/api/v1/listening/hits/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export type ListeningCompetitorDashboard = {
  from: string;
  to: string;
  totals: { mentions: number; previousMentions?: number };
  entities: Array<{
    ruleId: string;
    name: string;
    kind: string;
    isYou: boolean;
    mentions: number;
    mentionsTrendPct: number | null;
    engagement: number;
    engagementTrendPct: number | null;
    sentiment: { positive: number; neutral: number; negative: number; balance: number };
    sharePct: number;
    shareChangePts: number;
    /** Share of all tracked engagement; null when the sources give no engagement numbers. */
    engagementSharePct?: number | null;
    sparkline: number[];
  }>;
  bySource: Array<{
    platform: string;
    label: string;
    mentions: number;
    splits: Array<{ ruleId: string; name: string; mentions: number; isYou: boolean }>;
    yourSharePct: number;
  }>;
  quadrant: Array<{
    ruleId: string;
    name: string;
    isYou: boolean;
    mentions: number;
    balance: number;
    bucket: 'leading' | 'under_fire' | 'quiet' | 'well_liked';
  }>;
};

export function getListeningCompetitors(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v);
  }
  const q = qs.toString();
  return api<ListeningCompetitorDashboard>(`/api/v1/listening/competitors${q ? `?${q}` : ''}`);
}

export type ListeningAlertRow = {
  id: string;
  name: string;
  brandId: string | null;
  triggerType: string;
  threshold: Record<string, number>;
  platforms: string[];
  platformsLabel: string;
  firesWhen: string;
  notifyInApp: boolean;
  notifyEmail: boolean;
  notifySlack: boolean;
  isActive: boolean;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export function listListeningAlerts(brandId?: string | null) {
  const q = brandId ? `?brandId=${encodeURIComponent(brandId)}` : '';
  return api<{ items: ListeningAlertRow[] }>(`/api/v1/listening/alerts${q}`);
}

export function createListeningAlert(body: {
  name: string;
  brandId?: string | null;
  triggerType: 'VOLUME_SPIKE' | 'SENTIMENT_POSITIVE' | 'SENTIMENT_NEGATIVE';
  threshold: Record<string, number>;
  platforms?: string[];
  notifyInApp?: boolean;
  notifyEmail?: boolean;
  notifySlack?: boolean;
  isActive?: boolean;
}) {
  return api<{ id: string }>('/api/v1/listening/alerts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateListeningAlert(
  id: string,
  body: Partial<{
    name: string;
    triggerType: string;
    threshold: Record<string, number>;
    platforms: string[];
    notifyInApp: boolean;
    notifyEmail: boolean;
    notifySlack: boolean;
    isActive: boolean;
  }>,
) {
  return api<{ id: string }>(`/api/v1/listening/alerts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteListeningAlert(id: string) {
  return api<{ ok: boolean }>(`/api/v1/listening/alerts/${id}`, { method: 'DELETE' });
}

/* ── Weekly topics, audience questions and complaints ── */

export type ListeningClusterKind = 'TOPIC' | 'QUESTION' | 'COMPLAINT';
export type ListeningClusterTrend = 'new' | 'up' | 'down' | 'flat';

export type ListeningCluster = {
  key: string;
  kind: ListeningClusterKind;
  label: string;
  label_source: 'RULE' | 'AI';
  terms: string[];
  mentions: number;
  prev_mentions: number;
  trend: ListeningClusterTrend;
  trend_pct: number | null;
  sentiment: { positive: number; neutral: number; negative: number };
  examples: Array<{ id: string; text: string; sentiment: string | null; platform: string | null }>;
};

export type ListeningTopics = {
  week_start: string;
  /** False when this is the last full week (the current one has too little data yet). */
  current_week: boolean;
  mentions: number;
  prev_mentions: number;
  computed_at: string;
  clusters: ListeningCluster[];
};

export async function getListeningTopics(brandId: string): Promise<ListeningTopics | null> {
  try {
    const res = await api<{ data?: ListeningTopics | null }>(
      '/api/v1/listening/topics?brandId=' + encodeURIComponent(brandId),
    );
    return res.data ?? null;
  } catch {
    return null;
  }
}

const TREND_ARROW: Record<ListeningClusterTrend, string> = {
  new: '★',
  up: '↑',
  down: '↓',
  flat: '→',
};

/** Arrow (+ percent when known) shown next to a cluster, e.g. "↑ 40%", "★", "→". */
export function clusterTrendText(c: Pick<ListeningCluster, 'trend' | 'trend_pct'>): string {
  const arrow = TREND_ARROW[c.trend];
  if (c.trend === 'new' || c.trend_pct == null) return arrow;
  return arrow + ' ' + Math.abs(c.trend_pct) + '%';
}

/** Content composer link prefilled with an audience question ("اصنع محتوى يجاوب"). */
export function answerContentHref(brandId: string | null | undefined, question: string): string {
  const qs = new URLSearchParams({
    create: '1',
    answer: question.replace(/\s+/g, ' ').trim().slice(0, 200),
  });
  if (brandId) qs.set('brand', brandId);
  return '/app/content?' + qs.toString();
}

/* ── Competitor content (their own posts), source health, Google Trends ── */

export type PostFormat = 'IMAGE' | 'VIDEO' | 'REEL' | 'CAROUSEL' | 'TEXT';

export type CompetitorTopPost = {
  text: string | null;
  format: PostFormat | null;
  platform: string;
  postedAt: string | null;
  engagement: number | null;
  views: number | null;
  url: string | null;
};

export type CompetitorContentRow = {
  competitorId: string;
  name: string;
  accounts: Array<{
    id: string;
    platform: string;
    handle: string | null;
    syncStatus: string;
    lastSyncAt: string | null;
    lastSyncError: string | null;
    supported: boolean;
  }>;
  availability: {
    available: boolean;
    reason: 'no_accounts' | 'platform_unsupported' | 'no_posts' | null;
  };
  summary: {
    posts: number;
    postsWithText: number;
    platforms: string[];
    postsPerWeek: number | null;
    activeDays: number;
    byWeekday: number[];
    peakWeekday: number | null;
    avgGapHours: number | null;
    lastPostAt: string | null;
    formats: Array<{
      format: PostFormat | 'UNKNOWN';
      posts: number;
      sharePct: number;
      avgEngagement: number | null;
    }>;
    formatAvailable: boolean;
    topFormat: PostFormat | null;
    engagementAvailable: boolean;
    topPosts: CompetitorTopPost[];
  };
};

export type ListeningCompetitorContent = {
  windowDays: number;
  sov: {
    totalMentions: number;
    totalEngagement: number;
    engagementAvailable: boolean;
    rows: Array<{
      id: string;
      name: string;
      isYou: boolean;
      mentions: number;
      mentionsSharePct: number;
      engagement: number;
      engagementSharePct: number | null;
    }>;
  } | null;
  competitors: CompetitorContentRow[];
};

export async function getListeningCompetitorContent(
  brandId: string,
  days = 30,
): Promise<ListeningCompetitorContent | null> {
  try {
    const res = await api<{ data?: ListeningCompetitorContent | null }>(
      '/api/v1/listening/competitor-content?brandId=' +
        encodeURIComponent(brandId) +
        '&days=' +
        days,
    );
    return res.data ?? null;
  } catch {
    return null;
  }
}

export type ListeningSourceHealthItem = {
  id: string;
  kind: 'RULE' | 'COMPETITOR_ACCOUNT' | string;
  source: string;
  sourceLabel: { en: string; ar: string };
  label: string;
  status: 'OK' | 'NO_RESULTS' | 'ERRORING' | 'NOT_CONFIGURED';
  statusSince: string | null;
  results7d: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  lastNotifiedAt: string | null;
};

export async function getListeningSourceHealth(
  brandId?: string | null,
): Promise<{ items: ListeningSourceHealthItem[]; flagged: number }> {
  try {
    const q = brandId ? '?brandId=' + encodeURIComponent(brandId) : '';
    return await api<{ items: ListeningSourceHealthItem[]; flagged: number }>(
      '/api/v1/listening/source-health' + q,
    );
  } catch {
    return { items: [], flagged: 0 };
  }
}

export type ListeningTrendItem = {
  term: string;
  kind: 'CATEGORY' | 'KEYWORD';
  recent: number;
  avg: number | null;
  changePct: number | null;
  rising: boolean;
  risingQueries: Array<{ query: string; value: number | null; breakout: boolean }>;
  points: Array<[number, number]>;
};

export type ListeningTrends = {
  geo: string;
  provider: string | null;
  fetchedAt: string;
  items: ListeningTrendItem[];
};

export async function getListeningTrends(brandId: string): Promise<ListeningTrends | null> {
  try {
    const res = await api<{ data?: ListeningTrends | null }>(
      '/api/v1/listening/trends?brandId=' + encodeURIComponent(brandId),
    );
    return res.data ?? null;
  } catch {
    return null;
  }
}

/** Sources worth showing to the user: no results for 7 days, or failing repeatedly. */
export function flaggedSources(items: readonly ListeningSourceHealthItem[]) {
  return items.filter((i) => i.status === 'NO_RESULTS' || i.status === 'ERRORING');
}
