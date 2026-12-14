/**
 * Workspace SSO (single sign-on) domain logic — pure and provider-neutral.
 *
 * Everything here is deterministic string/decision logic with no I/O: callers
 * (API services) own DNS lookups, HTTP fetches of discovery/metadata documents,
 * token exchange, and persistence. Keeping the rules here means the enforcement
 * matrix, JIT role mapping, and document validation are unit-tested once and
 * shared by every protocol adapter (OIDC today, SAML metadata import).
 *
 * Security notes:
 * - Password login is only ever blocked when SSO is enforced AND the workspace
 *   domain is DNS-verified AND the signing-in email is on that domain. The
 *   workspace owner and a designated break-glass user are never blocked, so a
 *   misconfigured IdP cannot lock a workspace out of itself.
 * - `parseSamlMetadata` is extraction only. It does NOT verify XML signatures
 *   and must never be used to validate a SAML assertion; assertion validation
 *   requires a vetted SAML library (signature, conditions, audience, replay).
 */

export const SSO_PROTOCOLS = ['oidc', 'saml'] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];

export function normalizeSsoProtocol(value: unknown): SsoProtocol | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return (SSO_PROTOCOLS as readonly string[]).includes(v) ? (v as SsoProtocol) : null;
}

/* ------------------------------------------------------------------ domains */

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Normalize user input that may be an email address or a bare domain
 * ("Admin@Example.COM", "example.com.", "https://example.com/login") to a
 * lowercase registrable-looking domain, or null when it cannot be one.
 * Subdomains are preserved ("mail.example.com"); `www.` is NOT stripped,
 * because domain verification must match exactly what the admin controls.
 * Non-ASCII (IDN) input is rejected — callers should pass punycode.
 */
