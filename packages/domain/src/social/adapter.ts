export const SOCIAL_NETWORKS = [
  'facebook',
  'instagram',
  'linkedin',
  'tiktok',
  'x',
  'whatsapp',
  'youtube',
  'reddit',
] as const;
export type SocialNetworkCode = (typeof SOCIAL_NETWORKS)[number];

export function isSocialNetwork(v: unknown): v is SocialNetworkCode {
  return typeof v === 'string' && (SOCIAL_NETWORKS as readonly string[]).includes(v);
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type TokenSet = {
  accessToken: string;
  refreshToken?: string | null;
  /** Absolute expiry; null = long-lived / does not expire. */
  expiresAt?: Date | null;
  refreshExpiresAt?: Date | null;
  scopes?: string[];
};

/** One publishable destination returned after OAuth (a page, organization or profile). */
export type ConnectedAccount = {
  externalId: string;
  name: string;
  avatarUrl?: string | null;
  token: TokenSet;
  meta?: Record<string, unknown>;
};

export type PublishablePage = {
  externalId: string;
  name: string;
  accessToken: string;
  refreshToken?: string | null;
  meta: Record<string, unknown>;
};

export type PublishInput = {
  text: string;
  /** @deprecated Prefer mediaUrls; kept for adapter tests and legacy callers. */
  mediaUrl?: string | null;
  mediaUrls?: string[] | null;
  /** Optional media metadata required by providers that validate format and file size. */
  media?: Array<{
    url: string;
    mime: string;
    sizeBytes?: number;
    width?: number;
    height?: number;
    durationSec?: number;
  }>;
  /** Optional post title (YouTube video title when YOUTUBE_TITLE_SOURCE=title, else fallback). */
  title?: string | null;
  /** Content type so adapters can pick Story / Reels / Carousel endpoints. */
  contentType?: 'POST' | 'REEL' | 'CAROUSEL' | 'STATIC' | 'STORY' | 'VIDEO' | string | null;
  /** Per-target network options (e.g. Reddit subreddit / title / flair). */
  options?: Record<string, unknown> | null;
};
export type PublishResult = {
  externalId: string;
  url: string | null;
  pending?: boolean;
  /** Non-fatal provider notes (e.g. YouTube private lock, thumbnail rejected). */
  warnings?: string[];
};
export type PublishStatusResult =
  | { status: 'PENDING' }
  | {
      status: 'PUBLISHED';
      externalId?: string;
      url?: string | null;
      /** True when URL is the profile page, not a per-post permalink. */
      profileOnly?: boolean;
    }
  | { status: 'FAILED'; errorMessage: string; retryable: boolean; reauth?: boolean };

/** Provider post analytics after a successful live publish. Missing fields stay undefined. */
export type PostInsights = {
  impressions?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  views?: number;
  /** Saves / bookmarks (Instagram). Reported separately from shares. */
  saves?: number;
  /** Link / post clicks when the network reports them (LinkedIn). */
  clicks?: number;
  /** YouTube: favorites (deprecated by YouTube, usually 0). */
  favorites?: number;
  /** YouTube Analytics: estimated minutes watched. */
  watchTimeMinutes?: number;
  /** YouTube Analytics: average view duration in seconds. */
  avgViewDurationSec?: number;
  /** YouTube Analytics: average percentage of the video watched. */
  avgViewPercentage?: number;
  /** YouTube Analytics: subscribers gained from this video. */
  subscribersGained?: number;
  /** YouTube Analytics: thumbnail impressions click-through rate (percent). */
  impressionsCtr?: number;
  /** Reddit net score (upvotes − downvotes). */
  score?: number;
  /** Reddit upvote ratio (0–1). */
  upvoteRatio?: number;
  fetchedAt: string;
};

/**
 * Account-level daily insights (phase 1): followers, profile views and reach where the network
 * exposes them. Missing fields stay undefined.
 */
export type AccountInsights = {
  followers?: number;
  /** Profile / page views over the last day. */
  profileViews?: number;
  /** Unique accounts reached over the last day. */
  reach?: number;
  /** Impressions over the last day. */
  impressions?: number;
  /** Lifetime views of the account (YouTube channel). */
  totalViews?: number;
  /** Number of public videos (YouTube channel). */
  videoCount?: number;
  /** Reddit total karma. */
  karma?: number;
  fetchedAt: string;
};

/** Hints for picking the right metric set (e.g. Instagram Stories vs Reels). */
export type InsightsFetchOptions = { contentType?: string | null };

/**
 * Throw for errors that apply to the whole account (token invalid, rate limit, permission) so
 * the insights scheduler can flag the account or back off instead of silently retrying.
 */
export function throwIfAccountLevelInsightsHttpError(
  network: string,
  res: Response,
  body: Record<string, unknown>,
) {
  if (res.status === 401 || res.status === 403 || res.status === 429) {
    throw httpError(network, res, body);
  }
}

/** A post that already exists on the network (used to backfill optimal-time snapshots). */
export type RecentNetworkPost = {
  externalPostId: string;
  publishedAt: Date;
  url?: string | null;
  insights?: PostInsights | null;
};

/**
 * Errors from a network. `retryable` drives worker backoff; `reauth` means the token is no
 * longer valid and the page must be reconnected (status NEEDS_REAUTH + alert).
 */
export class SocialProviderError extends Error {
  constructor(
    message: string,
    public readonly opts: {
      retryable: boolean;
      reauth?: boolean;
      status?: number;
      providerCode?: string;
      providerMessage?: string;
      providerLogId?: string;
    } = {
      retryable: false,
    },
  ) {
    super(message);
    this.name = 'SocialProviderError';
  }
}

export interface SocialProviderAdapter {
  readonly network: SocialNetworkCode;
  /** Env var names this adapter needs; the network is only offered when all are set. */
  readonly requiredEnv: readonly string[];
  readonly usesPkce: boolean;
  isConfigured(): boolean;
  authorizeUrl(input: { state: string; redirectUri: string; codeChallenge?: string }): string;
  exchangeCode(input: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
  }): Promise<ConnectedAccount[]>;
  /** Returns a new token set, or null when the token is long-lived and needs no refresh. */
  refresh(page: PublishablePage): Promise<TokenSet | null>;
  publish(page: PublishablePage, post: PublishInput): Promise<PublishResult>;
  /** Optional reconciliation for providers whose publish endpoint returns an operation ID. */
  fetchPublishStatus?(page: PublishablePage, externalId: string): Promise<PublishStatusResult>;
  /** Optional live engagement for a published post id. Return null when the network has none. */
  fetchInsights?(
    page: PublishablePage,
    externalPostId: string,
    opts?: InsightsFetchOptions,
  ): Promise<PostInsights | null>;
  /**
   * Optional account-level snapshot (followers, profile views, reach). Return null when the
   * account type has no such API (e.g. LinkedIn member profiles). Throw account-level errors
   * (token, rate limit, permission) like fetchInsights.
   */
  fetchAccountInsights?(page: PublishablePage): Promise<AccountInsights | null>;
  /**
   * Optional listing of recent live posts (including those not published via OMA).
   * Used to backfill PostMetricSnapshot. Omit when the network has no list API
   * (WhatsApp). Return [] when the token cannot list posts.
   */
  listRecentPosts?(
    page: PublishablePage,
    opts?: { limit?: number; since?: Date },
  ): Promise<RecentNetworkPost[]>;
}

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

