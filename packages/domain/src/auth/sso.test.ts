import { describe, expect, it } from 'vitest';
import {
  SSO_ROLE_PROFILES,
  buildOidcAuthorizeUrl,
  dnsTxtMatches,
  emailDomain,
  normalizeSsoDomain,
  normalizeSsoProtocol,
  normalizeSsoRole,
  parseSamlMetadata,
  parseSsoRoleMapping,
  passwordLoginDecision,
  resolveSsoRole,
  shapeSsoConnectionTestResult,
  ssoDnsTxtRecordName,
  ssoDnsTxtValue,
  ssoTestResultFromOidcDiscovery,
  ssoTestResultFromSamlMetadata,
  validateOidcDiscovery,
} from './sso';

describe('domain normalization', () => {
  it('accepts emails, bare domains, URLs, ports, and trailing dots', () => {
    expect(normalizeSsoDomain('Admin@Example.COM')).toBe('example.com');
    expect(normalizeSsoDomain('  example.com. ')).toBe('example.com');
    expect(normalizeSsoDomain('https://login.example.co.uk/sso?x=1')).toBe('login.example.co.uk');
    expect(normalizeSsoDomain('example.com:8443')).toBe('example.com');
    expect(normalizeSsoDomain('mail.example.com')).toBe('mail.example.com');
    expect(normalizeSsoDomain('www.example.com')).toBe('www.example.com');
  });

  it('rejects non-domains', () => {
    for (const bad of [
      '',
      '   ',
      'localhost',
      'example',
      '-example.com',
      'example-.com',
      'exa mple.com',
      'example..com',
      'example.c',
      'example.123',
      'under_score.com',
      null,
      undefined,
      42,
      {},
    ]) {
      expect(normalizeSsoDomain(bad)).toBeNull();
    }
  });

  it('extracts email domains and rejects malformed emails', () => {
    expect(emailDomain('a.b+tag@Example.com')).toBe('example.com');
    expect(emailDomain('a@sub.example.com')).toBe('sub.example.com');
    expect(emailDomain('@example.com')).toBeNull();
    expect(emailDomain('a@')).toBeNull();
    expect(emailDomain('a b@example.com')).toBeNull();
    expect(emailDomain('not-an-email')).toBeNull();
    expect(emailDomain(null)).toBeNull();
  });
});

describe('DNS TXT verification', () => {
  it('builds the record name and value', () => {
    expect(ssoDnsTxtRecordName('Example.COM')).toBe('_oma-sso.example.com');
    expect(ssoDnsTxtRecordName('example.com.')).toBe('_oma-sso.example.com');
    expect(ssoDnsTxtValue('tok123')).toBe('oma-sso-verification=tok123');
  });

  it('matches exact records, joining split chunks', () => {
    expect(dnsTxtMatches([['oma-sso-verification=tok123']], 'tok123')).toBe(true);
    expect(dnsTxtMatches([['oma-sso-verification=tok', '123']], 'tok123')).toBe(true);
    expect(dnsTxtMatches([['v=spf1 -all'], ['"oma-sso-verification=tok123"']], 'tok123')).toBe(
      true,
    );
  });

  it('does not match substrings, wrong tokens, or empty input', () => {
    expect(dnsTxtMatches([['x oma-sso-verification=tok123']], 'tok123')).toBe(false);
    expect(dnsTxtMatches([['oma-sso-verification=tok1234']], 'tok123')).toBe(false);
    expect(dnsTxtMatches([['oma-sso-verification=other']], 'tok123')).toBe(false);
    expect(dnsTxtMatches([], 'tok123')).toBe(false);
    expect(dnsTxtMatches([['oma-sso-verification=']], '')).toBe(false);
  });
});

