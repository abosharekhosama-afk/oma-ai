import { describe, expect, it } from 'vitest';
import { mapSocialPage, oauthRedirectUri } from '../../apps/api/src/social/social.service';
import { parseTargetOptions } from '../../apps/worker/src/social/publish-one-target';
import { latestKarma } from '../../apps/api/src/analytics/analytics-social';

describe('Reddit wiring', () => {
  it('uses REDDIT_REDIRECT_URI, then the web redirect base', () => {
    expect(
      oauthRedirectUri('reddit', {
        REDDIT_REDIRECT_URI: 'https://oma-ai-ecru.vercel.app/api/v1/social/oauth/reddit/callback',
        API_PUBLIC_URL: 'https://oma-ai.onrender.com',
      }),
    ).toBe('https://oma-ai-ecru.vercel.app/api/v1/social/oauth/reddit/callback');
    expect(
      oauthRedirectUri('reddit', {
        WEB_BASE_URL: 'https://oma-ai-ecru.vercel.app/',
        API_PUBLIC_URL: 'https://oma-ai.onrender.com',
      }),
    ).toBe('https://oma-ai-ecru.vercel.app/api/v1/social/oauth/reddit/callback');
  });

  it('parses per-target options defensively', () => {
    expect(parseTargetOptions('{"subreddit":"foo"}')).toEqual({ subreddit: 'foo' });
    expect(parseTargetOptions('not json')).toBeNull();
    expect(parseTargetOptions('[1]')).toBeNull();
    expect(parseTargetOptions(null)).toBeNull();
  });

  it('exposes Reddit username and karma on the page row only for Reddit', () => {
    const base = {
      id: 'p1',
      brandId: 'b1',
      externalId: 'e1',
      name: 'u/brand',
      avatarUrl: null,
      status: 'CONNECTED',
      tokenExpiresAt: null,
      lastError: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      metaJson: JSON.stringify({ username: 'brand', total_karma: 42 }),
    };
    expect(mapSocialPage({ ...base, network: 'REDDIT' })).toMatchObject({
      network: 'reddit',
      username: 'brand',
      karma: 42,
    });
    expect(mapSocialPage({ ...base, network: 'X' })).not.toHaveProperty('karma');
  });

  it('sums the latest karma per account', () => {
    expect(
      latestKarma([
        {
          socialPageId: 'a',
          network: 'reddit',
          day: '2026-12-01',
          followers: 1,
          profileViews: null,
          karma: 10,
        },
        {
          socialPageId: 'a',
          network: 'reddit',
          day: '2026-12-02',
          followers: 1,
          profileViews: null,
          karma: 15,
        },
        {
          socialPageId: 'b',
          network: 'reddit',
          day: '2026-12-01',
          followers: 1,
          profileViews: null,
          karma: 5,
        },
      ]),
    ).toBe(20);
    expect(
      latestKarma([
        { socialPageId: 'a', network: 'x', day: '2026-12-01', followers: 1, profileViews: null },
      ]),
    ).toBeNull();
  });
});