export function normalizeSsoDomain(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let v = input.trim().toLowerCase();
  if (!v) return null;
  // Accept a pasted URL: keep only the host part.
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  v = v.split(/[/?#]/)[0] ?? '';
  // Accept an email address: keep only the part after the last '@'.
  const at = v.lastIndexOf('@');
  if (at >= 0) v = v.slice(at + 1);
  // Strip a port and a trailing root dot.
  v = v.replace(/:\d+$/, '').replace(/\.$/, '');
  if (!v || v.length > 253 || v.includes('..')) return null;
  const labels = v.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return null;
  const tld = labels[labels.length - 1]!;
  if (!/^[a-z]{2,}$/.test(tld)) return null;
  return v;
}

/** Domain part of an email address, normalized; null for malformed emails. */
export function emailDomain(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const v = email.trim();
  const at = v.lastIndexOf('@');
  if (at <= 0 || at === v.length - 1) return null;
  const local = v.slice(0, at);
  if (/\s/.test(local)) return null;
  return normalizeSsoDomain(v.slice(at + 1));
}

/* --------------------------------------------------------- DNS verification */

export const SSO_DNS_TXT_PREFIX = '_oma-sso';
export const SSO_DNS_TXT_VALUE_PREFIX = 'oma-sso-verification=';

/** TXT record the admin publishes to prove control of the domain. */
export function ssoDnsTxtRecordName(domain: string): string {
  const normalized = normalizeSsoDomain(domain) ?? domain.trim().toLowerCase().replace(/\.$/, '');
  return `${SSO_DNS_TXT_PREFIX}.${normalized}`;
}

/** Exact TXT value for a verification token. */
export function ssoDnsTxtValue(token: string): string {
  return `${SSO_DNS_TXT_VALUE_PREFIX}${token.trim()}`;
}

/**
 * Does a DNS TXT answer prove domain control for `token`?
 * `records` is the shape of Node's `dns.resolveTxt`: one string[] of chunks
 * per record. Chunks are joined before comparison (long values are split),
 * surrounding quotes from some resolvers are tolerated, and the comparison is
 * exact otherwise — a record merely containing the token does not match.
 */
export function dnsTxtMatches(records: readonly (readonly string[])[], token: string): boolean {
  const expected = ssoDnsTxtValue(token ?? '');
  if (!token?.trim()) return false;
  for (const record of records ?? []) {
    const joined = (record ?? [])
      .join('')
      .trim()
      .replace(/^"+|"+$/g, '');
    if (joined === expected) return true;
  }
  return false;
}

/* -------------------------------------------------------------- enforcement */

export type PasswordLoginReason =
  'not_enforced' | 'domain_unverified' | 'break_glass' | 'owner' | 'sso_required';

export type PasswordLoginDecision = { allowed: boolean; reason: PasswordLoginReason };

export type PasswordLoginInput = {
  /** Workspace admin turned on "require SSO for this domain". */
  enforced: boolean;
  /** The config domain passed DNS TXT verification. */
  domainVerified: boolean;
  /** Email attempting password login. */
  email: string;
  /** Domain on the workspace SSO config (any case; normalized internally). */
  configDomain: string | null | undefined;
  /** This user is the config's designated break-glass account. */
  isBreakGlassUser?: boolean;
  /** This user owns the workspace — never locked out. */
  isWorkspaceOwner?: boolean;
};

/**
 * Decide whether password login may proceed for a workspace with SSO config.
 * Enforcement fails open in every ambiguous state (not enforced, domain not
 * yet verified, email on a different domain, unusable config domain): only an
 * enforced + verified + domain-matching login is blocked, and even then the
 * break-glass user and the workspace owner always get in with a password.
 * A domain mismatch reports `not_enforced` — enforcement simply does not
 * apply to that user.
 */
export function passwordLoginDecision(input: PasswordLoginInput): PasswordLoginDecision {
  if (!input.enforced) return { allowed: true, reason: 'not_enforced' };
  const configDomain = normalizeSsoDomain(input.configDomain ?? '');
  if (!input.domainVerified || !configDomain) {
    return { allowed: true, reason: 'domain_unverified' };
  }
  if (emailDomain(input.email) !== configDomain) {
    return { allowed: true, reason: 'not_enforced' };
  }
  if (input.isBreakGlassUser) return { allowed: true, reason: 'break_glass' };
  if (input.isWorkspaceOwner) return { allowed: true, reason: 'owner' };
  return { allowed: false, reason: 'sso_required' };
}

/* ------------------------------------------------------------ JIT role map */

export const SSO_ROLE_NAMES = [
  'Administrator',
  'Writer',
  'Approver',
  'Contributor',
  'Guest',
] as const;
export type SsoRoleName = (typeof SSO_ROLE_NAMES)[number];

/** Capability profile each display role provisions (see authz/capabilities). */
export type SsoRoleProfile = 'ADMIN' | 'WRITER' | 'APPROVER' | 'MEMBER' | 'GUEST';

export const SSO_ROLE_PROFILES: Record<SsoRoleName, SsoRoleProfile> = {
  Administrator: 'ADMIN',
  Writer: 'WRITER',
  Approver: 'APPROVER',
  Contributor: 'MEMBER',
  Guest: 'GUEST',
};

/** Higher wins when several IdP groups map to different roles. */
export const SSO_ROLE_PRIVILEGE: Record<SsoRoleName, number> = {
  Administrator: 5,
  Writer: 4,
  Approver: 3,
  Contributor: 2,
  Guest: 1,
};

export type SsoRoleMappingEntry = { group: string; role: SsoRoleName };

/**
 * Normalize a role value from config/IdP data to a display role name.
 * Accepts display names in any case ("administrator") and capability profile
 * names ("ADMIN", "MEMBER"); returns null for anything unrecognized so bad
 * config can never silently grant a role.
 */
export function normalizeSsoRole(value: unknown): SsoRoleName | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  for (const role of SSO_ROLE_NAMES) {
    if (role.toLowerCase() === v) return role;
    if (SSO_ROLE_PROFILES[role].toLowerCase() === v) return role;
  }
  return null;
}

export function isSsoRoleName(value: unknown): value is SsoRoleName {
  return typeof value === 'string' && (SSO_ROLE_NAMES as readonly string[]).includes(value);
}

/**
 * Parse the stored role-mapping JSON tolerantly: a JSON string or an already
 * parsed value, either a list of {group, role} entries or a {group: role}
 * object. Invalid entries are dropped, roles normalized, and duplicate groups
 * (case-insensitive) keep the highest-privilege role. Never throws.
 */
export function parseSsoRoleMapping(json: unknown): SsoRoleMappingEntry[] {
  let value: unknown = json;
  if (typeof json === 'string') {
    if (!json.trim()) return [];
    try {
      value = JSON.parse(json);
    } catch {
      return [];
    }
  }
  const raw: Array<{ group: unknown; role: unknown }> = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry && typeof entry === 'object') {
        const e = entry as Record<string, unknown>;
        raw.push({ group: e.group ?? e.groupName ?? e.name, role: e.role });
      }
    }
  } else if (value && typeof value === 'object') {
    for (const [group, role] of Object.entries(value as Record<string, unknown>)) {
      raw.push({ group, role });
    }
  }
  const byGroup = new Map<string, SsoRoleMappingEntry>();
  for (const { group, role } of raw) {
    if (typeof group !== 'string' || !group.trim()) continue;
    const normalizedRole = normalizeSsoRole(role);
    if (!normalizedRole) continue;
    const key = group.trim().toLowerCase();
    const existing = byGroup.get(key);
    if (!existing || SSO_ROLE_PRIVILEGE[normalizedRole] > SSO_ROLE_PRIVILEGE[existing.role]) {
      byGroup.set(key, { group: group.trim(), role: normalizedRole });
    }
  }
  return [...byGroup.values()];
}

