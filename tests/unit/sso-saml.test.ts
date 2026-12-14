import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error direct source import for unit test
import {
  buildSamlAuthorizeUrl,
  isSamlConfigured,
  samlSpMetadataXml,
  validateSamlResponse,
} from '../../apps/api/src/identity/saml';

// xml-crypto is a transitive dependency of @node-saml/node-saml; resolve it
// through that package to sign test assertions like a real IdP would.
const requireFromHere = createRequire(import.meta.url);
const apiDir = path.resolve(__dirname, '../../apps/api');
const nodeSamlEntry = requireFromHere.resolve('@node-saml/node-saml', { paths: [apiDir] });
const { SignedXml } = requireFromHere(
  requireFromHere.resolve('xml-crypto', { paths: [path.dirname(nodeSamlEntry)] }),
) as typeof import('xml-crypto');

// TEST-ONLY self-signed IdP fixture (CN=oma-saml-test-idp). Never a real credential.
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDGTCCAgGgAwIBAgIUGEvOiRoGDB5fV58rxvRvskoMsPAwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRb21hLXNhbWwtdGVzdC1pZHAwHhcNMjYxMjE0MTQzMzU3
WhcNMzYxMjExMTQzMzU3WjAcMRowGAYDVQQDDBFvbWEtc2FtbC10ZXN0LWlkcDCC
ASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAKu6Zo6F7zPjId18gnvFQtnp
fVwy6TrrTl7KBpIAlBdK0vJUVOlFpdkZ/fBsSQ9YaafOPTfNlIAnC5xrDcVHtTzO
DxJDyAtPfReU09M8Nh5SZv8A3FuoSThPPxqZ9umrWkuA7JckJpXhwlmP2XEaCyS4
3f6aLv7Cj6WrSBQ+S8OYmKxdwYLnMGDCceUxAoVqQJ+jFhMgEV+eZk/W5R68q1g0
vinRGKKv5Y+mCDkOw10WCWJfqIdie4Ig93l3Jx8RcZUM3utduvDPylBnrmHvXrpU
cT+EMHShAalWcQNpN5Kw/ZDFSOOkKGBd6TArhsoEZ6yJ7CiY41UTxZMvuTDmXKUC
AwEAAaNTMFEwHQYDVR0OBBYEFFQ4SQu+lF2P4g4cNQ+K0wQxqA8nMB8GA1UdIwQY
MBaAFFQ4SQu+lF2P4g4cNQ+K0wQxqA8nMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZI
hvcNAQELBQADggEBACliY/uYm4kbpAj0JD/pQwaFwFJvkEb5nKOCPgbYwSLQYUI4
qUVKwNM0PF2BXoD74/VNLmA4xIeGxbUbeB7fZ+RJKOAmTmAov0FlzdvnMhF3mdfn
H2+g6VV1H5itjH7v/pOrwrWdI1cFrNKF1xRFdD8h3VstBZSrAfe97QzE7zIr3hxV
VEDmPzUDWu24CsYySEkqZJnK7ceUEELhLgAff1KyQh7PTQirCeE4zTjYqOKYTt9E
m7TULOPVrloKkjSbBDRJE2Jl4gOmmYLFYAOKg+6o++uu8nRvzDE7SWLarFDv1e3U
39lwqkXZEme7gaRq9CevfyiuaqodZNCH7Ae/agE=
-----END CERTIFICATE-----`;
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCrumaOhe8z4yHd
fIJ7xULZ6X1cMuk6605eygaSAJQXStLyVFTpRaXZGf3wbEkPWGmnzj03zZSAJwuc
aw3FR7U8zg8SQ8gLT30XlNPTPDYeUmb/ANxbqEk4Tz8amfbpq1pLgOyXJCaV4cJZ
j9lxGgskuN3+mi7+wo+lq0gUPkvDmJisXcGC5zBgwnHlMQKFakCfoxYTIBFfnmZP
1uUevKtYNL4p0Riir+WPpgg5DsNdFgliX6iHYnuCIPd5dycfEXGVDN7rXbrwz8pQ
Z65h7166VHE/hDB0oQGpVnEDaTeSsP2QxUjjpChgXekwK4bKBGesiewomONVE8WT
L7kw5lylAgMBAAECggEAHHx26zDx8T493Z78CRp7gKjP6/WhBS5HyYcDKIBykFuP
2vVcwXZVcMo0OsfHpcVBf33BX2qZddmkPi3u8pj2yi+XRe0a969XnYwJSEq+YnDC
V44Vv5mOjcntepTsJa5QM+KevGKZiPbSVad8RxvuGckVwBhk78sn53AebIc566e0
NR61nINKtwdcZeIasy1ksrPadI8+yVpTOsIuo9/vFd87AnFafBIo1ROno92ilVfJ
xDK2yZsbes7qyL8SVxrRuunG470voOM1NEo/27TyuHwvJyWV6WduLdtBG3meq9qt
+WT4xJ7UM8YBWmkf/yiwskjyJ+cy9LjGK0Wp+b9GSQKBgQDrGSohMWIKUJjesUNn
3ftWDHIZIIiE3qf2JMVYrYAq62z+97Sh6zO6qpi0LxTXdssvLmVkrN/7JPA1wa5w
tWp9G8+btBNoHM80zCnSGgL+eRMa5aZ+yFDsJCfn9Y+eHCJWalH6/9jS2iqGyoEc
qQ6hDIPnba1rnZ3SPBwHdSMEDQKBgQC6/u5ykIyvRxfQvZ8FdPMFBHsz72D5KNAK
Zu43eP/ppj+a2EQD0HjqDf8/RNKvbAtN95CUlN+3LkFQngID8odx/hrVaN6d0/D+
LWD2MOjN4sULvfhlgBS6fkQZwlrCO1ewcbTRXS2Ha7c5A0yBhHEJiE0Tt2KUGaPi
WVLna34c+QKBgDZ55EtAuCkPt/ySMr5Ur7Kmu6Ga6kdvmJfuuVPtEC/h0aXbHB4Q
9DGi6jOGXVv4COjr5U7IyDXXv1mVgahYQU6wLRE1TvHnCxR+4onuwRbaU1T+NfBW
1nmBf0W+nwLSHhrMFCcHNeTV7NjC/9v2SI+E6OOthGvVYAahKxWHTQ/ZAoGBAJhC
if+o6ZSy65ZhQAGed17HhlYEfU6Dx9ogc6mhkac7YiEAJWmBr2LNIN/wdyi1bgL/
KK+DBSJPvIkbD4MNUPIluM26RUH32AvvATuVGYrDMjTca0yiXL55n5Pl6CatUTpv
a47qMu9Iavk2UW5IXA4p+LCsKs1yjzn4B4Q9x4NpAoGAIMdbhob8Ldeawt3q0JJi
FgGU43RGnuSqB9cZi4wjCOUXxTsWFHqxMeBs8SvCtzbaz0E0eUaNk2J7pqhgrDHe
cQktxquJ3t6N8Mvb5k1LL6kajVWC0qkPlF8jIjzdQnqufDACwYm4rjOVbuaDAtFZ
bLo6YCIAz/4bOC9n3Q3cOy4=
-----END PRIVATE KEY-----`;

