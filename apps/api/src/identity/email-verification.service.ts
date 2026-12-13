import { Injectable } from '@nestjs/common';
import { getPrisma, writeOutbox } from '@oma/db';
import {
  DomainError,
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_TTL_MS,
  emailCodeExpired,
  emailCodeMatches,
  emailVerificationEnforced,
  evaluateResend,
  generateEmailCode,
  hashEmailCode,
  newId,
  normalizeEmailCode,
  pickMailLocale,
  renderVerificationEmail,
  verifyEmailUrl,
} from '@oma/domain';
import { AuditService } from '../audit/audit.service';
import { sendMailDirect } from '../mail/direct-mailer';
import { createMailProvider, isMailDeliveryConfigured } from '../mail/mail-provider';

const mail = createMailProvider();
const webOrigin = () => process.env.WEB_ORIGIN || 'http://127.0.0.1:3000';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True when unverified accounts are blocked from the app (flag on AND a mail provider exists). */
export function isEmailVerificationEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return emailVerificationEnforced(env, isMailDeliveryConfigured(env));
}

export type VerificationStatus = {
  email: string;
  verified: boolean;
  /** Whether the app is currently blocked until this account verifies. */
  required: boolean;
  /** False when no mail provider is configured (codes are only logged in development). */
  delivery_configured: boolean;
  code_active: boolean;
  expires_at: string | null;
  resend_available_at: string | null;
  attempts_remaining: number | null;
};

function tooMany(
  reason: 'cooldown' | 'hourly_cap' | 'attempts',
  retryAfterSeconds?: number,
): DomainError {
  const key =
    reason === 'cooldown'
      ? 'errors.verification_cooldown'
      : reason === 'hourly_cap'
        ? 'errors.verification_hourly_limit'
        : 'errors.verification_too_many_attempts';
  return new DomainError('RATE_LIMITED', 'Too many verification requests', 429, key, [
    { reason, retry_after_seconds: retryAfterSeconds ?? null },
  ]);
}

@Injectable()
export class EmailVerificationService {
  constructor(private readonly audit: AuditService) {}

