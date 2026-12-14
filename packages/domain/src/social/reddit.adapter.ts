import {
  expiresIn,
  readJson,
  SocialProviderError,
  type AccountInsights,
  type FetchLike,
  type PostInsights,
  type PublishablePage,
  type PublishInput,
  type PublishResult,
  type PublishStatusResult,
  type RecentNetworkPost,
  type SocialProviderAdapter,
  type TokenSet,
} from './adapter';

type Env = {
  REDDIT_CLIENT_ID?: string;
  REDDIT_CLIENT_SECRET?: string;
  REDDIT_USER_AGENT?: string;
};

export const REDDIT_SCOPES = [
  'identity',
  'submit',
  'read',
  'history',
  'mysubreddits',
  'flair',
] as const;

const AUTH_BASE = 'https://www.reddit.com';
const API_BASE = 'https://oauth.reddit.com';
const DEFAULT_UA = 'web:oma-ai:v1.0 (by /u/oma_ai_app)';
export const REDDIT_TITLE_MAX = 300;

/** Per-target publish options stored on ContentPublishTarget.optionsJson. */
export type RedditPublishOptions = {
  /** Subreddit name without the r/ prefix, or "u_<username>" / "u/<username>" for the profile. */
  subreddit?: string | null;
  title?: string | null;
  kind?: 'self' | 'link' | 'image' | null;
  /** Link post URL (kind=link). */
  url?: string | null;
  flairId?: string | null;
  flairText?: string | null;
  nsfw?: boolean | null;
  spoiler?: boolean | null;
};

export type RedditSubreddit = {
  name: string;
  title: string;
  subscribers: number | null;
  over18: boolean;
  iconUrl: string | null;
  /** any | self | link (what the sub allows). */
  submissionType: string;
  moderator: boolean;
  profile: boolean;
};

export type RedditFlair = { id: string; text: string; textEditable: boolean };

export type RedditPostRequirements = {
  flairRequired: boolean;
  titleMinLength: number | null;
  titleMaxLength: number | null;
  bodyRestriction: string | null;
};

