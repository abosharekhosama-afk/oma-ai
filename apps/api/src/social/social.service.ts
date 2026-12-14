import { getPrisma, tenantWhere } from '@oma/db';
import {
  createSocialAdapter,
  decryptToken,
  DomainError,
  encryptToken,
  fromSocialEnum,
  isSocialNetwork,
  isSocialNetworkProductDisabled,
  newId,
  pkceChallenge,
  pkceVerifier,
  socialAvailability,
  parseManualHandles,
  withManualHandle,
  socialReadiness,
  SocialProviderError,
  tokenKeyFromEnv,
  toSocialEnum,
  type SocialNetworkCode,
  sanitizeRedditOptions,
  type RedditAdapter,
} from '@oma/domain';
import { AuditService } from '../audit/audit.service';
import { syncContentPublishRollup } from './publish-target-sync';
import { enforceContentMutation } from '../content/content-lock';
import { billingService } from '../billing/billing.service';
import { subscribeMetaPageWebhooks, subscribeWhatsAppWaba } from '../inbox/meta-subscribe';
import { enqueueInboxSync } from '../inbox/enqueue-inbox';

const STATE_TTL_MS = 15 * 60_000;
const notFound = () => new DomainError('NOT_FOUND', 'Not found', 404, 'errors.not_found');