describe('password login enforcement', () => {
  const base = {
    enforced: true,
    domainVerified: true,
    email: 'user@example.com',
    configDomain: 'example.com',
  };

  it('blocks password login only when enforced, verified, and domain matches', () => {
    expect(passwordLoginDecision(base)).toEqual({ allowed: false, reason: 'sso_required' });
    expect(passwordLoginDecision({ ...base, email: 'USER@EXAMPLE.COM' })).toEqual({
      allowed: false,
      reason: 'sso_required',
    });
  });

  it('fails open when not enforced or domain unverified', () => {
    expect(passwordLoginDecision({ ...base, enforced: false })).toEqual({
      allowed: true,
      reason: 'not_enforced',
    });
    expect(passwordLoginDecision({ ...base, domainVerified: false })).toEqual({
      allowed: true,
      reason: 'domain_unverified',
    });
    expect(passwordLoginDecision({ ...base, configDomain: null })).toEqual({
      allowed: true,
      reason: 'domain_unverified',
    });
    expect(passwordLoginDecision({ ...base, configDomain: 'not a domain' })).toEqual({
      allowed: true,
      reason: 'domain_unverified',
    });
  });

  it('does not apply to other domains, including subdomains', () => {
    expect(passwordLoginDecision({ ...base, email: 'user@other.com' })).toEqual({
      allowed: true,
      reason: 'not_enforced',
    });
    expect(passwordLoginDecision({ ...base, email: 'user@mail.example.com' })).toEqual({
      allowed: true,
      reason: 'not_enforced',
    });
    expect(passwordLoginDecision({ ...base, email: 'garbage' })).toEqual({
      allowed: true,
      reason: 'not_enforced',
    });
  });

  it('never blocks the break-glass user or the workspace owner', () => {
    expect(passwordLoginDecision({ ...base, isBreakGlassUser: true })).toEqual({
      allowed: true,
      reason: 'break_glass',
    });
    expect(passwordLoginDecision({ ...base, isWorkspaceOwner: true })).toEqual({
      allowed: true,
      reason: 'owner',
    });
    expect(
      passwordLoginDecision({ ...base, isBreakGlassUser: true, isWorkspaceOwner: true }).allowed,
    ).toBe(true);
  });
});

describe('JIT role mapping', () => {
  it('maps display roles to capability profiles', () => {
    expect(SSO_ROLE_PROFILES).toEqual({
      Administrator: 'ADMIN',
      Writer: 'WRITER',
      Approver: 'APPROVER',
      Contributor: 'MEMBER',
      Guest: 'GUEST',
    });
    expect(normalizeSsoRole('administrator')).toBe('Administrator');
    expect(normalizeSsoRole('MEMBER')).toBe('Contributor');
    expect(normalizeSsoRole('SuperUser')).toBeNull();
    expect(normalizeSsoRole(null)).toBeNull();
  });

  const mapping = [
    { group: 'oma-admins', role: 'Administrator' as const },
    { group: 'oma-writers', role: 'Writer' as const },
    { group: 'oma-approvers', role: 'Approver' as const },
    { group: 'oma-guests', role: 'Guest' as const },
  ];

  it('picks the highest-privilege mapped role, case-insensitively', () => {
    expect(resolveSsoRole(['OMA-Writers', 'oma-approvers'], mapping, 'Guest')).toBe('Writer');
    expect(resolveSsoRole(['oma-approvers', 'oma-admins'], mapping)).toBe('Administrator');
    expect(resolveSsoRole(['oma-approvers'], mapping)).toBe('Approver');
  });

  it('mapped role beats the default even when lower; default beats Guest fallback', () => {
    expect(resolveSsoRole(['oma-guests'], mapping, 'Writer')).toBe('Guest');
    expect(resolveSsoRole(['unmapped'], mapping, 'Contributor')).toBe('Contributor');
    expect(resolveSsoRole([], mapping, 'writer')).toBe('Writer');
    expect(resolveSsoRole(null, null, null)).toBe('Guest');
    expect(resolveSsoRole(['unmapped'], mapping, 'bogus-role')).toBe('Guest');
    expect(resolveSsoRole(undefined, undefined)).toBe('Guest');
  });

  it('parses stored mapping JSON tolerantly', () => {
    expect(
      parseSsoRoleMapping('[{"group":" Admins ","role":"ADMIN"},{"group":"x","role":"nope"}]'),
    ).toEqual([{ group: 'Admins', role: 'Administrator' }]);
    expect(parseSsoRoleMapping({ Writers: 'Writer', bad: 'nope', '': 'Guest' })).toEqual([
      { group: 'Writers', role: 'Writer' },
    ]);
    expect(parseSsoRoleMapping([{ group: 'a', role: 'Guest' }])).toEqual([
      { group: 'a', role: 'Guest' },
    ]);
    // Duplicate groups keep the highest privilege.
    expect(
      parseSsoRoleMapping([
        { group: 'team', role: 'Guest' },
        { group: 'TEAM', role: 'Approver' },
      ]),
    ).toEqual([{ group: 'TEAM', role: 'Approver' }]);
    for (const bad of ['', 'not json', '42', null, undefined, 7]) {
      expect(parseSsoRoleMapping(bad)).toEqual([]);
    }
  });
});