/** Normalise a user-typed subreddit (r/foo, /r/foo/, https://reddit.com/r/foo, u/me → u_me). */
export function normalizeSubreddit(raw: string | null | undefined): string | null {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  s = s.replace(/^https?:\/\/(www\.|old\.|new\.)?reddit\.com/i, '');
  s = s.replace(/^\/+/, '').replace(/\/+$/, '');
  const user = /^(?:u|user)\/([A-Za-z0-9_-]{3,20})/i.exec(s);
  if (user) return 'u_' + user[1];
  s = s.replace(/^r\//i, '').split('/')[0] ?? '';
  return /^[A-Za-z0-9_]{2,21}$/.test(s) ? s : null;
}

/** Title from options or the caption's first line (Reddit requires 1–300 chars). */
export function redditTitleAndBody(
  text: string,
  options?: RedditPublishOptions | null,
): { title: string; body: string } {
  const clean = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
  const explicit = String(options?.title ?? '').trim();
  if (explicit) return { title: explicit.slice(0, REDDIT_TITLE_MAX), body: clean };
  const lines = clean.split('\n');
  const first = (lines.find((l) => l.trim()) ?? '').trim();
  const rest = clean.slice(clean.indexOf(first) + first.length).trim();
  if (first.length <= REDDIT_TITLE_MAX) return { title: first, body: rest };
  const cut = first.slice(0, REDDIT_TITLE_MAX - 1);
  const atSpace = cut.lastIndexOf(' ');
  const title = (atSpace > 120 ? cut.slice(0, atSpace) : cut).trim() + '…';
  return { title, body: clean };
}

function bool(v: unknown) {
  return v === true || v === 'true' || v === 1;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function cleanUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  return v.split('?')[0]!.replace(/&amp;/g, '&') || null;
}

/** Reddit thing ids: accept "t3_abc", "abc" or a permalink. */
export function redditFullname(externalId: string): string | null {
  const s = externalId.trim();
  if (!s) return null;
  if (/^t3_[a-z0-9]+$/i.test(s)) return s.toLowerCase();
  const fromUrl = /\/comments\/([a-z0-9]+)/i.exec(s)?.[1];
  if (fromUrl) return 't3_' + fromUrl.toLowerCase();
  return /^[a-z0-9]+$/i.test(s) ? 't3_' + s.toLowerCase() : null;
}

export function redditPostInsights(d: Record<string, unknown>): PostInsights {
  const ups = num(d.ups);
  const score = num(d.score);
  const views = num(d.view_count);
  return {
    likes: ups ?? score,
    comments: num(d.num_comments),
    shares: num(d.num_crossposts),
    ...(views != null ? { views } : {}),
    score,
    upvoteRatio: num(d.upvote_ratio),
    fetchedAt: new Date().toISOString(),
  };
}

type RedditApiErrorTuple = [string, string, string?];

/** Reddit submit errors are returned as 200 + json.errors. Map to SocialProviderError. */
export function redditSubmitError(errors: RedditApiErrorTuple[]): SocialProviderError {
  const [code, message, field] = errors[0] ?? ['UNKNOWN', 'Reddit rejected the post'];
  const upper = String(code || 'UNKNOWN').toUpperCase();
  const retryable = upper === 'RATELIMIT';
  return new SocialProviderError(
    'reddit [' + upper + ']: ' + String(message || upper) + (field ? ' (field=' + field + ')' : ''),
    {
      retryable,
      providerCode: upper,
      providerMessage: String(message || ''),
    },
  );
}

/** Map Reddit HTTP errors; Reddit sends {message, error} objects or plain strings. */
function redditHttpError(res: Response, body: Record<string, unknown>) {
  const message =
    (typeof body.message === 'string' && body.message) ||
    (typeof body.error_description === 'string' && body.error_description) ||
    (typeof body.error === 'string' && body.error) ||
    (typeof body.reason === 'string' && body.reason) ||
    'HTTP ' + res.status;
  const code =
    typeof body.reason === 'string'
      ? body.reason.toUpperCase()
      : typeof body.error === 'string'
        ? body.error.toUpperCase()
        : res.status === 429
          ? 'RATELIMIT'
          : String(res.status);
  const reauth = res.status === 401 || code === 'INVALID_GRANT';
  return new SocialProviderError(
    'reddit [' + code + ']: ' + message + ' | http_status=' + res.status,
    {
      retryable: res.status === 429 || res.status >= 500,
      reauth,
      status: res.status,
      providerCode: code,
      providerMessage: message,
    },
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Reddit OAuth2 (web app, duration=permanent) + submit / info / me APIs.
 * Docs: https://github.com/reddit-archive/reddit/wiki/OAuth2 , https://www.reddit.com/dev/api
 * Every request carries a descriptive User-Agent (Reddit API rules) — REDDIT_USER_AGENT.
 */
export class RedditAdapter implements SocialProviderAdapter {
  readonly network = 'reddit' as const;
  readonly requiredEnv = ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'] as const;
  readonly usesPkce = false;
  /** Wait between image-post lookups (tests set 0). */
  pendingLookupDelayMs = 2500;

  constructor(
    private readonly env: Env = process.env,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  get userAgent() {
    return this.env.REDDIT_USER_AGENT?.trim() || DEFAULT_UA;
  }

  isConfigured() {
    return Boolean(this.env.REDDIT_CLIENT_ID?.trim() && this.env.REDDIT_CLIENT_SECRET?.trim());
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      client_id: this.env.REDDIT_CLIENT_ID!.trim(),
      response_type: 'code',
      state,
      redirect_uri: redirectUri,
      duration: 'permanent',
      scope: REDDIT_SCOPES.join(' '),
    });
    return AUTH_BASE + '/api/v1/authorize?' + q.toString();
  }

  private async token(params: Record<string, string>, previousRefresh?: string | null) {
    const basic = Buffer.from(
      this.env.REDDIT_CLIENT_ID!.trim() + ':' + this.env.REDDIT_CLIENT_SECRET!.trim(),
    ).toString('base64');
    const res = await this.fetchFn(AUTH_BASE + '/api/v1/access_token', {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + basic,
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': this.userAgent,
      },
      body: new URLSearchParams(params).toString(),
    });
    const b = await readJson(res);
    if (!res.ok || typeof b.error === 'string' || !b.access_token) {
      const err = redditHttpError(res.ok ? ({ status: 400 } as Response) : res, b);
      // invalid_grant on refresh = user revoked access → reconnect.
      if (String(b.error ?? '').toLowerCase() === 'invalid_grant') {
        throw new SocialProviderError(err.message, { ...err.opts, reauth: true, retryable: false });
      }
      throw err;
    }
    const token: TokenSet = {
      accessToken: String(b.access_token),
      // Reddit does not rotate refresh tokens on refresh: keep the previous one.
      refreshToken: (b.refresh_token as string) || previousRefresh || null,
      expiresAt: expiresIn(b.expires_in),
      scopes:
        typeof b.scope === 'string' ? b.scope.split(/[\s,]+/).filter(Boolean) : [...REDDIT_SCOPES],
    };
    return token;
  }

  /**
   * Authenticated call. Reddit access tokens are short-lived (1–24h); on a 401 with a refresh
   * token we refresh once, swap the token on the page object (so later calls in the same job
   * reuse it) and retry. The worker refresh tick persists a fresh token separately.
   */
  private async api(
    page: { accessToken: string; refreshToken?: string | null },
    path: string,
    init: { method?: string; form?: Record<string, string> } = {},
    retried = false,
  ): Promise<{ res: Response; body: Record<string, unknown> }> {
    const url = path.startsWith('http') ? path : API_BASE + path;
    const res = await this.fetchFn(url, {
      method: init.method ?? (init.form ? 'POST' : 'GET'),
      headers: {
        authorization: 'Bearer ' + page.accessToken,
        'user-agent': this.userAgent,
        ...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      const parsed = text ? (JSON.parse(text) as unknown) : {};
      body = Array.isArray(parsed)
        ? { _list: parsed }
        : ((parsed ?? {}) as Record<string, unknown>);
    } catch {
      body = { raw: text.slice(0, 300) };
    }
    if (res.status === 401 && !retried && page.refreshToken) {
      const next = await this.token(
        { grant_type: 'refresh_token', refresh_token: page.refreshToken },
        page.refreshToken,
      );
      page.accessToken = next.accessToken;
      return this.api(page, path, init, true);
    }
    return { res, body };
  }

  async me(page: { accessToken: string; refreshToken?: string | null }) {
    const { res, body } = await this.api(page, '/api/v1/me?raw_json=1');
    if (!res.ok) throw redditHttpError(res, body);
    return body;
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const token = await this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const u = await this.me(token);
    const sub = (u.subreddit ?? {}) as Record<string, unknown>;
    const username = String(u.name ?? '');
    return [
      {
        externalId: String(u.id ?? username),
        name: 'u/' + username,
        avatarUrl: cleanUrl(u.icon_img) ?? cleanUrl(sub.icon_img),
        token,
        meta: {
          username,
          total_karma: num(u.total_karma) ?? null,
          link_karma: num(u.link_karma) ?? null,
          comment_karma: num(u.comment_karma) ?? null,
          profile_subreddit:
            typeof sub.display_name === 'string' ? sub.display_name : 'u_' + username,
          profile_subscribers: num(sub.subscribers) ?? null,
          over_18: bool(u.over_18),
        },
      },
    ];
  }

  async refresh(page: PublishablePage): Promise<TokenSet | null> {
    if (!page.refreshToken) return null;
    return this.token(
      { grant_type: 'refresh_token', refresh_token: page.refreshToken },
      page.refreshToken,
    );
  }

  private username(page: PublishablePage) {
    const u = page.meta.username;
    return typeof u === 'string' && u ? u : page.name.replace(/^u\//, '');
  }

  /** Upload one image to Reddit's media store; returns the hosted URL and asset id. */
  private async uploadImage(
    page: PublishablePage,
    media: { url: string; mime?: string },
  ): Promise<{ url: string; assetId: string }> {
    const src = await this.fetchFn(media.url);
    if (!src.ok) {
      throw new SocialProviderError('reddit [media_missing]: could not download the post image', {
        retryable: src.status >= 500,
      });
    }
    const mime =
      (media.mime && media.mime !== 'application/octet-stream' ? media.mime : null) ||
      src.headers.get('content-type')?.split(';')[0] ||
      'image/jpeg';
    if (!/^image\/(jpeg|png|gif|webp)$/i.test(mime)) {
      throw new SocialProviderError(
        'reddit [media_type]: Reddit image posts accept JPEG, PNG, GIF or WebP',
        {
          retryable: false,
        },
      );
    }
    const ext = mime.split('/')[1]!.replace('jpeg', 'jpg');
    const bytes = await src.arrayBuffer();
    const lease = await this.api(page, '/api/media/asset.json', {
      form: { filepath: 'oma-upload.' + ext, mimetype: mime },
    });
    if (!lease.res.ok) throw redditHttpError(lease.res, lease.body);
    const args = (lease.body.args ?? {}) as {
      action?: string;
      fields?: Array<{ name: string; value: string }>;
    };
    const asset = (lease.body.asset ?? {}) as { asset_id?: string };
    if (!args.action || !args.fields || !asset.asset_id) {
      throw new SocialProviderError('reddit [media_upload]: Reddit returned no upload lease', {
        retryable: true,
      });
    }
    const action = args.action.startsWith('//') ? 'https:' + args.action : args.action;
    const form = new FormData();
    for (const f of args.fields) form.append(f.name, f.value);
    form.append('file', new Blob([bytes], { type: mime }), 'oma-upload.' + ext);
    const up = await this.fetchFn(action, { method: 'POST', body: form });
    if (!up.ok) {
      throw new SocialProviderError(
        'reddit [media_upload]: image upload failed | http_status=' + up.status,
        {
          retryable: up.status >= 500,
        },
      );
    }
    const key = args.fields.find((f) => f.name === 'key')?.value ?? '';
    return { url: action.replace(/\/+$/, '') + '/' + key, assetId: asset.asset_id };
  }

  async publish(page: PublishablePage, post: PublishInput): Promise<PublishResult> {
    const options = (post.options ?? {}) as RedditPublishOptions;
    const username = this.username(page);
    const sr = normalizeSubreddit(options.subreddit) ?? 'u_' + username;
    const { title, body } = redditTitleAndBody(post.text, options);
    if (!title) {
      throw new SocialProviderError('reddit [NO_TITLE]: a post title is required', {
        retryable: false,
      });
    }
    const media = post.media?.length
      ? post.media
      : (post.mediaUrls ?? (post.mediaUrl ? [post.mediaUrl] : [])).map((url) => ({
          url,
          mime: '',
        }));
    const image = media.find(
      (m) => !m.mime || m.mime.startsWith('image/') || m.mime === 'application/octet-stream',
    );
    const hasVideo = media.some((m) => m.mime?.startsWith('video/'));
    const linkUrl = String(options.url ?? '').trim();
    const kind: 'self' | 'link' | 'image' =
      options.kind === 'link' || (!options.kind && linkUrl)
        ? 'link'
        : options.kind === 'self'
          ? 'self'
          : image
            ? 'image'
            : 'self';
    if (hasVideo && kind === 'image' && !image) {
      throw new SocialProviderError(
        'reddit [video_unsupported]: video posts are not supported yet; publish an image, link or text post',
        { retryable: false },
      );
    }
    const form: Record<string, string> = {
      api_type: 'json',
      sr,
      title,
      kind,
      resubmit: 'true',
      sendreplies: 'true',
      raw_json: '1',
    };
    if (options.nsfw) form.nsfw = 'true';
    if (options.spoiler) form.spoiler = 'true';
    if (options.flairId) form.flair_id = String(options.flairId);
    if (options.flairText) form.flair_text = String(options.flairText).slice(0, 64);
    let assetId: string | null = null;
    if (kind === 'self') {
      form.text = body;
    } else if (kind === 'link') {
      if (!/^https?:\/\//i.test(linkUrl)) {
        throw new SocialProviderError('reddit [BAD_URL]: link posts need a valid http(s) URL', {
          retryable: false,
        });
      }
      form.url = linkUrl;
    } else {
      const uploaded = await this.uploadImage(page, image!);
      form.url = uploaded.url;
      assetId = uploaded.assetId;
      // Image posts have no body; Reddit ignores text for kind=image.
    }
    const submittedAt = Math.floor(Date.now() / 1000);
    const { res, body: b } = await this.api(page, '/api/submit', { form });
    if (!res.ok) throw redditHttpError(res, b);
    const json = (b.json ?? {}) as {
      errors?: RedditApiErrorTuple[];
      data?: Record<string, unknown>;
    };
    if (json.errors?.length) throw redditSubmitError(json.errors);
    const data = json.data ?? {};
    const name = typeof data.name === 'string' ? data.name : null;
    const url = typeof data.url === 'string' ? data.url : null;
    if (name) return { externalId: name, url };
    if (kind === 'image') {
      // Image submits are async (websocket); find the new post in the user's submissions.
      const marker = redditPendingId({ submittedAt, assetId, title, sr });
      for (let i = 0; i < 2; i++) {
        if (this.pendingLookupDelayMs) await sleep(this.pendingLookupDelayMs);
        const found = await this.fetchPublishStatus(page, marker);
        if (found.status === 'PUBLISHED' && found.externalId) {
          return { externalId: found.externalId, url: found.url ?? null };
        }
      }
      return { externalId: marker, url: null, pending: true };
    }
    throw new SocialProviderError('reddit: submit returned no post id', { retryable: false });
  }

  /** Resolve a pending image post (marker from redditPendingId) to its t3_ id. */
  async fetchPublishStatus(
    page: PublishablePage,
    externalId: string,
  ): Promise<PublishStatusResult> {
    const pending = parseRedditPendingId(externalId);
    if (!pending) {
      const fullname = redditFullname(externalId);
      return fullname ? { status: 'PUBLISHED', externalId: fullname } : { status: 'PENDING' };
    }
    const username = this.username(page);
    const { res, body } = await this.api(
      page,
      '/user/' + encodeURIComponent(username) + '/submitted?limit=10&sort=new&raw_json=1',
    );
    if (!res.ok) {
      if (res.status === 401) throw redditHttpError(res, body);
      return { status: 'PENDING' };
    }
    const children = (
      (body.data as { children?: Array<{ data?: Record<string, unknown> }> })?.children ?? []
    ).map((c) => c.data ?? {});
    const hit = children.find((d) => {
      const created = num(d.created_utc) ?? 0;
      if (created + 5 < pending.submittedAt) return false;
      const urlHit = pending.assetId && String(d.url ?? '').includes(pending.assetId);
      const titleHit = String(d.title ?? '') === pending.title;
      const srHit = String(d.subreddit ?? '').toLowerCase() === pending.sr.toLowerCase();
      return urlHit || (titleHit && srHit);
    });
    if (!hit || typeof hit.name !== 'string') return { status: 'PENDING' };
    return {
      status: 'PUBLISHED',
      externalId: hit.name,
      url: typeof hit.permalink === 'string' ? 'https://www.reddit.com' + hit.permalink : null,
    };
  }

  async fetchInsights(page: PublishablePage, externalPostId: string): Promise<PostInsights | null> {
    const fullname = redditFullname(externalPostId);
    if (!fullname) return null;
    const { res, body } = await this.api(page, '/api/info?id=' + fullname + '&raw_json=1');
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        throw redditHttpError(res, body);
      }
      return null;
    }
    const d = (body.data as { children?: Array<{ data?: Record<string, unknown> }> })?.children?.[0]
      ?.data;
    if (!d) return null;
    return redditPostInsights(d);
  }

  /** Daily account snapshot: profile followers (subscribers) + karma. */
  async fetchAccountInsights(page: PublishablePage): Promise<AccountInsights | null> {
    const u = await this.me(page);
    const sub = (u.subreddit ?? {}) as Record<string, unknown>;
    return {
      followers: num(sub.subscribers),
      karma: num(u.total_karma) ?? (num(u.link_karma) ?? 0) + (num(u.comment_karma) ?? 0),
      fetchedAt: new Date().toISOString(),
    };
  }

  async listRecentPosts(
    page: PublishablePage,
    opts?: { limit?: number; since?: Date },
  ): Promise<RecentNetworkPost[]> {
    const username = this.username(page);
    if (!username) return [];
    const limit = Math.min(100, Math.max(5, opts?.limit ?? 25));
    const { res, body } = await this.api(
      page,
      '/user/' +
        encodeURIComponent(username) +
        '/submitted?limit=' +
        limit +
        '&sort=new&raw_json=1',
    );
    if (!res.ok) return [];
    const children =
      (body.data as { children?: Array<{ data?: Record<string, unknown> }> })?.children ?? [];
    const out: RecentNetworkPost[] = [];
    for (const c of children) {
      const d = c.data ?? {};
      const name = typeof d.name === 'string' ? d.name : '';
      const created = num(d.created_utc);
      if (!name || !created) continue;
      const publishedAt = new Date(created * 1000);
      if (opts?.since && publishedAt < opts.since) continue;
      out.push({
        externalPostId: name,
        publishedAt,
        url: typeof d.permalink === 'string' ? 'https://www.reddit.com' + d.permalink : null,
        insights: redditPostInsights(d),
      });
    }
    return out;
  }

  /** Subscribed + moderated subreddits for the composer picker (profile first). */
  async listSubreddits(page: PublishablePage): Promise<RedditSubreddit[]> {
    const username = this.username(page);
    const out = new Map<string, RedditSubreddit>();
    out.set('u_' + username.toLowerCase(), {
      name: 'u_' + username,
      title: 'u/' + username,
      subscribers: num(page.meta.profile_subscribers) ?? null,
      over18: false,
      iconUrl: null,
      submissionType: 'any',
      moderator: true,
      profile: true,
    });
    for (const where of ['moderator', 'subscriber'] as const) {
      const { res, body } = await this.api(
        page,
        '/subreddits/mine/' + where + '?limit=100&raw_json=1',
      );
      if (!res.ok) {
        if (res.status === 401) throw redditHttpError(res, body);
        continue;
      }
      const children =
        (body.data as { children?: Array<{ data?: Record<string, unknown> }> })?.children ?? [];
      for (const c of children) {
        const d = c.data ?? {};
        const name = String(d.display_name ?? '');
        if (!name || out.has(name.toLowerCase())) continue;
        out.set(name.toLowerCase(), {
          name,
          title: String(d.title ?? d.display_name_prefixed ?? name),
          subscribers: num(d.subscribers) ?? null,
          over18: bool(d.over18),
          iconUrl: cleanUrl(d.community_icon) ?? cleanUrl(d.icon_img),
          submissionType: String(d.submission_type ?? 'any'),
          moderator: where === 'moderator' || bool(d.user_is_moderator),
          profile: String(d.subreddit_type ?? '') === 'user',
        });
      }
    }
    return [...out.values()];
  }

  /** Link flairs for a subreddit ([] when the sub has none or hides them). */
  async listFlairs(page: PublishablePage, subreddit: string): Promise<RedditFlair[]> {
    const sr = normalizeSubreddit(subreddit);
    if (!sr || sr.startsWith('u_')) return [];
    const { res, body } = await this.api(page, '/r/' + sr + '/api/link_flair_v2?raw_json=1');
    if (!res.ok) {
      if (res.status === 401) throw redditHttpError(res, body);
      return [];
    }
    const list = (body._list as Array<Record<string, unknown>> | undefined) ?? [];
    return list
      .map((f) => ({
        id: String(f.id ?? ''),
        text: String(f.text ?? ''),
        textEditable: bool(f.text_editable),
      }))
      .filter((f) => f.id);
  }

  /** Subreddit post requirements (flair required, title length). */
  async postRequirements(
    page: PublishablePage,
    subreddit: string,
  ): Promise<RedditPostRequirements | null> {
    const sr = normalizeSubreddit(subreddit);
    if (!sr || sr.startsWith('u_')) return null;
    const { res, body } = await this.api(page, '/api/v1/' + sr + '/post_requirements?raw_json=1');
    if (!res.ok) {
      if (res.status === 401) throw redditHttpError(res, body);
      return null;
    }
    return {
      flairRequired: bool(body.is_flair_required),
      titleMinLength: num(body.title_text_min_length) ?? null,
      titleMaxLength: num(body.title_text_max_length) ?? null,
      bodyRestriction:
        typeof body.body_restriction_policy === 'string' ? body.body_restriction_policy : null,
    };
  }

  /** Top-level comments on a post (for engagement / inbox). */
  async listComments(
    page: PublishablePage,
    externalPostId: string,
    limit = 50,
  ): Promise<
    Array<{
      id: string;
      author: string;
      body: string;
      createdAt: Date;
      score: number | null;
      permalink: string | null;
    }>
  > {
    const fullname = redditFullname(externalPostId);
    if (!fullname) return [];
    const { res, body } = await this.api(
      page,
      '/comments/' + fullname.slice(3) + '?limit=' + limit + '&depth=1&sort=new&raw_json=1',
    );
    if (!res.ok) {
      if (res.status === 401 || res.status === 429) throw redditHttpError(res, body);
      return [];
    }
    const listing = (
      body._list as Array<{
        data?: { children?: Array<{ kind?: string; data?: Record<string, unknown> }> };
      }>
    )?.[1];
    return (listing?.data?.children ?? [])
      .filter((c) => c.kind === 't1' && c.data)
      .map((c) => {
        const d = c.data!;
        return {
          id: String(d.name ?? d.id ?? ''),
          author: String(d.author ?? '[deleted]'),
          body: String(d.body ?? ''),
          createdAt: new Date((num(d.created_utc) ?? 0) * 1000),
          score: num(d.score) ?? null,
          permalink:
            typeof d.permalink === 'string' ? 'https://www.reddit.com' + d.permalink : null,
        };
      })
      .filter((c) => c.id && c.body);
  }
}

/** Validate / normalise options coming from the composer. Throws a message for bad input. */
export function sanitizeRedditOptions(raw: unknown): RedditPublishOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: RedditPublishOptions = {};
  const sub = o.subreddit ?? o.sr;
  if (sub != null && String(sub).trim()) {
    const sr = normalizeSubreddit(String(sub));
    if (!sr) throw new Error('invalid_subreddit');
    out.subreddit = sr;
  }
  const title = String(o.title ?? '').trim();
  if (title) {
    if (title.length > REDDIT_TITLE_MAX) throw new Error('title_too_long');
    out.title = title;
  }
  const kind = String(o.kind ?? '')
    .trim()
    .toLowerCase();
  if (kind) {
    if (kind !== 'self' && kind !== 'link' && kind !== 'image') throw new Error('invalid_kind');
    out.kind = kind;
  }
  const url = String(o.url ?? '').trim();
  if (url) {
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > 2000) throw new Error('invalid_url');
    out.url = url;
  }
  if (out.kind === 'link' && !out.url) throw new Error('link_requires_url');
  const flairId = String(o.flairId ?? o.flair_id ?? '').trim();
  if (flairId) out.flairId = flairId.slice(0, 64);
  const flairText = String(o.flairText ?? o.flair_text ?? '').trim();
  if (flairText) out.flairText = flairText.slice(0, 64);
  if (bool(o.nsfw)) out.nsfw = true;
  if (bool(o.spoiler)) out.spoiler = true;
  return out;
}

const PENDING_PREFIX = 'reddit_pending:';

export function redditPendingId(input: {
  submittedAt: number;
  assetId: string | null;
  title: string;
  sr: string;
}): string {
  const payload = JSON.stringify({
    t: input.submittedAt,
    a: input.assetId,
    n: input.title,
    s: input.sr,
  });
  return PENDING_PREFIX + Buffer.from(payload, 'utf8').toString('base64url');
}

export function parseRedditPendingId(
  id: string,
): { submittedAt: number; assetId: string | null; title: string; sr: string } | null {
  if (!id.startsWith(PENDING_PREFIX)) return null;
  try {
    const p = JSON.parse(
      Buffer.from(id.slice(PENDING_PREFIX.length), 'base64url').toString('utf8'),
    ) as {
      t?: number;
      a?: string | null;
      n?: string;
      s?: string;
    };
    return {
      submittedAt: Number(p.t ?? 0),
      assetId: p.a ?? null,
      title: String(p.n ?? ''),
      sr: String(p.s ?? ''),
    };
  } catch {
    return null;
  }
}