/** Keep provider diagnostics useful without reflecting tokens, codes, or long payloads. */
export function safeSocialErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return (
    raw
      .replace(/([?&](?:code|access_token|refresh_token|client_secret)=)[^&\s]+/gi, '$1[redacted]')
      .replace(/\b(access_token|refresh_token|client_secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
      .replace(/\bauthorization\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, 'authorization=[redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240) || 'The provider returned an unknown error'
  );
}

/** Public base the OAuth callback is served from (the web origin proxies /api to the API). */
export function oauthRedirectUri(network: SocialNetworkCode, env = process.env): string {
  const explicit =
    network === 'tiktok'
      ? env.TIKTOK_REDIRECT_URI
      : network === 'facebook'
        ? env.META_FACEBOOK_REDIRECT_URI
        : network === 'instagram'
          ? env.META_INSTAGRAM_REDIRECT_URI
          : network === 'whatsapp'
            ? env.WHATSAPP_REDIRECT_URI || env.META_WHATSAPP_REDIRECT_URI
            : network === 'x'
              ? env.X_REDIRECT_URI
              : network === 'linkedin'
                ? env.LINKEDIN_REDIRECT_URI
                : network === 'youtube'
                  ? env.YOUTUBE_REDIRECT_URI
                  : network === 'reddit'
                    ? env.REDDIT_REDIRECT_URI
                    : undefined;
  if (explicit?.trim()) return explicit.trim();

  // The web origin proxies /api/* to the API, so callbacks must resolve to it. WEB_ORIGIN
  // (already set for CORS) comes before API_PUBLIC_URL so a missing WEB_BASE_URL no longer
  // leaks the Render host into the redirect URI (redirect_uri_mismatch).
  const base = (
    env.SOCIAL_OAUTH_REDIRECT_BASE ||
    env.WEB_BASE_URL ||
    firstOrigin(env.WEB_ORIGIN) ||
    env.API_PUBLIC_URL ||
    ''
  ).replace(/\/+$/, '');
  return `${base}/api/v1/social/oauth/${network}/callback`;
}

/** First https origin of a comma-separated WEB_ORIGIN list (CORS may list several). */
export function firstOrigin(raw: string | undefined): string {
  return (
    (raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .find(Boolean) ?? ''
  );
}

function webBase(env = process.env) {
  return (
    env.WEB_BASE_URL ||
    env.SOCIAL_OAUTH_REDIRECT_BASE ||
    firstOrigin(env.WEB_ORIGIN) ||
    ''
  ).replace(/\/+$/, '');
}

function safeMeta(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function mapSocialPage(p: {
  id: string;
  brandId: string;
  network: string;
  externalId: string;
  name: string;
  avatarUrl: string | null;
  status: string;
  tokenExpiresAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  metaJson?: string | null;
}) {
  const meta = p.network === 'REDDIT' ? safeMeta(p.metaJson) : {};
  return {
    id: p.id,
    brand_id: p.brandId,
    network: fromSocialEnum(p.network),
    external_id: p.externalId,
    name: p.name,
    avatar_url: p.avatarUrl,
    status: p.status,
    token_expires_at: p.tokenExpiresAt?.toISOString() ?? null,
    last_error: p.lastError,
    connected_at: p.createdAt.toISOString(),
    ...(p.network === 'REDDIT'
      ? {
          username: typeof meta.username === 'string' ? meta.username : null,
          karma: typeof meta.total_karma === 'number' ? meta.total_karma : null,
        }
      : {}),
  };
}

export class SocialService {
  constructor(private readonly audit: AuditService) {}

  private key() {
    const key = tokenKeyFromEnv();
    if (!key) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Social connections are not available yet',
        409,
        'errors.social_unavailable',
      );
    }
    return key;
  }

  private async brand(tenantId: string, brandId: string) {
    const b = await getPrisma().brandWorkspace.findFirst({
      where: tenantWhere(tenantId, { id: brandId, deletedAt: null }),
    });
    if (!b) throw notFound();
    return b;
  }

  async list(tenantId: string, brandId: string) {
    const brand = await this.brand(tenantId, brandId);
    const pages = await getPrisma().socialPage.findMany({
      where: { tenantId, brandId, status: { not: 'DISCONNECTED' } },
      orderBy: [{ network: 'asc' }, { name: 'asc' }],
    });
    const readiness = socialReadiness();
    return {
      data: {
        pages: pages.map(mapSocialPage),
        providers: readiness,
        readiness,
        handles: parseManualHandles(brand.socialHandlesJson),
      },
    };
  }

  /** Optional manual handle per channel (OMA-018); never a connected account. */
  async setHandle(
    tenantId: string,
    userId: string,
    brandId: string,
    network: string,
    rawHandle: unknown,
    correlationId?: string,
  ) {
    const brand = await this.brand(tenantId, brandId);
    if (brand.status === 'ARCHIVED') {
      throw new DomainError('BRAND_ARCHIVED', 'Brand archived', 409, 'errors.brand_archived');
    }
    const { handles, json } = withManualHandle(brand.socialHandlesJson, network, rawHandle);
    await getPrisma().brandWorkspace.update({
      where: { id: brand.id },
      data: { socialHandlesJson: json },
    });
    await this.audit.write({
      actorUserId: userId,
      tenantId,
      action: 'brand.social_handle_updated',
      targetType: 'BrandWorkspace',
      targetId: brandId,
      correlationId,
      afterRef: `network:${network}`,
    });
    return { data: { handles } };
  }

  async start(tenantId: string, userId: string, brandId: string, network: string) {
    if (!isSocialNetwork(network)) throw notFound();
    if (isSocialNetworkProductDisabled(network)) {
      throw new DomainError(
        'CONFLICT_STATE',
        'This network is not offered',
        409,
        'errors.social_network_disabled',
      );
    }
    const brand = await this.brand(tenantId, brandId);
    if (brand.status === 'ARCHIVED') {
      throw new DomainError('BRAND_ARCHIVED', 'Brand archived', 409, 'errors.brand_archived');
    }
    const avail = socialAvailability().find((p) => p.network === network)!;
    if (!avail.available) {
      throw new DomainError(
        'CONFLICT_STATE',
        'This network is not available yet',
        409,
        'errors.social_unavailable',
      );
    }
    const key = this.key();
    const adapter = createSocialAdapter(network);
    const verifier = adapter.usesPkce ? pkceVerifier() : null;
    const state = newId() + newId();
    await getPrisma().socialOAuthState.create({
      data: {
        id: state,
        tenantId,
        brandId,
        userId,
        network: toSocialEnum(network),
        codeVerifierEnc: verifier ? encryptToken(verifier, key) : null,
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
      },
    });
    const url = adapter.authorizeUrl({
      state,
      redirectUri: oauthRedirectUri(network),
      codeChallenge: verifier ? pkceChallenge(verifier) : undefined,
    });
    return { data: { authorize_url: url } };
  }

  /** Returns the web URL to redirect the browser to. Never throws for provider errors. */
  async callback(
    session: { tenantId?: string; userId?: string },
    network: string,
    q: { code?: string; state?: string; error?: string },
  ): Promise<string> {
    const prisma = getPrisma();
    const row = q.state
      ? await prisma.socialOAuthState.findUnique({ where: { id: q.state } })
      : null;
    const back = (brandId: string | null, status: string) =>
      brandId
        ? `${webBase()}/app/brands/${encodeURIComponent(brandId)}/settings?tab=accounts&connect=${status}&network=${network}`
        : `${webBase()}/app/brands?connect=${status}`;
    if (
      !row ||
      row.usedAt ||
      row.expiresAt < new Date() ||
      fromSocialEnum(row.network) !== network ||
      row.userId !== session.userId ||
      row.tenantId !== session.tenantId
    ) {
      return back(row?.brandId ?? null, 'invalid');
    }
    await prisma.socialOAuthState.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    if (q.error || !q.code) return back(row.brandId, 'cancelled');
    try {
      const key = this.key();
      const adapter = createSocialAdapter(network as SocialNetworkCode);
      const accounts = await adapter.exchangeCode({
        code: q.code,
        redirectUri: oauthRedirectUri(network as SocialNetworkCode),
        codeVerifier: row.codeVerifierEnc ? decryptToken(row.codeVerifierEnc, key) : undefined,
      });
      if (!accounts.length) return back(row.brandId, 'none');
      // Count how many of these accounts are new (not already connected).
      const existing = await prisma.socialPage.findMany({
        where: {
          brandId: row.brandId,
          network: row.network,
          externalId: { in: accounts.map((a) => a.externalId) },
        },
        select: { externalId: true },
      });
      const existingIds = new Set(existing.map((e) => e.externalId));
      const newCount = accounts.filter((a) => !existingIds.has(a.externalId)).length;
      if (newCount > 0) {
        await billingService.assertWithinLimit(row.tenantId, 'social_channels', {
          adding: newCount,
        });
      }
      for (const a of accounts) {
        const data = {
          name: a.name.slice(0, 200),
          avatarUrl: a.avatarUrl ?? null,
          status: 'CONNECTED' as const,
          accessTokenEnc: encryptToken(a.token.accessToken, key),
          refreshTokenEnc: a.token.refreshToken ? encryptToken(a.token.refreshToken, key) : null,
          tokenExpiresAt: a.token.expiresAt ?? null,
          refreshExpiresAt: a.token.refreshExpiresAt ?? null,
          scopes: a.token.scopes ?? [],
          metaJson: JSON.stringify(a.meta ?? {}),
          lastError: null,
          lastRefreshedAt: new Date(),
        };
        await prisma.socialPage.upsert({
          where: {
            brandId_network_externalId: {
              brandId: row.brandId,
              network: row.network,
              externalId: a.externalId,
            },
          },
          create: {
            id: newId(),
            tenantId: row.tenantId,
            brandId: row.brandId,
            network: row.network,
            externalId: a.externalId,
            connectedBy: row.userId,
            ...data,
          },
          update: data,
        });
        if (network === 'facebook') {
          void subscribeMetaPageWebhooks(a.externalId, a.token.accessToken).catch(() => undefined);
        }
        if (network === 'whatsapp') {
          const wabaId = typeof a.meta?.waba_id === 'string' ? a.meta.waba_id : '';
          if (wabaId) {
            void subscribeWhatsAppWaba(wabaId, a.token.accessToken).catch(() => undefined);
          }
        }
        if (
          network === 'facebook' ||
          network === 'instagram' ||
          network === 'whatsapp' ||
          network === 'tiktok' ||
          network === 'linkedin' ||
          network === 'x' ||
          network === 'reddit'
        ) {
          void enqueueInboxSync({
            tenantId: row.tenantId,
            brandId: row.brandId,
            requestedAt: new Date().toISOString(),
          }).catch(() => undefined);
        }
      }
      await this.audit.write({
        actorUserId: row.userId,
        tenantId: row.tenantId,
        action: 'social.connected',
        targetType: 'BrandWorkspace',
        targetId: row.brandId,
        afterRef: `${network}:${accounts.length}`,
      });
      return back(row.brandId, 'ok');
    } catch (e) {
      const reason = e instanceof SocialProviderError ? 'provider_error' : 'error';
      const detail = safeSocialErrorMessage(e);
      console.error(`[social-oauth:${network}] ${detail}`);
      return `${back(row.brandId, reason)}&connect_error=${encodeURIComponent(detail)}`;
    }
  }

  async disconnect(tenantId: string, actorUserId: string, pageId: string) {
    const prisma = getPrisma();
    const page = await prisma.socialPage.findFirst({ where: { id: pageId, tenantId } });
    if (!page) throw notFound();
    const affected = await prisma.contentPublishTarget.findMany({
      where: { tenantId, socialPageId: pageId },
      select: { contentItemId: true },
    });
    await prisma.$transaction([
      prisma.contentPublishTarget.deleteMany({ where: { tenantId, socialPageId: pageId } }),
      prisma.socialPage.delete({ where: { id: pageId } }),
    ]);
    for (const row of affected) {
      await syncContentPublishRollup(row.contentItemId);
    }
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'social.disconnected',
      targetType: 'SocialPage',
      targetId: pageId,
      afterRef: page.network,
    });
    return { data: { id: pageId, removed: true } };
  }

  async setPublishTarget(
    tenantId: string,
    contentId: string,
    body: unknown,
    actorUserId?: string,
    correlationId?: string,
  ) {
    const prisma = getPrisma();
    const raw =
      (body as {
        socialPageId?: unknown;
        social_page_id?: unknown;
        socialPageIds?: unknown;
        social_page_ids?: unknown;
      } | null) ?? {};
    let pageIds: string[] | null = null;
    if (raw.socialPageIds !== undefined || raw.social_page_ids !== undefined) {
      const list = raw.socialPageIds ?? raw.social_page_ids;
      if (!Array.isArray(list)) {
        throw new DomainError(
          'VALIDATION_FAILED',
          'socialPageIds must be an array',
          400,
          'errors.validation_failed',
        );
      }
      pageIds = [...new Set(list.map((id) => String(id).trim()).filter(Boolean))];
    } else {
      const single = raw.socialPageId ?? raw.social_page_id ?? null;
      if (single === null) pageIds = [];
      else if (typeof single === 'string') pageIds = single.trim() ? [single.trim()] : [];
      else {
        throw new DomainError(
          'VALIDATION_FAILED',
          'socialPageId must be a string or null',
          400,
          'errors.validation_failed',
        );
      }
    }
    const item = await prisma.contentItem.findFirst({ where: { id: contentId, tenantId } });
    if (!item) throw notFound();
    if (item.publishState === 'ALL_SUCCEEDED' || item.publishState === 'IN_PROGRESS') {
      const inFlight = await prisma.contentPublishTarget.count({
        where: { contentItemId: contentId, publishState: 'PUBLISHING' },
      });
      if (inFlight > 0) {
        throw new DomainError('CONFLICT_STATE', 'Already publishing', 409, 'errors.conflict_state');
      }
    }
    if (pageIds && pageIds.length) {
      const pages = await prisma.socialPage.findMany({
        where: {
          id: { in: pageIds },
          tenantId,
          brandId: item.brandId,
          status: { not: 'DISCONNECTED' },
        },
      });
      if (pages.length !== pageIds.length) throw notFound();
      if (pages.some((p) => p.network === 'WHATSAPP')) {
        throw new DomainError(
          'VALIDATION_FAILED',
          'WhatsApp is a messaging channel. Send replies from Inbox; calendar feed posts cannot target WhatsApp.',
          400,
          'errors.validation_failed',
        );
      }
    }
    // Changing the channel set of an approved post goes through the lock (DEC-025).
    const currentIds = (
      await prisma.contentPublishTarget.findMany({
        where: { contentItemId: contentId },
        select: { socialPageId: true },
      })
    )
      .map((t) => t.socialPageId)
      .sort();
    const nextIds = [...(pageIds ?? [])].sort();
    const approvalReset = await enforceContentMutation({
      tenantId,
      actorUserId: actorUserId ?? item.createdBy,
      row: item,
      fields: currentIds.join(',') !== nextIds.join(',') ? ['publish_targets'] : [],
      audit: this.audit,
      correlationId,
    });
    const queueOnSchedule = item.scheduleState === 'SCHEDULED' && !approvalReset?.unscheduled;
    await prisma.$transaction(async (tx) => {
      const existing = await tx.contentPublishTarget.findMany({
        where: { contentItemId: contentId },
      });
      const keep = new Set(pageIds ?? []);
      for (const row of existing) {
        if (!keep.has(row.socialPageId)) {
          await tx.contentPublishTarget.delete({ where: { id: row.id } });
        }
      }
      for (const socialPageId of keep) {
        await tx.contentPublishTarget.upsert({
          where: {
            contentItemId_socialPageId: { contentItemId: contentId, socialPageId },
          },
          create: {
            id: newId(),
            tenantId,
            contentItemId: contentId,
            socialPageId,
            publishState: queueOnSchedule ? 'QUEUED' : 'NONE',
            publishAttempts: 0,
            nextPublishAt: null,
            lastPublishError: null,
          },
          update: {
            publishState: queueOnSchedule ? 'QUEUED' : 'NONE',
            publishAttempts: 0,
            nextPublishAt: null,
            lastPublishError: null,
          },
        });
      }
    });
    await syncContentPublishRollup(contentId);
    const row = await prisma.contentItem.findUniqueOrThrow({ where: { id: contentId } });
    const targets = await prisma.contentPublishTarget.findMany({
      where: { contentItemId: contentId },
      select: {
        id: true,
        socialPageId: true,
        publishState: true,
        externalPostUrl: true,
        lastPublishError: true,
      },
    });
    return {
      data: {
        id: row.id,
        social_page_id: row.socialPageId,
        social_page_ids: targets.map((t) => t.socialPageId),
        publish_state: row.publishState,
        approval_state: row.approvalState,
        ...(approvalReset ? { approval_reset: approvalReset } : {}),
        publish_targets: targets.map((t) => ({
          id: t.id,
          social_page_id: t.socialPageId,
          state: t.publishState,
          external_post_url: t.externalPostUrl,
          last_error: t.lastPublishError,
        })),
      },
    };
  }
  /* ── Reddit composer helpers ─────────────────────────────── */

  private async redditContext(tenantId: string, pageId: string) {
    const page = await getPrisma().socialPage.findFirst({
      where: { id: pageId, tenantId, network: 'REDDIT', status: { not: 'DISCONNECTED' } },
    });
    if (!page) throw notFound();
    const key = this.key();
    const adapter = createSocialAdapter('reddit') as RedditAdapter;
    if (!adapter.isConfigured()) {
      throw new DomainError(
        'PROVIDER_NOT_CONFIGURED',
        'Reddit is not configured',
        409,
        'errors.social_unavailable',
      );
    }
    const accessToken = decryptToken(page.accessTokenEnc, key);
    const adapterPage = {
      externalId: page.externalId,
      name: page.name,
      accessToken,
      refreshToken: page.refreshTokenEnc ? decryptToken(page.refreshTokenEnc, key) : null,
      meta: safeMeta(page.metaJson),
    };
    const done = async () => {
      // The adapter refreshes an expired token on 401; persist it so the next call reuses it.
      if (adapterPage.accessToken !== accessToken) {
        await getPrisma().socialPage.update({
          where: { id: page.id },
          data: {
            accessTokenEnc: encryptToken(adapterPage.accessToken, key),
            tokenExpiresAt: new Date(Date.now() + 50 * 60_000),
            lastRefreshedAt: new Date(),
          },
        });
      }
    };
    return { page, adapter, adapterPage, done };
  }

  private redditError(e: unknown): never {
    if (e instanceof DomainError) throw e;
    if (e instanceof SocialProviderError) {
      if (e.opts.reauth) {
        throw new DomainError(
          'CONFLICT_STATE',
          'Reconnect the Reddit account',
          409,
          'errors.social_reauth',
          [{ reason: safeSocialErrorMessage(e) }],
        );
      }
      if (e.opts.status === 429 || e.opts.providerCode === 'RATELIMIT') {
        throw new DomainError(
          'RATE_LIMITED',
          'Reddit rate limit, try again shortly',
          429,
          'errors.rate_limited',
        );
      }
      throw new DomainError(
        'SERVICE_UNAVAILABLE',
        safeSocialErrorMessage(e),
        502,
        'errors.social_provider',
        [{ reason: safeSocialErrorMessage(e) }],
      );
    }
    throw e;
  }

  async redditSubreddits(tenantId: string, pageId: string) {
    const ctx = await this.redditContext(tenantId, pageId);
    try {
      const subreddits = await ctx.adapter.listSubreddits(ctx.adapterPage);
      await ctx.done();
      return {
        data: {
          subreddits: subreddits.map((s) => ({
            name: s.name,
            title: s.title,
            subscribers: s.subscribers,
            over18: s.over18,
            icon_url: s.iconUrl,
            submission_type: s.submissionType,
            moderator: s.moderator,
            profile: s.profile,
          })),
        },
      };
    } catch (e) {
      this.redditError(e);
    }
  }

  async redditFlairs(tenantId: string, pageId: string, subreddit: string) {
    const ctx = await this.redditContext(tenantId, pageId);
    try {
      const [flairs, requirements] = await Promise.all([
        ctx.adapter.listFlairs(ctx.adapterPage, subreddit),
        ctx.adapter.postRequirements(ctx.adapterPage, subreddit),
      ]);
      await ctx.done();
      return {
        data: {
          flairs: flairs.map((f) => ({ id: f.id, text: f.text, text_editable: f.textEditable })),
          requirements: requirements
            ? {
                flair_required: requirements.flairRequired,
                title_min_length: requirements.titleMinLength,
                title_max_length: requirements.titleMaxLength,
                body_restriction: requirements.bodyRestriction,
              }
            : null,
        },
      };
    } catch (e) {
      this.redditError(e);
    }
  }

  async getTargetOptions(tenantId: string, contentId: string) {
    const item = await getPrisma().contentItem.findFirst({ where: { id: contentId, tenantId } });
    if (!item) throw notFound();
    const targets = await getPrisma().contentPublishTarget.findMany({
      where: { tenantId, contentItemId: contentId },
      select: { socialPageId: true, optionsJson: true, socialPage: { select: { network: true } } },
    });
    return {
      data: {
        targets: targets.map((t) => ({
          social_page_id: t.socialPageId,
          network: fromSocialEnum(t.socialPage.network),
          options: safeMeta(t.optionsJson),
        })),
      },
    };
  }

  async setTargetOptions(
    tenantId: string,
    contentId: string,
    socialPageId: string,
    body: unknown,
    actorUserId: string,
  ) {
    const prisma = getPrisma();
    const target = await prisma.contentPublishTarget.findFirst({
      where: { tenantId, contentItemId: contentId, socialPageId },
      include: { socialPage: { select: { network: true } } },
    });
    if (!target) throw notFound();
    if (target.publishState === 'PUBLISHING' || target.publishState === 'PUBLISHED') {
      throw new DomainError('CONFLICT_STATE', 'Already published', 409, 'errors.conflict_state');
    }
    const raw = (body as { options?: unknown } | null)?.options ?? body;
    let options: Record<string, unknown>;
    if (target.socialPage.network === 'REDDIT') {
      try {
        options = sanitizeRedditOptions(raw) as Record<string, unknown>;
      } catch (e) {
        const reason = e instanceof Error ? e.message : 'invalid';
        throw new DomainError(
          'VALIDATION_FAILED',
          `Invalid Reddit options: ${reason}`,
          400,
          'errors.validation_failed',
          [{ field: 'options', reason }],
        );
      }
    } else {
      throw new DomainError(
        'VALIDATION_FAILED',
        'This network has no publish options',
        400,
        'errors.validation_failed',
      );
    }
    await prisma.contentPublishTarget.update({
      where: { id: target.id },
      data: {
        optionsJson: JSON.stringify(options),
        // A failed Reddit submit (e.g. flair required) can be fixed and retried.
        ...(target.publishState === 'FAILED' ? { lastPublishError: null } : {}),
      },
    });
    await this.audit.write({
      actorUserId,
      tenantId,
      action: 'content.publish_target.options',
      targetType: 'ContentItem',
      targetId: contentId,
      afterRef: `${socialPageId}:${String(options.subreddit ?? '')}`,
    });
    return { data: { social_page_id: socialPageId, options } };
  }
}
