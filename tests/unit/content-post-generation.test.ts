import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
vi.mock('../../apps/web/src/lib/api', () => ({ api: (...args: unknown[]) => apiMock(...args) }));

const {
  AI_IDEMPOTENCY_WINDOW_MS,
  appendAiRunId,
  composeVariantCaption,
  generatePostForSlot,
  localPostProposal,
  postProductionNotes,
} = await import('../../apps/web/src/lib/content-ai');

beforeEach(() => {
  apiMock.mockReset();
  vi.useRealTimers();
});

const reelPayload = {
  source: 'ai',
  fallback_reason: null,
  content_type: 'REEL',
  run_id: 'run-1',
  banner: 'AI proposal',
  grounded: true,
  variants: [
    {
      hook: 'Stop scrolling',
      scenes: [
        { seconds: 2, visual: 'Close-up', on_screen_text: 'Stop', voiceover: 'Stop scrolling' },
        { seconds: 5, visual: 'Apply cream', on_screen_text: 'Apply', voiceover: 'Apply it' },
      ],
      caption: 'Glow every day',
      cta: 'Shop now',
      hashtags: ['#velvet'],
      rationale: 'Reels with a product demo get more reach',
      composed_caption: 'Stop scrolling\n\nGlow every day\n\nShop now\n\n#velvet',
    },
  ],
  format_spec: {
    channel: 'instagram',
    content_type: 'REEL',
    aspect_ratio: '9:16',
    caption_max: 2200,
  },
  product_context: {
    name: 'Aloe Face Cream',
    brand_product_id: 'bp1',
    discovered_product_id: 'dp1',
  },
  strategy_context: { pillar_name: 'Education' },
};

describe('generatePostForSlot (content loop phase 2)', () => {
  it('posts once per double click with a stable idempotency key and maps the structure', async () => {
    vi.useFakeTimers({ now: 10 * AI_IDEMPOTENCY_WINDOW_MS + 5, toFake: ['Date'] });
    apiMock.mockResolvedValue({ data: reelPayload });
    const input = {
      contentId: 'c1',
      contentType: 'REEL',
      locale: 'en',
      tone: 'bold' as const,
      length: 'short' as const,
    };
    const [a, b] = await Promise.all([generatePostForSlot(input), generatePostForSlot(input)]);
    expect(apiMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/content/c1/ai/generate-post');
    const key = (init.headers as Record<string, string>)['Idempotency-Key'];
    expect(key).toMatch(/^post-c1-/);
    expect(JSON.parse(String(init.body))).toMatchObject({
      tone: 'bold',
      length: 'short',
      language: 'en',
      variant_count: 2,
    });
    expect(a).toStrictEqual(b);
    expect(a.source).toBe('ai');
    expect(a.runId).toBe('run-1');
    expect(a.product?.name).toBe('Aloe Face Cream');
    expect(a.pillarName).toBe('Education');
    expect(a.formatSpec?.aspectRatio).toBe('9:16');
    expect(a.variants[0]!.scenes[1]).toEqual({
      seconds: 5,
      visual: 'Apply cream',
      onScreenText: 'Apply',
      voiceover: 'Apply it',
    });
    expect(appendAiRunId([], a)).toEqual(['run-1']);

    // A later identical call in the same window reuses the same key (server replays the run).
    apiMock.mockResolvedValue({ data: reelPayload });
    await generatePostForSlot(input);
    const key2 = (
      (apiMock.mock.calls[1] as [string, RequestInit])[1].headers as Record<string, string>
    )['Idempotency-Key'];
    expect(key2).toBe(key);
    // After the window a regenerate gets a fresh key (a new, intentional run).
    vi.setSystemTime(11 * AI_IDEMPOTENCY_WINDOW_MS + 5);
    await generatePostForSlot(input);
    const key3 = (
      (apiMock.mock.calls[2] as [string, RequestInit])[1].headers as Record<string, string>
    )['Idempotency-Key'];
    expect(key3).not.toBe(key);
  });

  it('falls back to a structured local template with the reason when AI is not configured', async () => {
    apiMock.mockRejectedValue({ code: 'AI_NOT_CONFIGURED' });
    const out = await generatePostForSlot({
      contentId: 'c2',
      contentType: 'CAROUSEL',
      locale: 'ar',
      productName: 'كريم الصبار',
      brandName: 'Velvet',
    });
    expect(out.source).toBe('template');
    expect(out.fallbackReason).toBe('ai_not_configured');
    expect(out.runId).toBeNull();
    expect(out.banner).toContain('قالب جاهز');
    expect(out.banner).toContain('غير مُفعّل');
    expect(out.variants).toHaveLength(2);
    expect(out.variants[0]!.slides.length).toBeGreaterThan(1);
    expect(out.variants[0]!.coverTitle).toContain('كريم الصبار');
    expect(appendAiRunId(['x'], out)).toEqual(['x']);
  });

  it('maps a server-side template (budget) and surfaces other errors', async () => {
    apiMock.mockResolvedValue({
      data: { ...reelPayload, source: 'template', fallback_reason: 'budget', run_id: null },
    });
    const tpl = await generatePostForSlot({ contentId: 'c3', contentType: 'REEL', locale: 'en' });
    expect(tpl.source).toBe('template');
    expect(tpl.fallbackReason).toBe('budget');
    expect(tpl.runId).toBeNull();
    expect(tpl.banner).toMatch(/Template suggestion/);

    apiMock.mockRejectedValue({ code: 'AI_REFUSED' });
    await expect(
      generatePostForSlot({ contentId: 'c4', contentType: 'POST', locale: 'en' }),
    ).rejects.toMatchObject({ code: 'AI_REFUSED' });
  });

  it('local templates cover every format; notes carry the production plan', () => {
    for (const type of ['POST', 'STATIC', 'REEL', 'CAROUSEL', 'STORY']) {
      const p = localPostProposal({ contentType: type, locale: 'en', productName: 'Serum' });
      expect(p.contentType).toBe(type);
      expect(p.variants[0]!.composedCaption.length).toBeGreaterThan(0);
    }
    const reel = localPostProposal({ contentType: 'REEL', locale: 'ar' }).variants[0]!;
    const notes = postProductionNotes(reel, 'REEL', 'ar');
    expect(notes).toContain('مشهد 1 (0–2s)');
    const story = localPostProposal({ contentType: 'STORY', locale: 'en' }).variants[0]!;
    expect(story.hashtags).toEqual([]);
    expect(composeVariantCaption(story, 'STORY')).toContain(story.frames[0]!.text);
    expect(postProductionNotes(story, 'STORY', 'en')).toContain('Sticker:');
  });
});
