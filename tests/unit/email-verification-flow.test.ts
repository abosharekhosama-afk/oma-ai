/* eslint-disable @typescript-eslint/no-explicit-any -- loose in-memory Prisma fake */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
const db = vi.hoisted(() => ({
  users: [] as Row[],
  codes: [] as Row[],
  tokens: [] as Row[],
  sessions: [] as Row[],
  jobs: [] as Row[],
  outbox: [] as Row[],
}));

function match(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('gt' in v) return row[k] > v.gt;
      if ('not' in v) return row[k] !== v.not;
      return true;
    }
    return row[k] === v;
  });
}
function table(rows: Row[]) {
  return {
    findUnique: async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    findUniqueOrThrow: async ({ where }: any) => {
      const r = rows.find((x) => match(x, where));
      if (!r) throw new Error('not found');
      return r;
    },
    findFirst: async ({ where }: any) => [...rows].reverse().find((r) => match(r, where)) ?? null,
    findMany: async ({ where }: any) => rows.filter((r) => match(r, where ?? {})),
    create: async ({ data }: any) => {
      const row = { createdAt: new Date(), attempts: 0, usedAt: null, ...data };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const r = rows.find((x) => match(x, where))!;
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as any)) r[k] += (v as any).increment;
        else r[k] = v;
      }
      return r;
    },
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  };
}
const fake: any = {
  user: table(db.users),
  emailVerificationCode: table(db.codes),
  recoveryToken: table(db.tokens),
  session: table(db.sessions),
  jobRun: table(db.jobs),
};
fake.$transaction = async (arg: any) => (typeof arg === 'function' ? arg(fake) : Promise.all(arg));

vi.mock('@oma/db', () => ({
  getPrisma: () => fake,
  writeOutbox: async (_tx: unknown, e: Row) => {
    db.outbox.push(e);
  },
}));
const mailState = vi.hoisted(() => ({ configured: true, directOk: true, sent: [] as any[] }));
vi.mock('../../apps/api/src/mail/direct-mailer', () => ({
  sendMailDirect: async (m: unknown) => {
    mailState.sent.push(m);
    return mailState.directOk;
  },
}));
vi.mock('../../apps/api/src/mail/mail-provider', async (orig) => ({
  ...(await orig<typeof import('../../apps/api/src/mail/mail-provider')>()),
  isMailDeliveryConfigured: () => mailState.configured,
}));
const auditWrites = vi.hoisted(() => [] as Row[]);
vi.mock('../../apps/api/src/container', () => ({
  auditService: { write: async (e: Row) => void auditWrites.push(e) },
}));

import { EmailVerificationService } from '../../apps/api/src/identity/email-verification.service';
import { RecoveryService } from '../../apps/api/src/identity/recovery.service';
import { hashEmailCode, hashSessionToken, verifyPassword } from '@oma/domain';

const audit = { write: async (e: Row) => void auditWrites.push(e) } as any;
const svc = new EmailVerificationService(audit);

function seedUser(over: Row = {}) {
  const u = {
    id: 'u1',
    email: 'a@example.com',
    name: 'Ada',
    preferredLocale: 'ar',
    status: 'ACTIVE',
    systemRole: 'USER',
    emailVerifiedAt: null,
    passwordHash: 'old',
    ...over,
  };
  db.users.push(u);
  return u;
}
/** Extract the plain code that was handed to the mailer. */
function lastCode(): string {
  const msg = mailState.sent.at(-1);
  return /(\d{6})/.exec(msg.subject)![1]!;
}

beforeEach(() => {
  for (const k of Object.keys(db) as (keyof typeof db)[]) db[k].length = 0;
  mailState.configured = true;
  mailState.directOk = true;
  mailState.sent.length = 0;
  auditWrites.length = 0;
  process.env.NODE_ENV = 'test';
});