  async status(userId: string): Promise<VerificationStatus> {
    const prisma = getPrisma();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const verified = Boolean(user.emailVerifiedAt);
    const [active, recent] = await Promise.all([
      prisma.emailVerificationCode.findFirst({
        where: { userId, email: user.email, usedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.emailVerificationCode.findMany({
        where: { userId, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
        select: { createdAt: true },
      }),
    ]);
    const live = active && !emailCodeExpired(active.expiresAt) ? active : null;
    const resend = evaluateResend(recent.map((r) => r.createdAt));
    return {
      email: user.email,
      verified,
      required: !verified && isEmailVerificationEnforced(),
      delivery_configured: isMailDeliveryConfigured(),
      code_active: Boolean(live),
      expires_at: live?.expiresAt.toISOString() ?? null,
      resend_available_at: resend.ok
        ? null
        : new Date(Date.now() + resend.retryAfterSeconds * 1000).toISOString(),
      attempts_remaining: live ? Math.max(0, EMAIL_CODE_MAX_ATTEMPTS - live.attempts) : null,
    };
  }

  /**
   * Create and send a fresh code. Earlier codes stop working. Cooldown and hourly cap apply
   * unless `skipLimits` is set (limits already checked by the caller).
   */
  async send(userId: string, opts: { locale?: string | null; skipLimits?: boolean } = {}) {
    const prisma = getPrisma();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) return { already_verified: true as const };

    if (!opts.skipLimits) {
      const recent = await prisma.emailVerificationCode.findMany({
        where: { userId, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
        select: { createdAt: true },
      });
      const decision = evaluateResend(recent.map((r) => r.createdAt));
      if (!decision.ok) throw tooMany(decision.reason, decision.retryAfterSeconds);
    }

    const delivery = isMailDeliveryConfigured();
    // Without a provider on the API nobody could read the code (the gate is off too).
    if (!delivery && process.env.NODE_ENV === 'production') {
      return { sent: false as const, delivery_configured: false };
    }

    const code = generateEmailCode();
    const expiresAt = new Date(Date.now() + EMAIL_CODE_TTL_MS);
    const locale = pickMailLocale(opts.locale, user.preferredLocale);
    const rendered = renderVerificationEmail({
      locale,
      code,
      name: user.name,
      verifyUrl: verifyEmailUrl(webOrigin()),
    });
    await prisma.$transaction(async (tx) => {
      await tx.emailVerificationCode.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailVerificationCode.create({
        data: {
          id: newId(),
          userId,
          email: user.email,
          codeHash: hashEmailCode(userId, code),
          expiresAt,
        },
      });
    });
    if (delivery) {
      // Direct from the API first (fast); the outbox -> worker path is only the retrying fallback.
      const sentDirect = await sendMailDirect({ to: user.email, ...rendered });
      if (!sentDirect) {
        const jobRunId = newId();
        const idempotencyKey = `mail.verify_email:${userId}:${newId()}`;
        await prisma.$transaction(async (tx) => {
          await tx.jobRun.create({
            data: {
              id: jobRunId,
              tenantId: null,
              queue: 'mail',
              jobType: 'mail.verify_email',
              status: 'QUEUED',
              // The code is never written to the job row.
              payloadJson: JSON.stringify({ to: user.email }),
              actorUserId: userId,
              idempotencyKey,
            },
          });
          await writeOutbox(tx, {
            eventType: 'mail.verify_email',
            payload: {
              to: user.email,
              code,
              locale,
              jobRunId,
              actorUserId: userId,
              idempotencyKey,
              subject: rendered.subject,
              text: rendered.text,
            },
          });
        });
      }
    } else {
      // Development without a provider: the dev mail adapter logs the message (with the code).
      await mail
        .send({ to: user.email, subject: rendered.subject, text: rendered.text })
        .catch(() => undefined);
    }
    await this.audit.write({
      actorUserId: userId,
      action: 'user.email_verification_sent',
      targetType: 'User',
      targetId: userId,
    });
    return {
      sent: true as const,
      delivery_configured: delivery,
      expires_at: expiresAt.toISOString(),
    };
  }

  async confirm(userId: string, rawCode: unknown) {
    const prisma = getPrisma();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) return { verified: true, already_verified: true };

    const code = normalizeEmailCode(rawCode);
    if (!code) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Enter the 6-digit code',
        400,
        'errors.verification_code_invalid',
      );
    }
    const row = await prisma.emailVerificationCode.findFirst({
      where: { userId, email: user.email, usedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || emailCodeExpired(row.expiresAt)) {
      throw new DomainError(
        'NOT_FOUND',
        'Verification code expired',
        400,
        'errors.verification_code_expired',
      );
    }
    // Count the attempt first (atomic), so parallel guesses cannot exceed the limit.
    const bumped = await prisma.emailVerificationCode.update({
      where: { id: row.id },
      data: { attempts: { increment: 1 } },
    });
    if (bumped.attempts > EMAIL_CODE_MAX_ATTEMPTS) {
      await prisma.emailVerificationCode.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      throw tooMany('attempts');
    }
    if (!emailCodeMatches(row.codeHash, userId, code)) {
      if (bumped.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
        await prisma.emailVerificationCode.updateMany({
          where: { id: row.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        await this.audit.write({
          actorUserId: userId,
          action: 'user.email_verification_locked',
          targetType: 'User',
          targetId: userId,
        });
        throw tooMany('attempts');
      }
      throw new DomainError(
        'VALIDATION_FAILED',
        'Incorrect verification code',
        400,
        'errors.verification_code_invalid',
        [{ attempts_remaining: EMAIL_CODE_MAX_ATTEMPTS - bumped.attempts }],
      );
    }
    // Single-use: only the request that flips usedAt wins.
    const claimed = await prisma.emailVerificationCode.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw new DomainError(
        'NOT_FOUND',
        'Verification code expired',
        400,
        'errors.verification_code_expired',
      );
    }
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    await this.audit.write({
      actorUserId: userId,
      action: 'user.email_verified',
      targetType: 'User',
      targetId: userId,
    });
    return { verified: true };
  }

  /** Wrong address at sign-up: switch to another (unused) email and send a new code. */
  async changeEmail(userId: string, rawEmail: unknown, opts: { locale?: string | null } = {}) {
    const prisma = getPrisma();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Email is already verified',
        409,
        'errors.email_already_verified',
      );
    }
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    if (!email || email.length > 320 || !EMAIL_RE.test(email)) {
      throw new DomainError('VALIDATION_FAILED', 'Invalid email', 400, 'errors.validation_failed');
    }
    if (email === user.email) return this.send(userId, opts);
    // Check the send limits before touching the account.
    const recent = await prisma.emailVerificationCode.findMany({
      where: { userId, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      select: { createdAt: true },
    });
    const decision = evaluateResend(recent.map((r) => r.createdAt));
    if (!decision.ok) throw tooMany(decision.reason, decision.retryAfterSeconds);
    const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (taken) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Email already registered',
        409,
        'errors.email_taken',
      );
    }
    try {
      await prisma.$transaction([
        prisma.user.update({ where: { id: userId }, data: { email } }),
        prisma.emailVerificationCode.updateMany({
          where: { userId, usedAt: null },
          data: { usedAt: new Date() },
        }),
      ]);
    } catch {
      throw new DomainError(
        'CONFLICT_STATE',
        'Email already registered',
        409,
        'errors.email_taken',
      );
    }
    await this.audit.write({
      actorUserId: userId,
      action: 'user.email_changed_before_verification',
      targetType: 'User',
      targetId: userId,
    });
    // Limits were already checked above for this request.
    return this.send(userId, { ...opts, skipLimits: true });
  }
}
