import { api } from './api';

export type VerificationStatus = {
  email: string;
  verified: boolean;
  required: boolean;
  delivery_configured: boolean;
  code_active: boolean;
  expires_at: string | null;
  resend_available_at: string | null;
  attempts_remaining: number | null;
};

export async function getVerificationStatus(): Promise<VerificationStatus> {
  const res = await api<{ data: VerificationStatus }>('/api/v1/auth/verify-email/status', {
    cache: 'no-store',
  });
  return res.data;
}

export async function sendVerificationCode(locale?: string): Promise<void> {
  await api('/api/v1/auth/verify-email/send', {
    method: 'POST',
    body: JSON.stringify({ locale }),
  });
}

export async function confirmVerificationCode(code: string): Promise<void> {
  await api('/api/v1/auth/verify-email/confirm', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function changeVerificationEmail(email: string, locale?: string): Promise<void> {
  await api('/api/v1/auth/verify-email/change-email', {
    method: 'POST',
    body: JSON.stringify({ email, locale }),
  });
}