const IDP_ISSUER = 'https://idp.company.com/saml';
const SP_ENTITY = 'https://app.example.com/api/v1/auth/sso/metadata';
const ACS = 'https://app.example.com/api/v1/auth/sso/callback';
const env = { WEB_BASE_URL: 'https://app.example.com' } as NodeJS.ProcessEnv;

const config = {
  id: 'cfg-1',
  domain: 'company.com',
  tenantId: 'tenant-1',
  idpEntryUrl: 'https://idp.company.com/saml/sso',
  idpIssuer: null,
  clientId: null,
  clientSecret: null,
  tokenEndpoint: null,
  userInfoUrl: null,
  enabled: true,
  protocol: 'saml',
  metadataUrl: null,
  entityId: IDP_ISSUER,
  certificate: TEST_CERT,
  oidcIssuer: null,
  authorizationEndpoint: null,
  jwksUri: null,
  domainVerifiedAt: new Date(),
  dnsToken: 'tok',
  enforceSso: false,
  jitEnabled: true,
  roleMappingJson: '[]',
  defaultRole: 'Guest',
  breakGlassUserId: null,
  lastTestAt: null,
  lastTestOk: null,
  lastTestMessage: null,
};

const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');

function signedResponse(
  overrides: { issuer?: string; audience?: string; expiresAt?: Date; email?: string } = {},
): string {
  const now = new Date();
  const exp = overrides.expiresAt ?? new Date(Date.now() + 600_000);
  const issuer = overrides.issuer ?? IDP_ISSUER;
  const audience = overrides.audience ?? SP_ENTITY;
  const email = overrides.email ?? 'admin@company.com';
  const assertion =
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assert1" Version="2.0" IssueInstant="${iso(now)}">` +
    `<saml:Issuer>${issuer}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData NotOnOrAfter="${iso(exp)}" Recipient="${ACS}" InResponseTo="state-1"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${iso(new Date(Date.now() - 60_000))}" NotOnOrAfter="${iso(exp)}">` +
    `<saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AttributeStatement>` +
    `<saml:Attribute Name="groups"><saml:AttributeValue>oma-admins</saml:AttributeValue><saml:AttributeValue>oma-writers</saml:AttributeValue></saml:Attribute>` +
    `<saml:Attribute Name="displayName"><saml:AttributeValue>Admin User</saml:AttributeValue></saml:Attribute>` +
    `</saml:AttributeStatement>` +
    `<saml:AuthnStatement AuthnInstant="${iso(now)}" SessionIndex="sess1"><saml:AuthnContext>` +
    `<saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>` +
    `</saml:AuthnContext></saml:AuthnStatement></saml:Assertion>`;
  const sig = new SignedXml({
    privateKey: TEST_KEY,
    publicCert: TEST_CERT,
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  });
  sig.addReference({
    xpath: "//*[local-name(.)='Assertion']",
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/2001/10/xml-exc-c14n#',
    ],
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
  });
  sig.computeSignature(assertion, {
    location: {
      reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']",
      action: 'after',
    },
  });
  const response =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_resp1" Version="2.0" ` +
    `IssueInstant="${iso(now)}" Destination="${ACS}" InResponseTo="state-1">` +
    `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    `${sig.getSignedXml()}</samlp:Response>`;
  return Buffer.from(response).toString('base64');
}

describe('SAML sign-in (OMA-019/024 mocked IdP)', () => {
  it('accepts a correctly signed assertion and extracts identity + groups', async () => {
    const identity = await validateSamlResponse(
      config as never,
      { SAMLResponse: signedResponse(), RelayState: 'state-1' },
      env,
    );
    expect(identity).toEqual({
      nameId: 'admin@company.com',
      email: 'admin@company.com',
      name: 'Admin User',
      groups: ['oma-admins', 'oma-writers'],
    });
  });

  it('rejects a tampered assertion (signature no longer matches)', async () => {
    const xml = Buffer.from(signedResponse(), 'base64').toString('utf8');
    const forged = Buffer.from(xml.replaceAll('admin@company.com', 'victim@company.com')).toString(
      'base64',
    );
    await expect(
      validateSamlResponse(config as never, { SAMLResponse: forged, RelayState: 'state-1' }, env),
    ).rejects.toThrow();
  });

  it('rejects wrong audience, expired conditions and wrong issuer', async () => {
    await expect(
      validateSamlResponse(
        config as never,
        { SAMLResponse: signedResponse({ audience: 'https://other.example.com/sp' }) },
        env,
      ),
    ).rejects.toThrow(/audience/i);
    await expect(
      validateSamlResponse(
        config as never,
        { SAMLResponse: signedResponse({ expiresAt: new Date(Date.now() - 3_600_000) }) },
        env,
      ),
    ).rejects.toThrow();
    await expect(
      validateSamlResponse(
        config as never,
        { SAMLResponse: signedResponse({ issuer: 'https://evil.example.com/saml' }) },
        env,
      ),
    ).rejects.toThrow(/issuer/i);
  });

  it('builds an HTTP-Redirect AuthnRequest with RelayState and SP metadata', async () => {
    expect(isSamlConfigured(config as never)).toBe(true);
    expect(isSamlConfigured({ ...config, certificate: null, metadataUrl: null } as never)).toBe(
      false,
    );
    const url = new URL(await buildSamlAuthorizeUrl(config as never, 'state-1', env));
    expect(url.origin + url.pathname).toBe('https://idp.company.com/saml/sso');
    expect(url.searchParams.get('RelayState')).toBe('state-1');
    expect(url.searchParams.get('SAMLRequest')).toBeTruthy();
    const metadata = samlSpMetadataXml(env);
    expect(metadata).toContain(`entityID="${SP_ENTITY}"`);
    expect(metadata).toContain(ACS);
  });
});
