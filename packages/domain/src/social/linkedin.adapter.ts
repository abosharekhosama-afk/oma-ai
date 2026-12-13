import {
  type AccountInsights,
  expiresIn,
  httpError,
  throwIfAccountLevelInsightsHttpError,
  readJson,
  type ConnectedAccount,
  type FetchLike,
  type PostInsights,
  type RecentNetworkPost,
  type PublishablePage,
  type PublishInput,
  type PublishResult,
  type SocialProviderAdapter,
  type TokenSet,
} from './adapter';

type Env = {
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  LINKEDIN_API_VERSION?: string;
  LINKEDIN_ORGANIZATIONS?: string;
};

/**
 * LinkedIn: Sign In with LinkedIn (OpenID) + Share on LinkedIn (w_member_social) via the
 * Posts API. Organization pages need the Community Management API product
 * (w_organization_social, r_organization_admin); enabled with LINKEDIN_ORGANIZATIONS=1.
 * Docs: https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api
 */
export class LinkedInAdapter implements SocialProviderAdapter {
  readonly network = 'linkedin' as const;
  readonly requiredEnv = ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'] as const;
  readonly usesPkce = false;
  constructor(
    private readonly env: Env = process.env,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  isConfigured() {
    return Boolean(this.env.LINKEDIN_CLIENT_ID && this.env.LINKEDIN_CLIENT_SECRET);
  }

  private orgs() {
    return this.env.LINKEDIN_ORGANIZATIONS === '1';
  }

  private scopes() {
    return [
      'openid',
      'profile',
      'w_member_social',
      ...(this.orgs() ? ['w_organization_social', 'r_organization_admin'] : []),
    ];
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: this.env.LINKEDIN_CLIENT_ID!,
      redirect_uri: redirectUri,
      state,
      scope: this.scopes().join(' '),
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${q}`;
  }

  private async token(params: Record<string, string>): Promise<TokenSet> {
    const res = await this.fetchFn('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: this.env.LINKEDIN_CLIENT_ID!,
        client_secret: this.env.LINKEDIN_CLIENT_SECRET!,
      }).toString(),
    });
    const b = await readJson(res);
    if (!res.ok) throw httpError('linkedin', res, b);
    return {
      accessToken: String(b.access_token),
      refreshToken: (b.refresh_token as string) ?? null,
      expiresAt: expiresIn(b.expires_in),
      refreshExpiresAt: expiresIn(b.refresh_token_expires_in),
      scopes: typeof b.scope === 'string' ? b.scope.split(/[ ,]+/) : this.scopes(),
    };
  }

  private headers(token: string) {
    return {
      authorization: `Bearer ${token}`,
      'linkedin-version': this.env.LINKEDIN_API_VERSION || '202410',
      'x-restli-protocol-version': '2.0.0',
      'content-type': 'application/json',
    };
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const token = await this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const res = await this.fetchFn('https://api.linkedin.com/v2/userinfo', {
      headers: { authorization: `Bearer ${token.accessToken}` },
    });
    const me = await readJson(res);
    if (!res.ok) throw httpError('linkedin', res, me);
    const out: ConnectedAccount[] = [
      {
        externalId: `urn:li:person:${String(me.sub)}`,
        name: String(me.name ?? [me.given_name, me.family_name].filter(Boolean).join(' ')),
        avatarUrl: (me.picture as string) ?? null,
        token,
        meta: { kind: 'person' },
      },
    ];
    if (this.orgs()) {
      const r = await this.fetchFn(
        'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
        { headers: this.headers(token.accessToken) },
      );
      const acl = await readJson(r);
      if (r.ok) {
        for (const e of (acl.elements as Array<{ organization?: string }> | undefined) ?? []) {
          if (!e.organization) continue;
          const id = e.organization.split(':').pop()!;
          const o = await this.fetchFn(`https://api.linkedin.com/rest/organizations/${id}`, {
            headers: this.headers(token.accessToken),
          });
          const org = await readJson(o);
          out.push({
            externalId: e.organization,
            name: String((org.localizedName as string) ?? e.organization),
            avatarUrl: null,
            token,
            meta: { kind: 'organization' },
          });
        }
      }
    }
    return out;
  }

  async refresh(page: PublishablePage): Promise<TokenSet | null> {
    if (!page.refreshToken) return null; // 60-day token without refresh: reconnect before expiry
    return this.token({ grant_type: 'refresh_token', refresh_token: page.refreshToken });
  }

  async publish(page: PublishablePage, post: PublishInput): Promise<PublishResult> {
    const res = await this.fetchFn('https://api.linkedin.com/rest/posts', {
      method: 'POST',
      headers: this.headers(page.accessToken),
      body: JSON.stringify({
        author: page.externalId,
        commentary: post.text,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      }),
    });
    if (!res.ok) throw httpError('linkedin', res, await readJson(res));
    const urn = res.headers.get('x-restli-id') ?? res.headers.get('x-linkedin-id') ?? '';
    return { externalId: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null };
  }

  async fetchInsights(page: PublishablePage, externalPostId: string): Promise<PostInsights | null> {
    const urn = externalPostId.trim();
    if (!urn) return null;
    const res = await this.fetchFn(
      `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(urn)}`,
      { headers: this.headers(page.accessToken) },
    );
    const body = await readJson(res);
    if (!res.ok) {
      throwIfAccountLevelInsightsHttpError('linkedin', res, body);
      return null;
    }
    const likes = Number(
      (body.likesSummary as { totalLikes?: number } | undefined)?.totalLikes ?? 0,
    );
    const comments = Number(
      (body.commentsSummary as { totalFirstLevelComments?: number } | undefined)
        ?.totalFirstLevelComments ?? 0,
    );
    const out: PostInsights = {
      likes: Number.isFinite(likes) ? likes : 0,
      comments: Number.isFinite(comments) ? comments : 0,
      fetchedAt: new Date().toISOString(),
    };
    // Organization pages: impressions / reach / shares from share statistics (best effort,
    // needs r_organization_admin). Member posts have no impressions API.
    const org = page.externalId.trim();
    if (org.startsWith('urn:li:organization:')) {
      const param = urn.startsWith('urn:li:ugcPost:') ? 'ugcPosts' : 'shares';
      try {
        const statsRes = await this.fetchFn(
          `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(org)}&${param}=List(${encodeURIComponent(urn)})`,
          { headers: this.headers(page.accessToken) },
        );
        const stats = await readJson(statsRes);
        if (statsRes.ok) {
          const total = ((
            stats.elements as Array<{ totalShareStatistics?: Record<string, number> }> | undefined
          )?.[0]?.totalShareStatistics ?? {}) as Record<string, number>;
          const n = (k: string) =>
            typeof total[k] === 'number' && Number.isFinite(total[k]) ? total[k] : undefined;
          out.impressions = n('impressionCount');
          out.views = n('impressionCount');
          out.reach = n('uniqueImpressionsCount');
          out.shares = n('shareCount');
          out.clicks = n('clickCount');
          out.likes = Math.max(out.likes ?? 0, n('likeCount') ?? 0);
          out.comments = Math.max(out.comments ?? 0, n('commentCount') ?? 0);
        }
      } catch {
        /* keep socialActions counts */
      }
    }
    return out;
  }

  /**
   * Organization pages only (needs r_organization_admin): follower count from networkSizes,
   * and yesterday's page views / unique impressions from page + share statistics. Member
   * profiles have no follower API → null.
   */
  async fetchAccountInsights(page: PublishablePage): Promise<AccountInsights | null> {
    const org = page.externalId.trim();
    if (!org.startsWith('urn:li:organization:')) return null;
    const headers = this.headers(page.accessToken);
    const getJson = async (url: string): Promise<Record<string, unknown> | null> => {
      const res = await this.fetchFn(url, { headers });
      const body = await readJson(res);
      if (!res.ok) {
        throwIfAccountLevelInsightsHttpError('linkedin', res, body);
        return null;
      }
      return body;
    };
    const out: AccountInsights = { fetchedAt: new Date().toISOString() };
    const orgParam = encodeURIComponent(org);
    const sizes = await getJson(
      'https://api.linkedin.com/rest/networkSizes/' +
        orgParam +
        '?edgeType=COMPANY_FOLLOWED_BY_MEMBER',
    );
    const followers = Number(sizes?.firstDegreeSize);
    if (sizes && Number.isFinite(followers)) out.followers = followers;
    const end = new Date();
    end.setUTCHours(0, 0, 0, 0);
    const start = end.getTime() - 86_400_000;
    const interval =
      '(timeRange:(start:' + start + ',end:' + end.getTime() + '),timeGranularityType:DAY)';
    const pageStats = await getJson(
      'https://api.linkedin.com/rest/organizationPageStatistics?q=organization&organization=' +
        orgParam +
        '&timeIntervals=' +
        interval,
    );
    const views = (
      pageStats?.elements as
        | Array<{ totalPageStatistics?: { views?: { allPageViews?: { pageViews?: number } } } }>
        | undefined
    )?.[0]?.totalPageStatistics?.views?.allPageViews?.pageViews;
    if (typeof views === 'number' && Number.isFinite(views)) out.profileViews = views;
    const shareStats = await getJson(
      'https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=' +
        orgParam +
        '&timeIntervals=' +
        interval,
    );
    const total = (
      shareStats?.elements as Array<{ totalShareStatistics?: Record<string, number> }> | undefined
    )?.[0]?.totalShareStatistics;
    if (total && typeof total.uniqueImpressionsCount === 'number') {
      out.reach = total.uniqueImpressionsCount;
    }
    if (total && typeof total.impressionCount === 'number') out.impressions = total.impressionCount;
    const has = [out.followers, out.reach, out.impressions, out.profileViews].some(
      (v) => typeof v === 'number',
    );
    return has ? out : null;
  }

  /**
   * Best-effort listing via `/rest/posts?q=author`. Organization tokens without
   * Community Management access return [] and the importer skips the page.
   */
  async listRecentPosts(
    page: PublishablePage,
    opts?: { limit?: number },
  ): Promise<RecentNetworkPost[]> {
    const author = encodeURIComponent(page.externalId);
    const count = Math.min(50, Math.max(1, opts?.limit ?? 20));
    const res = await this.fetchFn(
      `https://api.linkedin.com/rest/posts?q=author&author=${author}&count=${count}`,
      { headers: this.headers(page.accessToken) },
    );
    const body = await readJson(res);
    if (!res.ok) return [];
    const elements = (body.elements as Array<Record<string, unknown>> | undefined) ?? [];
    const out: RecentNetworkPost[] = [];
    for (const row of elements) {
      const id = String(row.id ?? row.urn ?? '');
      const createdRaw = row.createdAt ?? row.publishedAt;
      const created =
        typeof createdRaw === 'number'
          ? new Date(createdRaw)
          : createdRaw
            ? new Date(String(createdRaw))
            : null;
      if (!id || !created || Number.isNaN(created.getTime())) continue;
      out.push({
        externalPostId: id,
        publishedAt: created,
      });
    }
    return out;
  }
}
