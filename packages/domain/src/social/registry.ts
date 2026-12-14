import type { FetchLike, SocialNetworkCode, SocialProviderAdapter } from './adapter';
import { SOCIAL_NETWORKS } from './adapter';
import { isSocialNetworkProductDisabled } from './product-offerings';
import { LinkedInAdapter } from './linkedin.adapter';
import { MetaAdapter } from './meta.adapter';
import { TikTokAdapter } from './tiktok.adapter';
import { WhatsAppAdapter } from './whatsapp.adapter';
import { XAdapter } from './x.adapter';
import { YouTubeAdapter } from './youtube.adapter';
import { RedditAdapter } from './reddit.adapter';
import { tokenKeyFromEnv } from './token-crypto';

export function createSocialAdapter(
  network: SocialNetworkCode,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: FetchLike = fetch,
): SocialProviderAdapter {
  switch (network) {
    case 'facebook':
    case 'instagram':
      return new MetaAdapter(network, env, fetchFn);
    case 'linkedin':
      return new LinkedInAdapter(env, fetchFn);
    case 'tiktok':
      return new TikTokAdapter(env, fetchFn);
    case 'x':
      return new XAdapter(env, fetchFn);
    case 'whatsapp':
      return new WhatsAppAdapter(env, fetchFn);
    case 'youtube':
      return new YouTubeAdapter(env, fetchFn);
    case 'reddit':
      return new RedditAdapter(env, fetchFn);
  }
}

export type ProviderAvailability = {
  network: SocialNetworkCode;
  available: boolean;
  /** Why it is unavailable: app keys missing, or token encryption key missing. */
  reason: 'not_configured' | 'encryption_key_missing' | null;
};

export function socialAvailability(env: NodeJS.ProcessEnv = process.env): ProviderAvailability[] {
  const keyOk = Boolean(tokenKeyFromEnv(env));
  return SOCIAL_NETWORKS.map((network) => {
    if (isSocialNetworkProductDisabled(network)) {
      return { network, available: false, reason: 'not_configured' as const };
    }
    const configured = createSocialAdapter(network, env).isConfigured();
    return {
      network,
      available: configured && keyOk,
      reason: !configured ? 'not_configured' : !keyOk ? 'encryption_key_missing' : null,
    };
  });
}

export type NetworkReadiness = ProviderAvailability & {
  inbox: boolean;
  feed_publish: boolean;
  webhooks: boolean;
  missing_env: string[];
};

export function socialReadiness(env: NodeJS.ProcessEnv = process.env): NetworkReadiness[] {
  const keyOk = Boolean(tokenKeyFromEnv(env));
  return SOCIAL_NETWORKS.map((network) => {
    if (isSocialNetworkProductDisabled(network)) {
      return {
        network,
        available: false,
        reason: 'not_configured' as const,
        inbox: false,
        feed_publish: false,
        webhooks: false,
        missing_env: [],
      };
    }
    const adapter = createSocialAdapter(network, env);
    const missing = adapter.requiredEnv.filter((k) => !String(env[k] ?? '').trim());
    if (!keyOk && !missing.includes('SOCIAL_TOKEN_ENCRYPTION_KEY')) {
      missing.push('SOCIAL_TOKEN_ENCRYPTION_KEY');
    }
    const configured = adapter.isConfigured();
    return {
      network,
      available: configured && keyOk,
      reason: !configured ? 'not_configured' : !keyOk ? 'encryption_key_missing' : null,
      inbox: true,
      feed_publish: network !== 'whatsapp',
      webhooks: true,
      missing_env: missing,
    };
  });
}

/** Prisma enum <-> API code. */
export const toSocialEnum = (n: SocialNetworkCode) =>
  n.toUpperCase() as
    'FACEBOOK' | 'INSTAGRAM' | 'LINKEDIN' | 'TIKTOK' | 'X' | 'WHATSAPP' | 'YOUTUBE' | 'REDDIT';
export const fromSocialEnum = (n: string) => n.toLowerCase() as SocialNetworkCode;
