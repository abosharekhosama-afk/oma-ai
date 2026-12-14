import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
vi.mock('../../apps/web/src/lib/api', () => ({ api: (...args: unknown[]) => apiMock(...args) }));

const { brandBudgetWarning, fallbackReasonFor, fallbackReasonText, proposeContentText } =
  await import('../../apps/web/src/lib/content-ai');
const { ctaLabel, hookLabel, scoreLift, createAbTest } =
  await import('../../apps/web/src/lib/content-hooks');

beforeEach(() => {
  apiMock.mockReset();
});

const budget = (status: 'ok' | 'warn' | 'exceeded', used: number) => ({
  used,
  limit: 100,
  pct: used,
  status,
  resets_at: '2026-12-14T00:00:00.000Z',
});

describe('brand AI budget in the web client', () => {
  it('maps the 100% error to a template fallback with a clear reason', async () => {
    expect(fallbackReasonFor({ code: 'BRAND_AI_BUDGET_EXCEEDED' })).toBe('brand_budget');
    expect(fallbackReasonText('brand_budget', 'ar')).toContain('الأسبوعية');
    expect(fallbackReasonText('brand_budget', 'en')).toContain('weekly AI budget');
    apiMock.mockRejectedValue({ code: 'BRAND_AI_BUDGET_EXCEEDED' });
    const p = await proposeContentText({
      kind: 'caption',
      locale: 'en',
      brandId: 'b1',
      caption: 'x',
    });
    expect(p).toMatchObject({ source: 'template', fallbackReason: 'brand_budget' });
    expect(p.banner).toContain('weekly AI budget');
  });

  it('warns from 80% and says so when it is used up', () => {
    expect(brandBudgetWarning(budget('ok', 40), 'en')).toBeNull();
    expect(brandBudgetWarning(null, 'en')).toBeNull();
    expect(brandBudgetWarning(budget('warn', 85), 'en')).toContain('85%');
    expect(brandBudgetWarning(budget('warn', 85), 'ar')).toContain('85');
    expect(brandBudgetWarning(budget('exceeded', 100), 'en')).toContain('used up');
  });

  it('exposes the meter and the cache flag on live proposals', async () => {
    apiMock.mockResolvedValue({
      data: {
        variants: [{ text: 'Hi' }],
        run_id: 'r1',
        cached: true,
        brand_budget: budget('warn', 82),
      },
    });
    const p = await proposeContentText({
      kind: 'caption',
      locale: 'en',
      brandId: 'b9',
      caption: 'a',
    });
    expect(p.cached).toBe(true);
    expect(p.brandBudget?.status).toBe('warn');
  });

  it('asking again for the same thing is a regenerate (skips the cache)', async () => {
    apiMock.mockResolvedValue({ data: { variants: [{ text: 'Hi' }], run_id: 'r1' } });
    const input = { kind: 'caption' as const, locale: 'en', brandId: 'b-regen', caption: 'same' };
    await proposeContentText(input);
    await proposeContentText(input);
    const first = (apiMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<
      string,
      string
    >;
    const second = (apiMock.mock.calls[1] as [string, RequestInit])[1].headers as Record<
      string,
      string
    >;
    expect(first['x-oma-ai-fresh']).toBeUndefined();
    expect(second['x-oma-ai-fresh']).toBe('1');
  });
});

describe('hook helpers + A/B client', () => {
  it('labels hooks and CTAs in both languages', () => {
    expect(hookLabel('QUESTION', 'en')).toBe('Question');
    expect(hookLabel('QUESTION', 'ar')).toBe('سؤال');
    expect(ctaLabel('DM', 'en')).toBeTruthy();
    expect(hookLabel('SOMETHING_NEW', 'en')).toBe('SOMETHING_NEW');
    expect(hookLabel(null, 'en')).toBe('—');
  });

  it('turns a score into a lift versus a typical post (100)', () => {
    expect(scoreLift(112)).toBe(12);
    expect(scoreLift(88)).toBe(-12);
    expect(scoreLift(null)).toBeNull();
  });

  it('creates an A/B test with the chosen platform and language', async () => {
    apiMock.mockResolvedValue({ data: { group_id: 'g1' } });
    await createAbTest('c1', { otherChannel: 'tiktok', language: 'ar' });
    const [url, init] = apiMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/content/c1/ab-test');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ other_channel: 'tiktok', language: 'ar' });
  });
});
