/** Public auth callback URLs (leaf module: no DB/service imports). */

export function webBaseUrl(env = process.env): string {
  return (
    env.AUTH_OAUTH_REDIRECT_BASE ||
    env.WEB_BASE_URL ||
    // WEB_ORIGIN (the Vercel origin, set for CORS) before the Render API host, so Google
    // login does not send redirect_uri=https://<api>.onrender.com/... when WEB_BASE_URL is unset.
    (env.WEB_ORIGIN ?? '')
      .split(',')
      .map((s) => s.trim())
      .find(Boolean) ||
    env.API_PUBLIC_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');
}

export function authCallbackRedirectUri(
  provider: 'google' | 'facebook' | 'sso',
  env = process.env,
): string {
  if (provider === 'google' && env.GOOGLE_AUTH_REDIRECT_URI?.trim()) {
    return env.GOOGLE_AUTH_REDIRECT_URI.trim();
  }
  if (provider === 'facebook' && env.FACEBOOK_AUTH_REDIRECT_URI?.trim()) {
    return env.FACEBOOK_AUTH_REDIRECT_URI.trim();
  }
  if (provider === 'sso' && env.SSO_REDIRECT_URI?.trim()) {
    return env.SSO_REDIRECT_URI.trim();
  }
  const base = webBaseUrl(env);
  if (provider === 'sso') {
    return `${base}/api/v1/auth/sso/callback`;
  }
  return `${base}/api/v1/auth/oauth/${provider}/callback`;
}
