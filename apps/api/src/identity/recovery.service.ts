import { Injectable } from '@nestjs/common';
import { getPrisma, writeOutbox } from '@oma/db';
import {
  DomainError,
  PASSWORD_RESET_TTL_MS,
  assertPasswordPolicy,
  hashPassword,
  hashSessionToken,
  issueSessionToken,
  newId,
  pickMailLocale,
  renderPasswordResetEmail,
} from '@oma/domain';
import {
  createMailProvider,
  isMailDeliveryConfigured,
  passwordResetLink,
} from '../mail/mail-provider';
import { createLogger } from '@oma/observability';
import { sendMailDirect } from '../mail/direct-mailer';
import { auditService } from '../container';

const log = createLogger('recovery');
const mail = createMailProvider();
const webOrigin = () => process.env.WEB_ORIGIN || 'http://127.0.0.1:3000';

const invalidToken = () =>
  new DomainError('NOT_FOUND', 'Recovery token not found', 404, 'errors.not_found');

@Injectable()
export class RecoveryService {
  /**
   * Always answers { ok: true } so the response never reveals whether the email has an account.
   * A new request invalidates earlier unused links; the link works once and expires in 30 minutes.
   */
  async request(email: unknown) {
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalized || normalized.length > 320) return { ok: true };
    const user = await getPrisma().user.findUnique({ where: { email: normalized } });
    if (!user || user.status !== 'ACTIVE') return { ok: true };
    // Issue in the background so known and unknown emails respond in the same time.
    void this.issueFor(user).catch((err: unknown) => {
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'password reset failed');
    });
    return { ok: true };
  }

  /** Create the single-use token and queue the email (called in the background by `request`). */
  async issueFor(user: {
    id: string;
    email: string;
    name: string;
    preferredLocale: string;
  }): Promise<void> {
    const { token, tokenHash } = issueSessionToken();
    const rendered = renderPasswordResetEmail({
      locale: pickMailLocale(user.preferredLocale),
      resetUrl: passwordResetLink(webOrigin(), token),
      name: user.name,
    });
    await getPrisma().$transaction(async (tx) => {
      await tx.recoveryToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.recoveryToken.create({
        data: {
          id: newId(),
          userId: user.id,
          tokenHash,
          expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
        },
      });
    });
    // 1) Send straight from the API (fast, no queue / sleeping worker in the way).
    const sentDirect = await sendMailDirect({ to: user.email, ...rendered });
    // 2) Otherwise hand it to the outbox -> worker, which retries.
    if (!sentDirect) {
      const jobRunId = newId();
      const idempotencyKey = `mail.recovery:${tokenHash}`;
      await getPrisma().$transaction(async (tx) => {
        await tx.jobRun.create({
          data: {
            id: jobRunId,
            tenantId: null,
            queue: 'mail',
            jobType: 'mail.recovery',
            status: 'QUEUED',
            payloadJson: JSON.stringify({ to: user.email }),
            actorUserId: user.id,
            idempotencyKey,
          },
        });
        await writeOutbox(tx, {
          eventType: 'mail.recovery',
          payload: {
            to: user.email,
            token,
            jobRunId,
            actorUserId: user.id,
            idempotencyKey,
            subject: rendered.subject,
            text: rendered.text,
          },
        });
      });
    }
    await auditService
      .write({
        actorUserId: user.id,
        action: 'user.password_reset_requested',
        targetType: 'User',
        targetId: user.id,
      })
      .catch(() => undefined);
    // No provider anywhere in development: the dev adapter logs the link so the flow still works.
    if (!sentDirect && !isMailDeliveryConfigured()) {
      await mail
        .send({ to: user.email, subject: rendered.subject, text: rendered.text })
        .catch(() => undefined);
    }
  }

  async confirm(token: unknown, newPassword: unknown) {
    if (typeof token !== 'string' || !token || typeof newPassword !== 'string')
      throw invalidToken();
    const row = await getPrisma().recoveryToken.findUnique({
      where: { tokenHash: hashSessionToken(token) },
    });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw invalidToken();
    try {
      assertPasswordPolicy(newPassword);
    } catch {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Password does not meet the requirements',
        400,
        'errors.password_too_short',
      );
    }
    const passwordHash = await hashPassword(newPassword);
    const now = new Date();
    await getPrisma().$transaction(async (tx) => {
      // Single use: only the request that flips usedAt may change the password.
      const claimed = await tx.recoveryToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw invalidToken();
      await tx.recoveryToken.updateMany({
        where: { userId: row.userId, usedAt: null },
        data: { usedAt: now },
      });
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId } });
      await tx.user.update({
        where: { id: row.userId },
        data: {
          passwordHash,
          // Receiving the link proves the mailbox belongs to the user.
          ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: now }),
        },
      });
      await tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    await auditService
      .write({
        actorUserId: row.userId,
        action: 'user.password_reset',
        targetType: 'User',
        targetId: row.userId,
      })
      .catch(() => undefined);
    return { ok: true };
  }
}

export const recoveryService = new RecoveryService();
