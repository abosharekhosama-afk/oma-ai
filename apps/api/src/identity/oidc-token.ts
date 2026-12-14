import { createPublicKey, createVerify } from 'node:crypto';

export type IdTokenClaims = {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nonce?: string;
  groups?: unknown;
  [key: string]: unknown;
};

function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

/** Verify an RS256 ID token against the IdP JWKS (standard crypto, no hand-rolled XML). */
export async function verifyOidcIdToken(
  idToken: string,
  opts: { jwksUri: string; issuer: string; audience: string; nonce?: string },
  fetchJwks: (uri: string) => Promise<{ keys: Array<Record<string, unknown>> }> = async (uri) => {
    const res = await fetch(uri, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`JWKS fetch failed HTTP ${res.status}`);
    return (await res.json()) as { keys: Array<Record<string, unknown>> };
  },
): Promise<IdTokenClaims> {
  const [headerPart, payloadPart, signaturePart] = idToken.split('.');
  if (!headerPart || !payloadPart || !signaturePart) throw new Error('Malformed ID token');
  const header = b64urlJson(headerPart) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256') throw new Error(`Unsupported ID token alg ${header.alg ?? '?'}`);
  const claims = b64urlJson(payloadPart) as IdTokenClaims;
  const jwks = await fetchJwks(opts.jwksUri);
  const jwk = jwks.keys.find((k) => !header.kid || k.kid === header.kid);
  if (!jwk) throw new Error('Signing key not found in JWKS');
  const key = createPublicKey({ key: jwk as never, format: 'jwk' });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerPart}.${payloadPart}`);
  if (!verifier.verify(key, Buffer.from(signaturePart, 'base64url'))) {
    throw new Error('ID token signature invalid');
  }
  if (claims.iss !== opts.issuer) throw new Error('ID token issuer mismatch');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.audience)) throw new Error('ID token audience mismatch');
  if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error('ID token expired');
  if (opts.nonce && claims.nonce !== opts.nonce) throw new Error('ID token nonce mismatch');
  if (!claims.sub || !claims.email) throw new Error('ID token missing sub/email');
  return claims;
}

export function groupsFromClaims(claims: IdTokenClaims): string[] {
  const raw = claims.groups ?? claims['roles'] ?? claims['https://oma/groups'];
  if (Array.isArray(raw)) return raw.filter((g): g is string => typeof g === 'string');
  if (typeof raw === 'string') return raw.split(/[,\s]+/).filter(Boolean);
  return [];
}
