export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'VALIDATION_FAILED'
  | 'CONFLICT_VERSION'
  | 'IDEMPOTENCY_KEY_REUSE'
  | 'RATE_LIMITED'
  | 'CONFLICT_STATE'
  | 'TENANT_REQUIRED'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'AI_NOT_CONFIGURED'
  | 'AI_UNAVAILABLE'
  | 'AI_REFUSED'
  | 'AI_DISABLED'
  | 'BILLING_NOT_ENABLED'
  | 'BUDGET_EXCEEDED'
  | 'BRAND_AI_BUDGET_EXCEEDED'
  | 'MODEL_NOT_VERIFIED'
  | 'SCHEMA_INVALID'
  | 'SOURCE_VERSION_CHANGED'
  | 'APPROVED_VERSION_IMMUTABLE'
  | 'CAPABILITY_REVOKED'
  | 'MEMBERSHIP_SUSPENDED'
  | 'APPROVAL_INELIGIBLE'
  | 'URL_SCHEME_DENIED'
  | 'URL_SSRF_DENIED'
  | 'WEBSITE_NOT_CONNECTED'
  | 'WEBSITE_UNREACHABLE'
  | 'WEBSITE_NON_HTML'
  | 'WEBSITE_ROBOTS_DISALLOWED'
  | 'WEBSITE_TOO_MANY_REDIRECTS'
  | 'WEBSITE_TLS_ERROR'
  | 'WEBSITE_BOT_BLOCKED'
  | 'WEBSITE_RATE_LIMITED'
  | 'WEBSITE_TIMEOUT'
  | 'WEBSITE_DNS_ERROR'
  | 'WEBSITE_HTTP_ERROR'
  | 'BRAND_ARCHIVED'
  | 'SCHEDULE_BLOCKED'
  | 'CONTENT_REJECTED'
  | 'CONTENT_LOCKED'
  | 'CAMPAIGN_ARCHIVED'
  | 'WORKDRIVE_NOT_CONNECTED'
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'STORAGE_OMA_UNAVAILABLE'
  | 'STORAGE_WORKDRIVE_UNAVAILABLE'
  | 'WORKDRIVE_ERROR'
  | 'MEDIA_MISSING'
  | 'PAYLOAD_TOO_LARGE'
  | 'PLAN_LIMIT_REACHED'
  | 'PLAN_FEATURE_REQUIRED'
  | 'PLAN_INACTIVE'
  | 'PAYMENT_REQUIRED'
  | 'ADDON_REQUIRED'
  | 'BRAND_PROFILE_NOT_APPROVED'
  | 'WORKSPACE_LIMIT_REACHED'
  | 'SERVICE_UNAVAILABLE'
  | 'EMAIL_NOT_VERIFIED'
  | 'IMPERSONATION_TARGET_NOT_MEMBER'
  | 'IMPERSONATION_TARGET_INACTIVE'
  | 'AD_ACCOUNT_NOT_CONNECTED'
  | 'AD_PROVIDER_NOT_CONFIGURED';

export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status: number,
    public readonly messageKey: string,
    public readonly details: unknown[] = [],
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function errorEnvelope(err: DomainError, correlationId: string, requestId: string) {
  return {
    error: {
      code: err.code,
      message: err.message,
      message_key: err.messageKey,
      details: err.details,
      correlation_id: correlationId,
      request_id: requestId,
    },
  };
}
