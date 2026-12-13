import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
vi.mock('../../apps/web/src/lib/api', () => ({ api: (...args: unknown[]) => apiMock(...args) }));

const {
  AI_IDEMPOTENCY_WINDOW_MS,
  dedupeInflight,
  fallbackReasonFor,
  proposeContentText,
  stableAiIdempotencyKey,
} = await import('../../apps/web/src/lib/content-ai');

beforeEach(() => {
  apiMock.mockReset();
});

describe('content AI idempotency (no duplicate credits)', () => {
  it('derives the same key for the same payload inside one window', () => {
    const now = 10 * AI_IDEMPOTENCY_WINDOW_MS + 5;
    const a = stableAiIdempotencyKey('content-b1', { kind: 'caption', caption: 'x' }, now);
    const b = stableAiIdempotencyKey('content-b1', { kind: 'caption', caption: 'x' }, now + 1000);
    const c = stableAiIdempotencyKey('content-b1', { kind: 'caption', caption: 'y' }, now);
    const later = stableAiIdempotencyKey(
      'content-b1',
      { kind: 'caption', caption: 'x' },
      now + AI_IDEMPOTENCY_WINDOW_MS,
    );
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(later);
  });

  it('shares one in-flight request for double clicks', async () => {
    let resolve!: (v: string) => void;
    const run = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const p1 = dedupeInflight('k', run);
    const p2 = dedupeInflight('k', run);
    resolve('done');
    expect(await p1).toBe('done');
    expect(await p2).toBe('done');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('sends a stable key, product + format, and only one request per double click', async () => {
    apiMock.mockResolvedValue({ data: { variants: [{ text: 'Hello' }], run_id: 'r1' } });
    const input = {
      kind: 'caption' as const,
      locale: 'en',
      brandId: 'b1',
      caption: '',
      contentType: 'REEL',
      productId: 'bp1',
    };
    const [a, b] = await Promise.all([proposeContentText(input), proposeContentText(input)]);
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(a.source).toBe('ai');
    expect(b.text).toBe('Hello');
    const [, init] = apiMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toMatch(/^content-b1-/);
    expect(JSON.parse(String(init.body))).toMatchObject({
      content_type: 'REEL',
      product_id: 'bp1',
    });
  });

  it('labels template fallbacks with a clear reason', async () => {
    apiMock.mockRejectedValue({ code: 'AI_NOT_CONFIGURED' });
    const p = await proposeContentText({
      kind: 'caption',
      locale: 'ar',
      brandId: 'b1',
      caption: 'x1',
    });
    expect(p.source).toBe('template');
    expect(p.fallbackReason).toBe('ai_not_configured');
    expect(p.banner).toContain('السبب');
    const noBrand = await proposeContentText({ kind: 'caption', locale: 'en' });
    expect(noBrand.fallbackReason).toBe('no_brand');
    expect(fallbackReasonFor({ data: { error: { code: 'BILLING_NOT_ENABLED' } } })).toBe('billing');
    expect(fallbackReasonFor({ code: 'AI_REFUSED' })).toBeNull();
  });
});
