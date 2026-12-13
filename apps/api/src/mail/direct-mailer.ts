import type { MailMessage, MailProviderPort } from '@oma/domain';
import { createLogger } from '@oma/observability';
import { brevoFromEnv } from './brevo.adapter';
import { resendFromEnv } from './resend.adapter';
import { resolveMailProvider } from './mail-provider';

const log = createLogger('mail-direct');

/** Real provider adapter built from env on the API, or null when not configured here. */
export function createDirectMailAdapter(
  env: NodeJS.ProcessEnv = process.env,
): MailProviderPort | null {
  const key = resolveMailProvider(env.MAIL_PROVIDER, env);
  if (key === 'brevo') return brevoFromEnv(env);
  if (key === 'resend') return resendFromEnv(env);
  return null;
}

const DIRECT_TIMEOUT_MS = 8_000;

/**
 * Send a security-critical email (verification code, password reset) straight from the API so it
 * does not wait for the outbox poll, the BullMQ queue and a possibly sleeping worker.
 * Returns true when the provider accepted it. On any failure (or when no provider is configured
 * on the API) it returns false and the caller falls back to the outbox -> worker path, which
 * retries. Never throws.
 */
export async function sendMailDirect(
  message: MailMessage,
  adapter: MailProviderPort | null = createDirectMailAdapter(),
): Promise<boolean> {
  if (!adapter) return false;
  try {
    await Promise.race([
      adapter.send(message),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('direct mail timed out')), DIRECT_TIMEOUT_MS).unref?.(),
      ),
    ]);
    return true;
  } catch (err) {
    log.warn(
      { reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      'direct mail failed; falling back to the worker queue',
    );
    return false;
  }
}
