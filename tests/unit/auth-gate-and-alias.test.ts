import { describe, expect, it, vi, beforeEach } from 'vitest';
import { middleware } from '../../apps/web/src/middleware';

function NextRequest(input: string) {
  const nextUrl = new URL(input) as URL & { clone: () => URL };
  nextUrl.clone = () => new URL(input);
  return { nextUrl, cookies: { get: () => undefined } } as Parameters<typeof middleware>[0];
}

describe('web middleware: public auth aliases under /app', () => {
  it.each(['reset-password', 'forgot-password', 'verify-email'])(
    '/app/%s redirects to the public page, keeping the query, with no login gate',
    (page) => {
      const res = middleware(NextRequest(`https://oma.app/app/${page}?token=abc%20d`));
      expect(res.status).toBe(307);
      const loc = new URL(res.headers.get('location')!);
      expect(loc.pathname).toBe(`/${page}`);
      expect(loc.searchParams.get('token')).toBe('abc d');
    },
  );

  it('the public pages themselves are not gated and other /app pages still are', () => {
    expect(
      middleware(NextRequest('https://oma.app/reset-password?token=x')).headers.get('location'),
    ).toBeNull();
    const gated = middleware(NextRequest('https://oma.app/app/brands'));
    expect(new URL(gated.headers.get('location')!).pathname).toBe('/login');
  });
});

const row = vi.hoisted(() => ({ verified: null as Date | null, role: 'USER' }));
vi.mock('@oma/db', () => ({
  getPrisma: () => ({
    session: {
      findUnique: async () => ({
        id: 's1',
        userId: 'u1',
        activeTenantId: null,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000 * 7),
        lastSeenAt: new Date(),
        user: { status: 'ACTIVE', systemRole: row.role, emailVerifiedAt: row.verified },
      }),
    },
  }),
}));

describe('API auth guard: email verification gate', () => {
  beforeEach(() => {
    row.verified = null;
    row.role = 'USER';
    delete process.env.EMAIL_VERIFICATION_REQUIRED;
    process.env.RESEND_API_KEY = 're_x';
    process.env.MAIL_FROM = 'OMA <a@b.c>';
    delete process.env.MAIL_PROVIDER;
    delete process.env.BREVO_API_KEY;
  });
  const run = async (url: string) => {
    const { AuthGuard } = await import('../../apps/api/src/common/guards/auth.guard');
    const req = { cookies: { oma_session: 'tok' }, originalUrl: url, header: () => '' } as never;
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    } as never;
    return new AuthGuard().canActivate(ctx);
  };

  it('blocks an unverified user from app routes with EMAIL_NOT_VERIFIED', async () => {
    await expect(run('/api/v1/brands')).rejects.toMatchObject({
      code: 'EMAIL_NOT_VERIFIED',
      status: 403,
    });
  });
  it('still lets them reach /auth routes (me, verify-email, logout)', async () => {
    await expect(run('/api/v1/auth/me')).resolves.toBe(true);
    await expect(run('/api/v1/auth/verify-email/confirm?x=1')).resolves.toBe(true);
  });
  it('does not block verified users or platform operators', async () => {
    row.verified = new Date();
    await expect(run('/api/v1/brands')).resolves.toBe(true);
    row.verified = null;
    row.role = 'PLATFORM_OWNER';
    await expect(run('/api/v1/brands')).resolves.toBe(true);
  });
  it('is off when EMAIL_VERIFICATION_REQUIRED=false or no provider is configured', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    await expect(run('/api/v1/brands')).resolves.toBe(true);
    delete process.env.EMAIL_VERIFICATION_REQUIRED;
    delete process.env.RESEND_API_KEY;
    await expect(run('/api/v1/brands')).resolves.toBe(true);
  });
});