/**
 * Resolve the workspace role for a just-in-time provisioned SSO user.
 * The highest-privilege role among mappings whose group the IdP asserted
 * (case-insensitive) wins; with no mapped group the configured default role
 * applies; with neither, least privilege: Guest. A mapped role always beats
 * the default, even when it is lower — the mapping is the admin's intent for
 * that group.
 */
export function resolveSsoRole(
  groups: readonly string[] | null | undefined,
  mapping: readonly SsoRoleMappingEntry[] | null | undefined,
  defaultRole?: SsoRoleName | string | null,
): SsoRoleName {
  const asserted = new Set(
    (groups ?? [])
      .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
      .map((g) => g.trim().toLowerCase()),
  );
  let best: SsoRoleName | null = null;
  for (const entry of mapping ?? []) {
    if (!entry || typeof entry.group !== 'string') continue;
    if (!asserted.has(entry.group.trim().toLowerCase())) continue;
    const role = normalizeSsoRole(entry.role);
    if (!role) continue;
    if (!best || SSO_ROLE_PRIVILEGE[role] > SSO_ROLE_PRIVILEGE[best]) best = role;
  }
  if (best) return best;
  return normalizeSsoRole(defaultRole) ?? 'Guest';
}

/* --------------------------------------------------------------------- OIDC */

export type OidcEndpoints = {
  authorization: string | null;
  token: string | null;
  userinfo: string | null;
  jwks: string | null;
};

export type OidcDiscoveryValidation = {
  ok: boolean;
  /** Machine-readable error codes, e.g. 'issuer_mismatch'. */
  errors: string[];
  endpoints: OidcEndpoints;
};

function isLocalhost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

/** https URL, or http on localhost for development IdPs. No embedded credentials. */
function secureUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return value.trim();
  if (url.protocol === 'http:' && isLocalhost(url.hostname)) return value.trim();
  return null;
}

function sameIssuer(a: string, b: string): boolean {
  return a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');
}

/**
 * Validate an OIDC discovery document (`.well-known/openid-configuration`)
 * before trusting its endpoints. Requires an https issuer (http allowed only
 * on localhost), an exact issuer match when `expectedIssuer` is given
 * (trailing slash ignored), https authorization/token/jwks endpoints, and —
 * when present — an https userinfo endpoint and `code` in
 * response_types_supported. Userinfo is optional per OIDC Discovery
 * (RECOMMENDED, not REQUIRED); id_token claims may be enough.
 * Extracted endpoints are returned even when invalid so callers can show what
 * the IdP advertised, but they must only be used when `ok` is true.
 */
