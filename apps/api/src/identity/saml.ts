import { SAML, ValidateInResponseTo, type Profile } from '@node-saml/node-saml';
import { parseSamlMetadata } from '@oma/domain';
import { authCallbackRedirectUri } from './auth-urls';
import { assertPublicHttpsUrl, fetchWithTimeout } from './http-guard';
import type { SsoConfigRow } from './sso.service';

/**
 * SAML 2.0 sign-in (OMA-019/024), completing the batch-4 SSO work.
 *
 * Assertion signature/conditions/audience validation is delegated entirely to
 * @node-saml/node-saml (vetted library) — never hand-rolled XML signature
 * verification. Identity is taken only from the verified assertion profile.
 *
 * Replay / InResponseTo: the AuthnRequest ID is our single-use state row id,
 * echoed by the IdP as RelayState and consumed exactly once by the ACS
 * handler before validation, so a captured response cannot be replayed.
 */

export function samlSpUrls(env = process.env): {
  acsUrl: string;
  spEntityId: string;
  metadataUrl: string;
} {
  const acsUrl = authCallbackRedirectUri('sso', env);
  const origin = acsUrl.replace(/\/api\/v1\/auth\/sso\/callback$/, '');
  const metadataUrl = `${origin}/api/v1/auth/sso/metadata`;
  return { acsUrl, spEntityId: metadataUrl, metadataUrl };
}

/** True when a SAML config has everything needed to start/validate sign-in. */
export function isSamlConfigured(config: SsoConfigRow | null | undefined): boolean {
  return Boolean(
    config &&
    config.protocol === 'saml' &&
    config.entityId?.trim() &&
    config.idpEntryUrl?.trim() &&
    (config.certificate?.trim() || config.metadataUrl?.trim()),
  );
}

/**
 * Resolve the IdP signing certificate: the stored PEM when present, otherwise
 * read it from the IdP metadata URL (SSRF-guarded public HTTPS fetch).
 * Metadata parsing is extraction only; the certificate is then used by the
 * SAML library to verify assertion signatures.
 */
export async function resolveSamlCertificate(
  config: SsoConfigRow,
  fetchMetadata: (url: string) => Promise<string> = async (url) => {
    assertPublicHttpsUrl(url, 'saml_metadata_url');
    const res = await fetchWithTimeout(url);
    if (!res.ok) throw new Error(`SAML metadata fetch failed HTTP ${res.status}`);
    return (await res.text()).slice(0, 512_000);
  },
): Promise<string> {
  if (config.certificate?.trim()) return config.certificate.trim();
  if (!config.metadataUrl?.trim()) {
    throw new Error('SAML signing certificate is not configured');
  }
  const meta = parseSamlMetadata(await fetchMetadata(config.metadataUrl.trim()));
  if (meta.entityId && config.entityId && meta.entityId !== config.entityId) {
    throw new Error('SAML metadata entity ID does not match the configured entity ID');
  }
  if (!meta.certificate) {
    throw new Error('SAML metadata contains no signing certificate');
  }
  return meta.certificate;
}

function buildSamlClient(
  config: SsoConfigRow,
  certificate: string,
  opts: { requestId?: string; env?: NodeJS.ProcessEnv } = {},
): SAML {
  const { acsUrl, spEntityId } = samlSpUrls(opts.env);
  return new SAML({
    entryPoint: config.idpEntryUrl,
    issuer: spEntityId,
    callbackUrl: acsUrl,
    idpCert: certificate,
    idpIssuer: config.entityId ?? undefined,
    audience: spEntityId,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: 60_000,
    // InResponseTo/replay is enforced by our single-use RelayState state row
    // (consumed before validation); the library cache is per-instance and
    // cannot span the start/ACS requests.
    validateInResponseTo: ValidateInResponseTo.never,
    ...(opts.requestId ? { generateUniqueId: () => opts.requestId! } : {}),
  });
}

/** SP metadata XML for the IdP admin to import (entity ID, ACS, signed assertions). */
export function samlSpMetadataXml(env = process.env): string {
  const { acsUrl, spEntityId } = samlSpUrls(env);
  const client = new SAML({
    entryPoint: 'https://idp.invalid/sso',
    issuer: spEntityId,
    callbackUrl: acsUrl,
    idpCert: 'placeholder',
    audience: spEntityId,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: true,
  });
  return client.generateServiceProviderMetadata(null);
}

/** HTTP-Redirect binding AuthnRequest URL; RelayState carries our state id. */
export async function buildSamlAuthorizeUrl(
  config: SsoConfigRow,
  state: string,
  env = process.env,
): Promise<string> {
  const certificate = await resolveSamlCertificate(config);
  const client = buildSamlClient(config, certificate, { requestId: state, env });
  return client.getAuthorizeUrlAsync(state, undefined);
}

export type SamlIdentity = {
  nameId: string;
  email: string;
  name: string;
  groups: string[];
};

const GROUP_ATTRIBUTE_KEYS = [
  'groups',
  'Groups',
  'group',
  'memberOf',
  'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
  'http://schemas.xmlsoap.org/claims/Group',
];

function stringValues(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  }
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

export function identityFromSamlProfile(profile: Profile): SamlIdentity {
  const emailRaw =
    stringValues(profile.email)[0] ??
    stringValues(profile.mail)[0] ??
    stringValues(profile['urn:oid:0.9.2342.19200300.100.1.3'])[0] ??
    stringValues(
      profile['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'],
    )[0] ??
    (profile.nameID?.includes('@') ? profile.nameID : undefined);
  if (!emailRaw) {
    throw new Error('SAML assertion contains no email address (NameID or email attribute)');
  }
  const email = emailRaw.trim().toLowerCase();
  const given = stringValues(
    profile.givenName ?? profile['urn:oid:2.5.4.42'] ?? profile['givenname'],
  )[0];
  const surname = stringValues(profile.sn ?? profile['urn:oid:2.5.4.4'] ?? profile['surname'])[0];
  const display = stringValues(
    profile.displayName ?? profile['urn:oid:2.16.840.1.113730.3.1.241'] ?? profile['name'],
  )[0];
  const name =
    display ?? ([given, surname].filter(Boolean).join(' ') || email.split('@')[0] || 'SSO User');
  const groups = GROUP_ATTRIBUTE_KEYS.flatMap((key) => stringValues(profile[key]));
  return { nameId: profile.nameID, email, name, groups: [...new Set(groups)] };
}

/**
 * Validate a SAMLResponse POST body against the workspace config.
 * Throws on any signature/issuer/audience/conditions failure (library) or
 * identity extraction failure; callers map to a localized login error.
 */
export async function validateSamlResponse(
  config: SsoConfigRow,
  body: { SAMLResponse?: string; RelayState?: string },
  env = process.env,
): Promise<SamlIdentity> {
  if (!body.SAMLResponse) throw new Error('Missing SAMLResponse');
  const certificate = await resolveSamlCertificate(config);
  const client = buildSamlClient(config, certificate, { env });
  const { profile, loggedOut } = await client.validatePostResponseAsync({
    SAMLResponse: body.SAMLResponse,
    ...(body.RelayState ? { RelayState: body.RelayState } : {}),
  });
  if (loggedOut || !profile) throw new Error('SAML response carried no assertion profile');
  if (config.entityId && profile.issuer !== config.entityId) {
    throw new Error('SAML assertion issuer mismatch');
  }
  return identityFromSamlProfile(profile);
}