describe('OIDC discovery validation', () => {
  const doc = {
    issuer: 'https://idp.example.com',
    authorization_endpoint: 'https://idp.example.com/oauth2/authorize',
    token_endpoint: 'https://idp.example.com/oauth2/token',
    userinfo_endpoint: 'https://idp.example.com/oauth2/userinfo',
    jwks_uri: 'https://idp.example.com/.well-known/jwks.json',
    response_types_supported: ['code'],
  };

  it('accepts a valid document and extracts endpoints', () => {
    const result = validateOidcDiscovery(doc, 'https://idp.example.com/');
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.endpoints).toEqual({
      authorization: doc.authorization_endpoint,
      token: doc.token_endpoint,
      userinfo: doc.userinfo_endpoint,
      jwks: doc.jwks_uri,
    });
  });

  it('allows http only on localhost and userinfo to be absent', () => {
    const local = {
      ...doc,
      issuer: 'http://localhost:8080',
      authorization_endpoint: 'http://localhost:8080/authorize',
      token_endpoint: 'http://127.0.0.1:8080/token',
      jwks_uri: 'http://localhost:8080/jwks',
    };
    delete (local as Record<string, unknown>).userinfo_endpoint;
    const result = validateOidcDiscovery(local);
    expect(result.ok).toBe(true);
    expect(result.endpoints.userinfo).toBeNull();
  });

  it('reports issuer problems', () => {
    expect(validateOidcDiscovery(doc, 'https://other.example.com').errors).toEqual([
      'issuer_mismatch',
    ]);
    expect(validateOidcDiscovery({ ...doc, issuer: undefined }).errors).toContain('issuer_missing');
    expect(validateOidcDiscovery({ ...doc, issuer: 'http://idp.example.com' }).errors).toContain(
      'issuer_not_https',
    );
  });

  it('reports missing/insecure endpoints and unsupported flows', () => {
    const result = validateOidcDiscovery({
      issuer: 'https://idp.example.com',
      authorization_endpoint: 'http://idp.example.com/authorize',
      userinfo_endpoint: 'ftp://idp.example.com/userinfo',
      response_types_supported: ['id_token'],
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        'authorization_endpoint_not_https',
        'token_endpoint_missing',
        'userinfo_endpoint_not_https',
        'jwks_uri_missing',
        'code_flow_not_supported',
      ]),
    );
    expect(validateOidcDiscovery(null).errors).toEqual(['discovery_not_object']);
    expect(validateOidcDiscovery('nope').ok).toBe(false);
    expect(
      validateOidcDiscovery({ ...doc, token_endpoint: 'https://user:pass@idp.example.com/token' })
        .errors,
    ).toContain('token_endpoint_not_https');
  });
});

describe('OIDC authorize URL', () => {
  const params = {
    authorizationEndpoint: 'https://idp.example.com/oauth2/authorize?tenant=acme',
    clientId: 'oma-client',
    redirectUri: 'https://app.example.com/auth/sso/callback',
    state: 'state-123',
    nonce: 'nonce-456',
    codeChallenge: 'challenge-789',
    loginHint: 'user@example.com',
  };

  it('builds a code + PKCE S256 URL preserving existing query params', () => {
    const url = new URL(buildOidcAuthorizeUrl(params));
    expect(url.origin + url.pathname).toBe('https://idp.example.com/oauth2/authorize');
    expect(url.searchParams.get('tenant')).toBe('acme');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('oma-client');
    expect(url.searchParams.get('redirect_uri')).toBe(params.redirectUri);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('nonce')).toBe('nonce-456');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-789');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('login_hint')).toBe('user@example.com');
  });

  it('omits empty optional params and throws on missing required ones', () => {
    const url = new URL(buildOidcAuthorizeUrl({ ...params, loginHint: '  ' }));
    expect(url.searchParams.has('login_hint')).toBe(false);
    expect(() => buildOidcAuthorizeUrl({ ...params, state: '' })).toThrow(TypeError);
    expect(() => buildOidcAuthorizeUrl({ ...params, codeChallenge: ' ' })).toThrow(TypeError);
    expect(() => buildOidcAuthorizeUrl({ ...params, authorizationEndpoint: 'not a url' })).toThrow(
      TypeError,
    );
  });
});

