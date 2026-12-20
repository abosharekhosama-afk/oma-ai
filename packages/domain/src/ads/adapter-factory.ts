import type { AdPlatform } from './index';
import { GatedAdsProviderAdapter } from './gated-providers';
import { MetaAdsProviderAdapter } from './meta-provider';
import type { AdsProviderAdapter } from './provider';

/** Adapter factory: Meta is real; Google/TikTok/LinkedIn refuse honestly until configured. */
export function adsProviderAdapterFor(
  platform: AdPlatform,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): AdsProviderAdapter {
  if (platform === 'meta') return new MetaAdsProviderAdapter(env, fetchFn);
  return new GatedAdsProviderAdapter(platform, env);
}
