import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { getPrisma } from '@oma/db';
import {
  DomainError,
  SYSTEM_PROFILES,
  decryptToken,
  dnsTxtMatches,
  encryptToken,
  newId,
  normalizeSsoDomain,
  parseSamlMetadata,
  parseSsoRoleMapping,
  passwordLoginDecision,
  resolveSsoRole,
  SSO_ROLE_PROFILES,
  ssoDnsTxtRecordName,
  ssoDnsTxtValue,
  tokenKeyFromEnv,
  validateOidcDiscovery,
} from '@oma/domain';
import { AuditService } from '../audit/audit.service';

export { verifyOidcIdToken, groupsFromClaims, type IdTokenClaims } from './oidc-token';

const audit = new AuditService();

export type SsoConfigRow = {
  id: string;
  domain: string;
  tenantId: string | null;
  idpEntryUrl: string;
  idpIssuer: string | null;
  clientId: string | null;
  clientSecret: string | null;
  tokenEndpoint: string | null;
  userInfoUrl: string | null;
  enabled: boolean;
  protocol: string;
  metadataUrl: string | null;
  entityId: string | null;
  certificate: string | null;
  oidcIssuer: string | null;
  authorizationEndpoint: string | null;
  jwksUri: string | null;
  domainVerifiedAt: Date | null;
  dnsToken: string | null;
  enforceSso: boolean;
  jitEnabled: boolean;
  roleMappingJson: string;
  defaultRole: string;
  breakGlassUserId: string | null;
  lastTestAt: Date | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
};

export function serializeSsoConfig(row: SsoConfigRow | null) {
  if (!row) return null;
  return {
    domain: row.domain,
    protocol: row.protocol === 'saml' ? 'saml' : 'oidc',
    enabled: row.enabled,
    enforce_sso: row.enforceSso,
    jit_enabled: row.jitEnabled,
    oidc_issuer: row.oidcIssuer ?? row.idpIssuer,
    client_id: row.clientId,
    has_client_secret: Boolean(row.clientSecret),
    authorization_endpoint: row.authorizationEndpoint ?? row.idpEntryUrl,
    token_endpoint: row.tokenEndpoint,
    userinfo_url: row.userInfoUrl,
    jwks_uri: row.jwksUri,
    saml_metadata_url: row.metadataUrl,
    saml_entity_id: row.entityId,
    saml_sso_url: row.protocol === 'saml' ? row.idpEntryUrl : null,
    has_certificate: Boolean(row.certificate),
    // SAML assertion validation requires a vetted XML-signature library that is
    // not yet bundled; settings/metadata/test are ready, sign-in stays OIDC.
    saml_assertion_supported: false,
    role_mapping: parseSsoRoleMapping(row.roleMappingJson),
    default_role: row.defaultRole,
    break_glass_user_id: row.breakGlassUserId,
    domain_verified: Boolean(row.domainVerifiedAt),
    dns_txt_name: row.dnsToken ? ssoDnsTxtRecordName(row.domain) : null,
    dns_txt_value: row.dnsToken ? ssoDnsTxtValue(row.dnsToken) : null,
    last_test_at: row.lastTestAt?.toISOString() ?? null,
    last_test_ok: row.lastTestOk,
    last_test_message: row.lastTestMessage,
  };
}

export async function getTenantSsoConfig(tenantId: string) {
  return (await getPrisma().ssoDomainConfig.findFirst({
    where: { tenantId },
  })) as SsoConfigRow | null;
}

export async function getDomainSsoConfig(domain: string) {
  return (await getPrisma().ssoDomainConfig.findUnique({
    where: { domain },
  })) as SsoConfigRow | null;
}

function assertPublicHttpsUrl(raw: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DomainError('VALIDATION_FAILED', `Invalid ${field}`, 400, 'errors.sso_invalid_url', [
      { field },
    ]);
  }
  const host = url.hostname.toLowerCase();
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^127\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '::1';
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && host === 'localhost')) ||
    privateHost
  ) {
    throw new DomainError(
      'VALIDATION_FAILED',
      `${field} must be a public HTTPS URL`,
      400,
      'errors.sso_invalid_url',
      [{ field }],
    );
  }
  return url;
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

export type SsoDraft = {
  domain?: string;
  protocol?: string;
  oidc_issuer?: string;
  saml_metadata_url?: string;
  saml_sso_url?: string;
  saml_entity_id?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
};

