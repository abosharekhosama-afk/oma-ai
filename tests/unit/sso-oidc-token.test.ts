import { generateKeyPairSync, createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// @ts-expect-error direct source import for unit test
import { verifyOidcIdToken, groupsFromClaims } from '../../apps/api/src/identity/oidc-token';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as object), kid: 'test-key', alg: 'RS256' };

function sign(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(privateKey).toString('base64url')}`;
}

const base = {
  sub: 'user-1',
  email: 'admin@company.com',
  email_verified: true,
  name: 'Admin',
  iss: 'https://idp.company.com',
  aud: 'oma-client',
  exp: Math.floor(Date.now() / 1000) + 600,
  nonce: 'n-1',
  groups: ['oma-admins'],
};
const opts = {
  jwksUri: 'https://idp.company.com/jwks',
  issuer: 'https://idp.company.com',
  audience: 'oma-client',
  nonce: 'n-1',
};
const fetchJwks = async () => ({ keys: [jwk as Record<string, unknown>] });

describe('verifyOidcIdToken (OMA-019/024 mocked IdP)', () => {
  it('accepts a correctly signed token and extracts groups', async () => {
    const claims = await verifyOidcIdToken(sign(base), opts, fetchJwks);
    expect(claims.email).toBe('admin@company.com');
    expect(groupsFromClaims(claims)).toEqual(['oma-admins']);
  });

  it('rejects tampered payload', async () => {
    const token = sign(base);
    const [h, , sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...base, email: 'victim@company.com' })).toString(
      'base64url',
    );
    await expect(verifyOidcIdToken(`${h}.${forged}.${sig}`, opts, fetchJwks)).rejects.toThrow(
      /signature/,
    );
  });

  it('rejects expired, wrong audience, wrong nonce', async () => {
    await expect(
      verifyOidcIdToken(
        sign({ ...base, exp: Math.floor(Date.now() / 1000) - 10 }),
        opts,
        fetchJwks,
      ),
    ).rejects.toThrow(/expired/);
    await expect(
      verifyOidcIdToken(sign({ ...base, aud: 'other' }), opts, fetchJwks),
    ).rejects.toThrow(/audience/);
    await expect(verifyOidcIdToken(sign({ ...base, nonce: 'x' }), opts, fetchJwks)).rejects.toThrow(
      /nonce/,
    );
  });
});
