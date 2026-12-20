import { gzipSync } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

/**
 * Gzip JSON/text API responses. The API sits behind the web rewrite proxy, so an
 * uncompressed list payload crosses Render -> Vercel -> browser at full size;
 * JSON typically shrinks 70-85%. Built on node:zlib to avoid a new dependency.
 * Small bodies, already-encoded bodies, streams and no-transform are skipped.
 */
const MIN_BYTES = 1024;
const COMPRESSIBLE = /^(application\/json|text\/|application\/xml|image\/svg)/;

export function compression(req: Request, res: Response, next: NextFunction) {
  const accept = String(req.headers['accept-encoding'] ?? '');
  if (!/\bgzip\b/.test(accept) || req.method === 'HEAD') return next();

  const originalSend = res.send.bind(res);
  res.send = ((body?: unknown) => {
    const type = String(res.getHeader('Content-Type') ?? '');
    const cacheControl = String(res.getHeader('Cache-Control') ?? '');
    const alreadyEncoded = Boolean(res.getHeader('Content-Encoding'));
    if (
      alreadyEncoded ||
      cacheControl.includes('no-transform') ||
      !COMPRESSIBLE.test(type) ||
      body == null ||
      typeof body === 'object'
    ) {
      return originalSend(body as never);
    }
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    if (buf.length < MIN_BYTES) return originalSend(body as never);
    const gz = gzipSync(buf, { level: 6 });
    if (gz.length >= buf.length) return originalSend(body as never);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(gz.length));
    res.setHeader('Vary', 'Accept-Encoding');
    // ETag must differ per encoding or a shared cache could serve gzip to a
    // client that did not ask for it.
    const etag = res.getHeader('ETag');
    if (typeof etag === 'string' && etag.endsWith('"')) {
      res.setHeader('ETag', `${etag.slice(0, -1)}-gz"`);
    }
    return originalSend(gz as never);
  }) as Response['send'];
  return next();
}