/** Connection test: discovery/metadata reachability + shape, with named checks. */
export async function testSsoConnection(draft: SsoDraft) {
  const checks: Array<{ id: string; ok: boolean; message: string }> = [];
  const domain = normalizeSsoDomain(draft.domain ?? '');
  checks.push({
    id: 'domain',
    ok: Boolean(domain),
    message: domain ? `Domain ${domain}` : 'Enter a valid company domain',
  });
  if ((draft.protocol ?? 'oidc') === 'saml') {
    if (draft.saml_metadata_url) {
      try {
        assertPublicHttpsUrl(draft.saml_metadata_url, 'saml_metadata_url');
        const res = await fetchWithTimeout(draft.saml_metadata_url);
        const xml = (await res.text()).slice(0, 512_000);
        const meta = parseSamlMetadata(xml);
        checks.push({
          id: 'saml_metadata',
          ok: res.ok && meta.errors.length === 0,
          message: res.ok
            ? meta.errors.join('; ') || `Entity ${meta.entityId ?? '?'} · SSO ${meta.ssoUrl ?? '?'}`
            : `Metadata URL returned HTTP ${res.status}`,
        });
        checks.push({
          id: 'saml_certificate',
          ok: meta.certificatePresent,
          message: meta.certificatePresent
            ? 'Signing certificate present in metadata'
            : 'No signing certificate found in metadata',
        });
      } catch (err) {
        checks.push({
          id: 'saml_metadata',
          ok: false,
          message: err instanceof Error ? err.message : 'Metadata fetch failed',
        });
      }
    } else {
      checks.push({
        id: 'saml_metadata',
        ok: Boolean(draft.saml_sso_url && draft.saml_entity_id),
        message: 'Provide a metadata URL, or both entity ID and SSO URL',
      });
    }
    checks.push({
      id: 'saml_assertion',
      ok: false,
      message:
        'SAML sign-in activates once the server SAML validation library is enabled; OIDC sign-in is fully supported now',
    });
  } else {
    const issuer = (typeof draft.oidc_issuer === 'string' ? draft.oidc_issuer : '')
      .trim()
      .replace(/\/+$/, '');
    if (!issuer) {
      checks.push({ id: 'oidc_discovery', ok: false, message: 'OIDC issuer is required' });
    } else {
      try {
        assertPublicHttpsUrl(issuer, 'oidc_issuer');
        const res = await fetchWithTimeout(`${issuer}/.well-known/openid-configuration`);
        const doc = res.ok ? ((await res.json()) as Record<string, unknown>) : null;
        const validated = doc
          ? validateOidcDiscovery(doc, issuer)
          : { ok: false, errors: [`Discovery returned HTTP ${res.status}`], endpoints: {} };
        checks.push({
          id: 'oidc_discovery',
          ok: validated.ok,
          message: validated.ok
            ? 'Discovery document valid (authorization, token, JWKS endpoints found)'
            : validated.errors.join('; '),
        });
      } catch (err) {
        checks.push({
          id: 'oidc_discovery',
          ok: false,
          message: err instanceof Error ? err.message : 'Discovery fetch failed',
        });
      }
    }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

export async function verifySsoDomainDns(
  tenantId: string,
  actorUserId: string,
  resolve: (name: string) => Promise<string[][]> = resolveTxt,
) {
  const row = await getTenantSsoConfig(tenantId);
  if (!row?.dnsToken) {
    throw new DomainError(
      'CONFLICT_STATE',
      'Save the SSO domain first to get a DNS verification record',
      409,
      'errors.sso_not_configured',
    );
  }
  let records: string[][] = [];
  try {
    records = await resolve(ssoDnsTxtRecordName(row.domain));
  } catch {
    records = [];
  }
  const verified = dnsTxtMatches(records, row.dnsToken);
  if (verified && !row.domainVerifiedAt) {
    await getPrisma().ssoDomainConfig.update({
      where: { id: row.id },
      data: { domainVerifiedAt: new Date() },
    });
    await audit.write({
      actorUserId,
      tenantId,
      action: 'sso.domain_verified',
      targetType: 'SsoDomainConfig',
      targetId: row.id,
      afterRef: row.domain,
    });
  }
  return {
    verified: verified || Boolean(row.domainVerifiedAt),
    dns_txt_name: ssoDnsTxtRecordName(row.domain),
    dns_txt_value: ssoDnsTxtValue(row.dnsToken),
    message: verified
      ? 'Domain verified'
      : 'TXT record not found yet — DNS changes can take a while to propagate',
  };
}

export function encryptSsoSecret(plain: string): string {
  const key = tokenKeyFromEnv();
  if (!key) {
    throw new DomainError(
      'CONFLICT_STATE',
      'Server encryption key is not configured (SOCIAL_TOKEN_ENCRYPTION_KEY); SSO client secret cannot be stored safely',
      409,
      'errors.sso_secret_storage_unavailable',
    );
  }
  return encryptToken(plain, key);
}

export function decryptSsoSecret(stored: string | null): string | null {
  if (!stored) return null;
  if (!stored.startsWith('v1.')) return stored; // legacy plaintext row
  const key = tokenKeyFromEnv();
  if (!key) return null;
  try {
    return decryptToken(stored, key);
  } catch {
    return null;
  }
}

export function newDnsToken(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * OMA-021: password login gate. Enforced + verified domain blocks password
 * login for domain members except the break-glass user and workspace owner.
 */
export async function assertPasswordLoginAllowed(userId: string, email: string) {
  const domain = normalizeSsoDomain(email);
  if (!domain) return;
  const config = await getDomainSsoConfig(domain);
  if (!config?.enabled || !config.enforceSso || !config.tenantId) return;
  const membership = await getPrisma().membership.findFirst({
    where: { tenantId: config.tenantId, userId, status: 'ACTIVE' },
    include: { grants: { where: { revokedAt: null }, select: { capabilityCode: true } } },
  });
  const isOwner =
    membership?.displayRole?.toLowerCase() === 'owner' ||
    Boolean(
      membership?.grants.some(
        (g: { capabilityCode: string }) => g.capabilityCode === 'tenant.manage',
      ),
    );
  const decision = passwordLoginDecision({
    enforced: config.enforceSso,
    domainVerified: Boolean(config.domainVerifiedAt),
    email,
    configDomain: config.domain,
    isBreakGlassUser: config.breakGlassUserId === userId,
    isWorkspaceOwner: Boolean(isOwner),
  });
  if (!decision.allowed) {
    await audit.write({
      actorUserId: userId,
      tenantId: config.tenantId,
      action: 'sso.password_login_blocked',
      targetType: 'User',
      targetId: userId,
      afterRef: email,
    });
    throw new DomainError(
      'UNAUTHENTICATED',
      'Your workspace requires Single Sign-On. Use “Continue with SSO” with your work email.',
      403,
      'errors.sso_required',
    );
  }
}

/**
 * OMA-022 JIT: ensure ACTIVE membership in the config tenant with the mapped
 * role. Existing memberships keep their grants (never downgrade silently);
 * suspended/removed memberships stay cut off (OMA-023).
 */
export async function provisionSsoMembership(
  config: SsoConfigRow,
  userId: string,
  groups: string[],
): Promise<{ provisioned: boolean; role: string | null }> {
  if (!config.tenantId) return { provisioned: false, role: null };
  const prisma = getPrisma();
  const existing = await prisma.membership.findFirst({
    where: { tenantId: config.tenantId, userId },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) {
    if (existing.status !== 'ACTIVE') {
      throw new DomainError(
        'UNAUTHENTICATED',
        'Your access to this workspace has been disabled. Contact your workspace administrator.',
        403,
        'errors.sso_user_disabled',
      );
    }
    return { provisioned: false, role: existing.displayRole };
  }
  if (!config.jitEnabled) {
    throw new DomainError(
      'UNAUTHENTICATED',
      'You are not a member of this workspace yet. Ask your administrator for an invitation.',
      403,
      'errors.sso_not_member',
    );
  }
  const role = resolveSsoRole(
    groups,
    parseSsoRoleMapping(config.roleMappingJson),
    config.defaultRole,
  );
  const profileCode = SSO_ROLE_PROFILES[role] ?? 'GUEST';
  const membership = await prisma.membership.create({
    data: {
      id: newId(),
      tenantId: config.tenantId,
      userId,
      status: 'ACTIVE',
      displayRole: role,
      acceptedAt: new Date(),
    },
  });
  for (const code of SYSTEM_PROFILES[profileCode] ?? []) {
    await prisma.capabilityGrant.create({
      data: {
        id: newId(),
        membershipId: membership.id,
        tenantId: config.tenantId,
        capabilityCode: code,
        sourceProfileCode: profileCode,
      },
    });
  }
  await audit.write({
    actorUserId: userId,
    tenantId: config.tenantId,
    action: 'sso.jit_provisioned',
    targetType: 'Membership',
    targetId: membership.id,
    afterRef: `role:${role}`,
  });
  return { provisioned: true, role };
}

/** OMA-023 cut-off: suspend membership + revoke all sessions of the user. */
export async function disableSsoUser(tenantId: string, actorUserId: string, userId: string) {
  const prisma = getPrisma();
  const membership = await prisma.membership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
  });
  if (!membership) {
    throw new DomainError('NOT_FOUND', 'Active member not found', 404, 'errors.not_found');
  }
  if (membership.displayRole?.toLowerCase() === 'owner') {
    throw new DomainError(
      'CONFLICT_STATE',
      'The workspace owner cannot be disabled',
      409,
      'errors.sso_owner_protected',
    );
  }
  await prisma.membership.update({
    where: { id: membership.id },
    data: { status: 'SUSPENDED', suspendedAt: new Date() },
  });
  const revoked = await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await audit.write({
    actorUserId,
    tenantId,
    action: 'sso.user_disabled',
    targetType: 'User',
    targetId: userId,
    afterRef: `sessions_revoked:${revoked.count}`,
  });
  return { disabled: true, sessions_revoked: revoked.count };
}

export async function recordSsoAttempt(input: {
  tenantId?: string | null;
  userId?: string | null;
  email?: string;
  ok: boolean;
  reason?: string;
  ip?: string;
}) {
  await audit.write({
    actorUserId: input.userId ?? undefined,
    tenantId: input.tenantId ?? undefined,
    action: input.ok ? 'sso.login_succeeded' : 'sso.login_failed',
    targetType: 'User',
    targetId: input.userId ?? undefined,
    afterRef: [input.email, input.reason].filter(Boolean).join(' · ') || undefined,
    ip: input.ip,
  });
}
