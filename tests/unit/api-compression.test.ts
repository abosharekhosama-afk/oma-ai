import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { compression } from '../../apps/api/src/common/middleware/compression.middleware';

function run(headers: Record<string, string>, body: string, type = 'application/json') {
  const resHeaders = new Map<string, string>([['Content-Type', type]]);
  let sent: unknown;
  const req = { headers, method: 'GET' } as never;
  const res = {
    getHeader: (k: string) => resHeaders.get(k),
    setHeader: (k: string, v: string) => resHeaders.set(k, v),
    send: (b: unknown) => {
      sent = b;
      return res;
    },
  } as never;
  compression(req, res, () => undefined);
  (res as { send: (b: unknown) => void }).send(body);
  return { sent, resHeaders };
}

const big = JSON.stringify({
  items: Array.from({ length: 200 }, (_, i) => ({
    id: i,
    title: 'حملة تسويقية للعلامة',
    status: 'ACTIVE',
  })),
});

describe('api compression middleware', () => {
  it('gzips large JSON and round-trips', () => {
    const { sent, resHeaders } = run({ 'accept-encoding': 'gzip, deflate' }, big);
    expect(resHeaders.get('Content-Encoding')).toBe('gzip');
    expect(Buffer.isBuffer(sent)).toBe(true);
    expect(gunzipSync(sent as Buffer).toString()).toBe(big);
    expect((sent as Buffer).length).toBeLessThan(big.length / 3);
  });
  it('skips small bodies and clients without gzip', () => {
    expect(run({ 'accept-encoding': 'gzip' }, '{"ok":true}').sent).toBe('{"ok":true}');
    expect(run({}, big).sent).toBe(big);
  });
  it('skips non-compressible types', () => {
    expect(run({ 'accept-encoding': 'gzip' }, big, 'image/png').sent).toBe(big);
  });
});