describe('email verification', () => {
  it('sends a hashed, expiring 6-digit code from the API directly (no queue)', async () => {
    seedUser();
    const res = await svc.send('u1');
    expect(res).toMatchObject({ sent: true });
    expect(db.codes).toHaveLength(1);
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(db.codes[0]!.codeHash).toBe(hashEmailCode('u1', code));
    expect(JSON.stringify(db.codes[0])).not.toContain(code);
    const ttl = db.codes[0]!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    expect(mailState.sent[0].to).toBe('a@example.com');
    expect(mailState.sent[0].html).toContain(code);
    expect(db.outbox).toHaveLength(0);
  });

  it('falls back to the outbox -> worker when the direct send fails', async () => {
    seedUser();
    mailState.directOk = false;
    await svc.send('u1');
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]!.eventType).toBe('mail.verify_email');
    expect(db.outbox[0]!.payload.code).toBe(lastCode());
    // the code never lands in the job row
    expect(JSON.stringify(db.jobs[0])).not.toContain(lastCode());
  });

  it('does not create a code in production when no provider is configured', async () => {
    seedUser();
    mailState.configured = false;
    process.env.NODE_ENV = 'production';
    expect(await svc.send('u1')).toMatchObject({ sent: false });
    expect(db.codes).toHaveLength(0);
  });

  it('enforces the 60s resend cooldown and the hourly cap', async () => {
    seedUser();
    await svc.send('u1');
    await expect(svc.send('u1')).rejects.toMatchObject({
      status: 429,
      messageKey: 'errors.verification_cooldown',
    });
    // age the codes by 2 minutes each, 5 in the last hour -> hourly cap
    db.codes.length = 0;
    for (let i = 0; i < 5; i++) {
      db.codes.push({ userId: 'u1', createdAt: new Date(Date.now() - (120 + i * 300) * 1000) });
    }
    await expect(svc.send('u1')).rejects.toMatchObject({
      messageKey: 'errors.verification_hourly_limit',
    });
  });

  it('a new code invalidates the previous one', async () => {
    seedUser();
    await svc.send('u1');
    const first = lastCode();
    db.codes[0]!.createdAt = new Date(Date.now() - 120_000);
    await svc.send('u1');
    expect(db.codes[0]!.usedAt).not.toBeNull();
    await expect(svc.confirm('u1', first === lastCode() ? '000000' : first)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('verifies with the right code (also pasted with a space) and is single-use', async () => {
    seedUser();
    await svc.send('u1');
    const code = lastCode();
    expect(await svc.confirm('u1', `${code.slice(0, 3)} ${code.slice(3)}`)).toMatchObject({
      verified: true,
    });
    expect(db.users[0]!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(auditWrites.some((a) => a.action === 'user.email_verified')).toBe(true);
    // already verified: harmless repeat, no new code can be created
    expect(await svc.send('u1')).toEqual({ already_verified: true });
  });

  it('rejects malformed input and expired codes', async () => {
    seedUser();
    await svc.send('u1');
    await expect(svc.confirm('u1', '12ab')).rejects.toMatchObject({
      messageKey: 'errors.verification_code_invalid',
    });
    db.codes[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(svc.confirm('u1', lastCode())).rejects.toMatchObject({
      messageKey: 'errors.verification_code_expired',
    });
    expect(db.users[0]!.emailVerifiedAt).toBeNull();
  });

  it('locks the code after 5 wrong attempts, even if the right code follows', async () => {
    seedUser();
    await svc.send('u1');
    const right = lastCode();
    const wrong = right === '111111' ? '222222' : '111111';
    for (let i = 1; i <= 4; i++) {
      await expect(svc.confirm('u1', wrong)).rejects.toMatchObject({
        messageKey: 'errors.verification_code_invalid',
      });
    }
    await expect(svc.confirm('u1', wrong)).rejects.toMatchObject({
      status: 429,
      messageKey: 'errors.verification_too_many_attempts',
    });
    await expect(svc.confirm('u1', right)).rejects.toMatchObject({
      messageKey: 'errors.verification_code_expired',
    });
    expect(db.users[0]!.emailVerifiedAt).toBeNull();
  });

  it('lets an unverified user fix a wrong email and sends the code to the new address', async () => {
    seedUser();
    seedUser({ id: 'u2', email: 'taken@example.com' });
    await svc.send('u1');
    db.codes[0]!.createdAt = new Date(Date.now() - 120_000);
    await expect(svc.changeEmail('u1', 'taken@example.com')).rejects.toMatchObject({
      messageKey: 'errors.email_taken',
    });
    await expect(svc.changeEmail('u1', 'nope')).rejects.toMatchObject({ status: 400 });
    await svc.changeEmail('u1', ' New@Example.com ');
    expect(db.users[0]!.email).toBe('new@example.com');
    expect(mailState.sent.at(-1).to).toBe('new@example.com');
    const code = lastCode();
    expect(await svc.confirm('u1', code)).toMatchObject({ verified: true });
  });
});

describe('password reset', () => {
  const recovery = new RecoveryService();
  const strong = 'a-very-strong-pass-1';

  beforeEach(() => {
    process.env.WEB_ORIGIN = 'https://oma-ai-ecru.vercel.app/app';
  });

  it('answers identically for unknown and known emails (no enumeration)', async () => {
    seedUser({ email: 'known@example.com' });
    const unknown = await recovery.request('ghost@example.com');
    const known = await recovery.request('known@example.com');
    expect(known).toEqual(unknown);
    expect(await recovery.request('')).toEqual(unknown);
    expect(await recovery.request(undefined)).toEqual(unknown);
    await vi.waitFor(() => expect(db.tokens).toHaveLength(1));
    expect(mailState.sent).toHaveLength(1);
  });

  it('stores only a hash, expires in 30 minutes and links to the public /reset-password page', async () => {
    const u = seedUser();
    await recovery.issueFor(u as any);
    const tok = db.tokens[0]!;
    const sent = mailState.sent[0];
    const link = /(https:\/\/[^\s"<]+reset-password\?token=[^\s"<&]+)/.exec(sent.text)![1]!;
    // WEB_ORIGIN ended in /app, the link must not
    expect(link.startsWith('https://oma-ai-ecru.vercel.app/reset-password?token=')).toBe(true);
    const token = decodeURIComponent(link.split('token=')[1]!);
    expect(tok.tokenHash).toBe(hashSessionToken(token));
    expect(JSON.stringify(tok)).not.toContain(token);
    const ttl = tok.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(29 * 60_000);
    expect(ttl).toBeLessThanOrEqual(30 * 60_000);
    expect(sent.subject).toContain('كلمة مرور');
  });

  it('a new request invalidates the earlier link', async () => {
    const u = seedUser();
    await recovery.issueFor(u as any);
    await recovery.issueFor(u as any);
    expect(db.tokens[0]!.usedAt).not.toBeNull();
    expect(db.tokens[1]!.usedAt).toBeNull();
  });

  it('is single-use, revokes sessions, verifies the mailbox and rejects bad tokens', async () => {
    const u = seedUser();
    db.sessions.push({ id: 's1', userId: 'u1', revokedAt: null });
    db.sessions.push({ id: 's2', userId: 'u1', revokedAt: null });
    await recovery.issueFor(u as any);
    const token = decodeURIComponent(/token=([^\s&"<]+)/.exec(mailState.sent[0].text)![1]!);

    await expect(recovery.confirm('wrong', strong)).rejects.toMatchObject({ status: 404 });
    await expect(recovery.confirm(token, 'short')).rejects.toMatchObject({
      status: 400,
      messageKey: 'errors.password_too_short',
    });
    expect(db.tokens[0]!.usedAt).toBeNull();

    expect(await recovery.confirm(token, strong)).toEqual({ ok: true });
    expect(await verifyPassword(db.users[0]!.passwordHash, strong)).toBe(true);
    expect(db.sessions.every((s) => s.revokedAt instanceof Date)).toBe(true);
    expect(db.users[0]!.emailVerifiedAt).toBeInstanceOf(Date);
    await expect(recovery.confirm(token, strong)).rejects.toMatchObject({ status: 404 });
  });

  it('rejects an expired link', async () => {
    const u = seedUser();
    await recovery.issueFor(u as any);
    const token = decodeURIComponent(/token=([^\s&"<]+)/.exec(mailState.sent[0].text)![1]!);
    db.tokens[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(recovery.confirm(token, strong)).rejects.toMatchObject({ status: 404 });
  });

  it('falls back to the outbox when the direct send fails', async () => {
    const u = seedUser();
    mailState.directOk = false;
    await recovery.issueFor(u as any);
    expect(db.outbox[0]!.eventType).toBe('mail.recovery');
  });
});