/** Map an HTTP failure to a SocialProviderError (401/403 → reauth, 429/5xx → retryable). */
export function httpError(network: string, res: Response, body: Record<string, unknown>) {
  const providerError =
    body.error && typeof body.error === 'object'
      ? (body.error as { code?: unknown; message?: unknown; log_id?: unknown })
      : undefined;
  const providerCode =
    typeof providerError?.code === 'string' || typeof providerError?.code === 'number'
      ? String(providerError.code)
      : undefined;
  const providerMessage =
    (typeof providerError?.message === 'string' && providerError.message) ||
    (body.error_description as string) ||
    (body.message as string) ||
    (body.detail as string) ||
    (typeof body.error === 'string' ? body.error : '') ||
    `HTTP ${res.status}`;
  const providerLogId =
    (typeof providerError?.log_id === 'string' && providerError.log_id) ||
    (typeof body.log_id === 'string' && body.log_id) ||
    undefined;
  const reauth =
    res.status === 401 || providerCode === '190' || providerCode === 'access_token_invalid';
  const retryable = res.status === 429 || res.status >= 500;
  const detail = [
    `${network}${providerCode ? ` [${providerCode}]` : ''}: ${providerMessage}`,
    providerLogId ? `log_id=${providerLogId}` : null,
    `http_status=${res.status}`,
  ]
    .filter(Boolean)
    .join(' | ');
  return new SocialProviderError(detail, {
    retryable,
    reauth,
    status: res.status,
    providerCode,
    providerMessage,
    providerLogId,
  });
}

export function expiresIn(seconds: unknown, now = Date.now()): Date | null {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 ? new Date(now + n * 1000) : null;
}