export function validateOidcDiscovery(
  doc: unknown,
  expectedIssuer?: string | null,
): OidcDiscoveryValidation {
  const endpoints: OidcEndpoints = {
    authorization: null,
    token: null,
    userinfo: null,
    jwks: null,
  };
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['discovery_not_object'], endpoints };
  }
  const d = doc as Record<string, unknown>;
  const errors: string[] = [];

  const issuer = typeof d.issuer === 'string' ? d.issuer.trim() : '';
  if (!issuer) errors.push('issuer_missing');
  else if (!secureUrl(issuer)) errors.push('issuer_not_https');
  else if (expectedIssuer && !sameIssuer(issuer, expectedIssuer)) {
    errors.push('issuer_mismatch');
  }

  const fields: Array<[keyof OidcEndpoints, string, boolean]> = [
    ['authorization', 'authorization_endpoint', true],
    ['token', 'token_endpoint', true],
    ['userinfo', 'userinfo_endpoint', false],
    ['jwks', 'jwks_uri', true],
  ];
  for (const [key, field, required] of fields) {
    const raw = d[field];
    if (typeof raw !== 'string' || !raw.trim()) {
      if (required) errors.push(`${field}_missing`);
      continue;
    }
    endpoints[key] = raw.trim();
    if (!secureUrl(raw)) errors.push(`${field}_not_https`);
  }

  const responseTypes = d.response_types_supported;
  if (Array.isArray(responseTypes) && !responseTypes.includes('code')) {
    errors.push('code_flow_not_supported');
  }

  return { ok: errors.length === 0, errors, endpoints };
}

export type OidcAuthorizeUrlParams = {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  /** PKCE code challenge (base64url SHA-256 of the verifier). */
  codeChallenge: string;
  codeChallengeMethod?: 'S256';
  /** Defaults to 'openid email profile'. */
  scope?: string;
  /** Email/domain hint so the IdP can pre-select the account. */
  loginHint?: string | null;
  prompt?: string | null;
};

/**
 * Build the authorization-code + PKCE redirect URL. Throws TypeError on a
 * missing required parameter — that is a programmer error, not user input,
 * and silently redirecting without state/nonce/PKCE would be a security bug.
 */
export function buildOidcAuthorizeUrl(params: OidcAuthorizeUrlParams): string {
  const required: Array<[string, string]> = [
    ['authorizationEndpoint', params.authorizationEndpoint],
    ['clientId', params.clientId],
    ['redirectUri', params.redirectUri],
    ['state', params.state],
    ['nonce', params.nonce],
    ['codeChallenge', params.codeChallenge],
  ];
  for (const [name, value] of required) {
    if (!value?.trim()) throw new TypeError(`buildOidcAuthorizeUrl: ${name} is required`);
  }
  let url: URL;
  try {
    url = new URL(params.authorizationEndpoint);
  } catch {
    throw new TypeError('buildOidcAuthorizeUrl: authorizationEndpoint is not a valid URL');
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', params.scope?.trim() || 'openid email profile');
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', params.nonce);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', params.codeChallengeMethod ?? 'S256');
  if (params.loginHint?.trim()) url.searchParams.set('login_hint', params.loginHint.trim());
  if (params.prompt?.trim()) url.searchParams.set('prompt', params.prompt.trim());
  return url.toString();
}

/* --------------------------------------------------------------------- SAML */

export type SamlMetadata = {
  entityId: string | null;
  /** SingleSignOnService location (HTTP-Redirect preferred); null when absent or not https. */
  ssoUrl: string | null;
  certificatePresent: boolean;
  /** Base64 DER signing certificate body (whitespace stripped), null when absent. */
  certificate: string | null;
  /** Machine-readable error codes, e.g. 'certificate_missing'. */
  errors: string[];
};

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function xmlAttr(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const raw = match?.[1] ?? match?.[2];
  return raw === undefined ? null : decodeXmlEntities(raw).trim();
}

/**
 * Extract entityID, SSO endpoint, and signing-certificate presence from SAML
 * IdP metadata XML (namespace-agnostic, attribute order independent).
 * EXTRACTION ONLY: no XML signature verification is performed and the result
 * must never be treated as proof of authenticity — validating SAML assertions
 * requires a vetted SAML library. For federation metadata wrapping several
 * EntityDescriptors, the first entityID / SSO service in document order wins.
 * A non-https SSO URL (outside localhost) is withheld (null) and reported.
 */