describe('SAML metadata extraction', () => {
  const metadata = `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata"
    entityID="https://idp.example.com/saml/metadata">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
      <ds:X509Data><ds:X509Certificate>
        MIIDpDCCAoygAwIBAgIGAXample
      </ds:X509Certificate></ds:X509Data>
    </ds:KeyInfo></md:KeyDescriptor>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
        Location="https://idp.example.com/saml/post"/>
    <md:SingleSignOnService Location="https://idp.example.com/saml/redirect?a=1&amp;b=2"
        Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;

  it('extracts entityID, prefers HTTP-Redirect, detects the certificate', () => {
    expect(parseSamlMetadata(metadata)).toEqual({
      entityId: 'https://idp.example.com/saml/metadata',
      ssoUrl: 'https://idp.example.com/saml/redirect?a=1&b=2',
      certificatePresent: true,
      certificate: 'MIIDpDCCAoygAwIBAgIGAXample',
      errors: [],
    });
  });

  it('falls back to HTTP-POST and works without namespaces', () => {
    const xml = `<EntityDescriptor entityID='urn:idp'><IDPSSODescriptor>
      <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
        Location="https://idp.example.com/post"/>
      <X509Certificate>QUJD</X509Certificate>
    </IDPSSODescriptor></EntityDescriptor>`;
    const parsed = parseSamlMetadata(xml);
    expect(parsed.entityId).toBe('urn:idp');
    expect(parsed.ssoUrl).toBe('https://idp.example.com/post');
    expect(parsed.errors).toEqual([]);
  });

  it('reports missing pieces and withholds non-https SSO URLs', () => {
    expect(parseSamlMetadata('')).toEqual({
      entityId: null,
      ssoUrl: null,
      certificatePresent: false,
      certificate: null,
      errors: ['metadata_empty'],
    });
    const parsed = parseSamlMetadata(
      `<EntityDescriptor><SingleSignOnService
         Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
         Location="http://idp.example.com/sso"/></EntityDescriptor>`,
    );
    expect(parsed.entityId).toBeNull();
    expect(parsed.ssoUrl).toBeNull();
    expect(parsed.certificatePresent).toBe(false);
    expect(parsed.errors).toEqual(
      expect.arrayContaining(['entity_id_missing', 'sso_url_not_https', 'certificate_missing']),
    );
    expect(parseSamlMetadata('<EntityDescriptor entityID="x"/>').errors).toContain(
      'sso_url_missing',
    );
    expect(
      parseSamlMetadata(
        `<EntityDescriptor entityID="x"><SingleSignOnService Binding="urn:x:HTTP-Redirect"
           Location="http://localhost:8080/sso"/><X509Certificate>  </X509Certificate></EntityDescriptor>`,
      ),
    ).toMatchObject({ ssoUrl: 'http://localhost:8080/sso', certificatePresent: false });
  });
});

describe('connection test shaping', () => {
  const now = new Date('2026-12-14T12:00:00.000Z');

  it('shapes success and failure results', () => {
    expect(shapeSsoConnectionTestResult({ protocol: 'oidc', now })).toEqual({
      ok: true,
      protocol: 'oidc',
      message: 'Connection test succeeded.',
      errors: [],
      testedAt: now.toISOString(),
    });
    expect(
      shapeSsoConnectionTestResult({ protocol: 'SAML', errors: ['certificate_missing'], now }),
    ).toMatchObject({
      ok: false,
      protocol: 'saml',
      message: 'Connection test failed: certificate_missing',
    });
    expect(normalizeSsoProtocol('kerberos')).toBeNull();
  });

  it('derives results from discovery and metadata validation', () => {
    const good = validateOidcDiscovery({
      issuer: 'https://idp.example.com',
      authorization_endpoint: 'https://idp.example.com/authorize',
      token_endpoint: 'https://idp.example.com/token',
      jwks_uri: 'https://idp.example.com/jwks',
    });
    expect(ssoTestResultFromOidcDiscovery(good, now)).toMatchObject({
      ok: true,
      protocol: 'oidc',
      errors: [],
    });
    const bad = parseSamlMetadata('<EntityDescriptor/>');
    const result = ssoTestResultFromSamlMetadata(bad, now);
    expect(result.ok).toBe(false);
    expect(result.protocol).toBe('saml');
    expect(result.errors).toContain('entity_id_missing');
  });
});