export function parseSamlMetadata(xml: unknown): SamlMetadata {
  const errors: string[] = [];
  if (typeof xml !== 'string' || !xml.trim()) {
    return {
      entityId: null,
      ssoUrl: null,
      certificatePresent: false,
      certificate: null,
      errors: ['metadata_empty'],
    };
  }

  const entityTag = /<(?:[A-Za-z0-9_.-]+:)?EntityDescriptor\b[^>]*>/.exec(xml)?.[0];
  const entityId = (entityTag && xmlAttr(entityTag, 'entityID')) || null;
  if (!entityId) errors.push('entity_id_missing');

  const services: Array<{ binding: string; location: string | null }> = [];
  const serviceRe = /<(?:[A-Za-z0-9_.-]+:)?SingleSignOnService\b[^>]*\/?>/g;
  for (const match of xml.matchAll(serviceRe)) {
    services.push({
      binding: xmlAttr(match[0], 'Binding') ?? '',
      location: xmlAttr(match[0], 'Location'),
    });
  }
  const preferred =
    services.find((s) => s.binding.endsWith(':HTTP-Redirect')) ??
    services.find((s) => s.binding.endsWith(':HTTP-POST')) ??
    services[0];
  let ssoUrl: string | null = null;
  if (!preferred?.location) {
    errors.push('sso_url_missing');
  } else if (!secureUrl(preferred.location)) {
    errors.push('sso_url_not_https');
  } else {
    ssoUrl = preferred.location;
  }

  const cert =
    /<(?:[A-Za-z0-9_.-]+:)?X509Certificate\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?X509Certificate\s*>/.exec(
      xml,
    )?.[1];
  const certificate = cert ? cert.replace(/\s+/g, '') : '';
  const certificatePresent = certificate.length > 0;
  if (!certificatePresent) errors.push('certificate_missing');

  return {
    entityId,
    ssoUrl,
    certificatePresent,
    certificate: certificatePresent ? certificate : null,
    errors,
  };
}

/* ---------------------------------------------------------- connection test */

export type SsoConnectionTestResult = {
  ok: boolean;
  protocol: SsoProtocol | null;
  message: string;
  errors: string[];
  /** ISO timestamp, persisted as lastTestAt by the caller. */
  testedAt: string;
};

/**
 * Shape a connection-test outcome for storage/display (lastTestOk /
 * lastTestMessage / lastTestAt). `ok` defaults to "no errors"; an explicit
 * message wins over the generated one.
 */
export function shapeSsoConnectionTestResult(input: {
  protocol?: SsoProtocol | string | null;
  ok?: boolean;
  errors?: readonly string[] | null;
  message?: string | null;
  now?: Date;
}): SsoConnectionTestResult {
  const errors = [...(input.errors ?? [])].filter(Boolean);
  const ok = input.ok ?? errors.length === 0;
  const message =
    input.message?.trim() ||
    (ok
      ? 'Connection test succeeded.'
      : `Connection test failed${errors.length ? `: ${errors.join(', ')}` : '.'}`);
  return {
    ok,
    protocol: normalizeSsoProtocol(input.protocol),
    message,
    errors,
    testedAt: (input.now ?? new Date()).toISOString(),
  };
}

export function ssoTestResultFromOidcDiscovery(
  validation: OidcDiscoveryValidation,
  now?: Date,
): SsoConnectionTestResult {
  return shapeSsoConnectionTestResult({
    protocol: 'oidc',
    ok: validation.ok,
    errors: validation.errors,
    message: validation.ok ? 'OIDC discovery document is valid.' : null,
    now,
  });
}

export function ssoTestResultFromSamlMetadata(
  metadata: SamlMetadata,
  now?: Date,
): SsoConnectionTestResult {
  const ok = metadata.errors.length === 0;
  return shapeSsoConnectionTestResult({
    protocol: 'saml',
    ok,
    errors: metadata.errors,
    message: ok ? 'SAML metadata is valid.' : null,
    now,
  });
}
