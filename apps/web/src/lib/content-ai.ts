import { api } from './api';

export type ContentAiKind = 'caption' | 'alt' | 'idea' | 'hashtags';

export type ContentAiGroundingRef = {
  ref: string;
  kind: 'claim' | 'profile';
  sourceId?: string;
  label: string;
};

export type ContentAiVariant = {
  text: string;
  rationale?: string;
  /** True when the variant states a brand fact; such variants must cite a ref (DEC-027 3.4). */
  factual?: boolean;
  groundingRefs?: ContentAiGroundingRef[];
  /** Brand had no approved profile: copy is generic, not grounded in brand facts. */
  generic?: boolean;
};

export type ContentAiProposal = {
  text: string;
  variants: ContentAiVariant[];
  source: 'template' | 'ai';
  banner: string;
  brandProfileVersionId?: string | null;
  usedApprovedProfile?: boolean;
  hashtags?: string[];
  /** AiRun id of a live AI proposal; sent back as `ai_run_ids` when the text is used (DEC-024). */
  runId?: string | null;
  /** Grounded in an approved brand profile (claims / profile sections cited). */
  grounded?: boolean;
  groundingRefs?: ContentAiGroundingRef[];
  /** Why a local template was used instead of live AI (shown to the user). */
  fallbackReason?: ContentAiFallbackReason;
  /** Catalog product the AI wrote about, when the post is product content. */
  productName?: string | null;
  /** Served from the short-lived result cache (no new AI call, no credit). */
  cached?: boolean;
  brandBudget?: BrandAiBudgetView | null;
};

export type ContentAiFallbackReason =
  | 'ai_not_configured'
  | 'ai_disabled'
  | 'billing'
  | 'budget'
  | 'brand_budget'
  | 'no_brand'
  | 'empty_result';

/** This week's AI usage for the brand (returned with every live generation). */
export type BrandAiBudgetView = {
  used: number;
  limit: number;
  pct: number;
  status: 'ok' | 'warn' | 'exceeded';
  resets_at: string;
};

/** Short warning shown next to AI results at 80%+ of the brand's weekly AI budget. */
export function brandBudgetWarning(
  budget: BrandAiBudgetView | null | undefined,
  locale: string,
): string | null {
  if (!budget || budget.status === 'ok') return null;
  const ar = isArLocale(locale);
  const left = Math.max(0, budget.limit - budget.used);
  if (budget.status === 'exceeded') {
    return ar
      ? 'استُهلكت ميزانية الذكاء الاصطناعي الأسبوعية لهذه العلامة (' +
          budget.used +
          ' من ' +
          budget.limit +
          ').'
      : "This brand's weekly AI budget is used up (" + budget.used + ' of ' + budget.limit + ').';
  }
  return ar
    ? 'تنبيه: استخدمتم ' +
        budget.pct +
        '٪ من ميزانية الذكاء الاصطناعي الأسبوعية (باقٍ ' +
        left +
        ' طلب).'
    : 'Heads up: ' +
        budget.pct +
        '% of this brand’s weekly AI budget is used (' +
        left +
        ' calls left).';
}

type ApiVariant = {
  text?: string;
  rationale?: string;
  factual?: boolean;
  grounding_refs?: Array<{ ref?: string; kind?: string; sourceId?: string; label?: string }>;
  generic?: boolean;
};

type ApiProposalData = {
  variants?: ApiVariant[];
  banner?: string;
  hashtags?: string[];
  brand_profile_version_id?: string | null;
  used_approved_profile?: boolean;
  run_id?: string | null;
  grounded?: boolean;
  grounding_refs?: ApiVariant['grounding_refs'];
  auto_sent?: boolean;
  product_context?: { name?: string | null } | null;
  cached?: boolean;
  brand_budget?: BrandAiBudgetView | null;
};

function mapRefs(refs: ApiVariant['grounding_refs']): ContentAiGroundingRef[] {
  return (refs ?? [])
    .filter((r) => r?.ref && r.label)
    .map((r) => ({
      ref: r.ref!,
      kind: r.kind === 'profile' ? ('profile' as const) : ('claim' as const),
      sourceId: r.sourceId,
      label: r.label!,
    }));
}

/** Map a v2 grounded API payload to the UI proposal shape (null when there is no usable text). */
export function mapAiProposal(
  data: ApiProposalData | undefined,
  locale: string,
): ContentAiProposal | null {
  const variants: ContentAiVariant[] = (data?.variants ?? [])
    .filter((item) => item.text?.trim())
    .map((item) => ({
      text: item.text!,
      rationale: item.rationale,
      factual: item.factual,
      groundingRefs: mapRefs(item.grounding_refs),
      generic: item.generic,
    }));
  if (!variants.length) return null;
  return {
    text: variants[0]!.text,
    variants,
    source: 'ai',
    banner: reviewBanner(locale, data?.banner ?? ''),
    brandProfileVersionId: data?.brand_profile_version_id ?? null,
    usedApprovedProfile: Boolean(data?.used_approved_profile),
    hashtags: data?.hashtags,
    runId: data?.run_id ?? null,
    grounded: Boolean(data?.grounded),
    groundingRefs: mapRefs(data?.grounding_refs),
    productName: data?.product_context?.name ?? null,
    cached: Boolean(data?.cached),
    brandBudget: data?.brand_budget ?? null,
  };
}

/**
 * Plain-language reason for an AI refusal or invalid output (no raw server text).
 * Returns null for errors that are not AI-output problems.
 */
export function aiRefusalReason(err: unknown, locale: string): string | null {
  const e = err as
    | {
        code?: string;
        data?: { error?: { code?: string; details?: Array<{ code?: string; dropped?: number }> } };
      }
    | undefined;
  const code = e?.code ?? e?.data?.error?.code;
  const detail = e?.data?.error?.details?.[0];
  const ar = isArLocale(locale);
  if (code === 'AI_REFUSED') {
    if (detail?.code === 'BANNED_CLAIM') {
      return ar
        ? 'تم حجب الاقتراح لأنه استخدم كلمات محظورة أو ادعاءات مرفوضة للعلامة. اكتب النص يدوياً أو حدّث ملف البراند.'
        : 'The suggestion was blocked because it used banned words or rejected brand claims. Write it manually or update the brand profile.';
    }
    return ar
      ? 'رفض النموذج هذا الطلب. يمكنك المتابعة يدوياً.'
      : 'The AI model declined this request. You can continue manually.';
  }
  if (code === 'SCHEMA_INVALID') {
    return ar
      ? 'أعاد الذكاء الاصطناعي نتيجة غير صالحة حتى بعد الإصلاح. حاول مرة أخرى أو اكتب النص يدوياً.'
      : 'The AI returned an invalid result even after a repair attempt. Try again or write it manually.';
  }
  return null;
}

function isArLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith('ar');
}

function templateBanner(locale: string, reason?: ContentAiFallbackReason): string {
  const ar = isArLocale(locale);
  const base = ar
    ? 'قالب جاهز — ليس نموذجاً لغوياً حياً. راجع النص قبل النشر.'
    : 'Template suggestion — not a live AI model. Review before publishing.';
  const why = reason ? fallbackReasonText(reason, locale) : '';
  return why ? base + ' ' + why : base;
}

/** Plain-language reason a template was used (so it is never mistaken for AI output). */
export function fallbackReasonText(reason: ContentAiFallbackReason, locale: string): string {
  const ar = isArLocale(locale);
  switch (reason) {
    case 'ai_not_configured':
      return ar
        ? 'السبب: الذكاء الاصطناعي غير مُفعّل على الخادم.'
        : 'Reason: AI is not configured on the server.';
    case 'ai_disabled':
      return ar
        ? 'السبب: الذكاء الاصطناعي معطّل لمساحة العمل.'
        : 'Reason: AI is turned off for this workspace.';
    case 'billing':
      return ar
        ? 'السبب: خطتك لا تشمل الذكاء الاصطناعي أو نفد الرصيد.'
        : 'Reason: your plan does not include AI or credits ran out.';
    case 'budget':
      return ar
        ? 'السبب: تم بلوغ حد ميزانية الذكاء الاصطناعي لهذا الشهر.'
        : 'Reason: the monthly AI budget limit was reached.';
    case 'brand_budget':
      return ar
        ? 'السبب: استُهلكت ميزانية الذكاء الاصطناعي الأسبوعية لهذه العلامة. تابع يدوياً أو ارفع الحد من الإعدادات.'
        : "Reason: this brand's weekly AI budget is used up. Continue manually or raise the limit in settings.";
    case 'no_brand':
      return ar ? 'السبب: اختر علامة تجارية أولاً.' : 'Reason: pick a brand first.';
    default:
      return ar
        ? 'السبب: لم يُرجع الذكاء الاصطناعي نصاً صالحاً.'
        : 'Reason: the AI returned no usable text.';
  }
}

function reviewBanner(locale: string, fallback: string): string {
  return (
    fallback ||
    (isArLocale(locale)
      ? 'اقتراح ذكاء اصطناعي — يحتاج مراجعة بشرية قبل النشر'
      : 'AI proposal — requires human review before publishing')
  );
}

export function localContentProposal(input: {
  kind: ContentAiKind;
  locale: string;
  brandName?: string;
  channel?: string;
  caption?: string;
  title?: string;
}): string {
  const ar = isArLocale(input.locale);
  const brand = input.brandName?.trim() || (ar ? 'علامتك' : 'your brand');
  const channel = input.channel?.split(',')[0]?.trim() || 'Instagram';
  const caption = input.caption?.trim() || '';
  const title = input.title?.trim() || '';

  if (input.kind === 'hashtags') {
    const tag = `#${brand.replace(/[^a-zA-Z0-9\u0600-\u06FF]+/g, '')}`;
    return ar ? `${tag} #${channel}` : `${tag} #${channel}`;
  }

  if (input.kind === 'alt') {
    const src = caption || title;
    if (ar) {
      return src
        ? `صورة لمنشور ${channel} من ${brand}: ${src.slice(0, 140)}`
        : `صورة ترويجية لـ ${brand} على ${channel}`;
    }
    return src
      ? `${brand} ${channel} visual: ${src.slice(0, 140)}`
      : `Promotional image for ${brand} on ${channel}`;
  }

  if (input.kind === 'idea' || !caption) {
    if (ar) {
      return `جديد من ${brand} على ${channel}: نكهة تنعش يومك. جرّبوه وأخبرونا رأيكم. #${brand.replace(/\s+/g, '')}`;
    }
    return `New from ${brand} on ${channel}: a flavour that brightens the day. Try it and tell us what you think. #${brand.replace(/\s+/g, '')}`;
  }

  const words = caption.replace(/\s+/g, ' ').trim();
  const hashtag = `#${brand.replace(/[^a-zA-Z0-9\u0600-\u06FF]+/g, '')}`;
  if (ar) {
    const core = words.replace(/[.!?…]+$/u, '');
    return `${core} — من ${brand}. شاركونا رأيكم في التعليقات. ${hashtag}`;
  }
  const core = words.replace(/[.!?…]+$/u, '');
  return `${core} — from ${brand}. Tell us what you think in the comments. ${hashtag}`;
}

export function localInboxReply(input: {
  locale: string;
  brandName?: string;
  inbound?: string;
}): string {
  const ar = isArLocale(input.locale);
  const brand = input.brandName?.trim() || (ar ? 'فريقنا' : 'our team');
  const inbound = input.inbound?.trim();
  if (ar) {
    return inbound
      ? `شكراً على رسالتك. ${brand} اطّلع على تعليقك وسيعود إليك. هل نقدر نساعدك بشيء محدد؟`
      : `شكراً لتواصلك معنا. ${brand} سعيد بمساعدتك — أخبرنا كيف نقدر نخدمك.`;
  }
  return inbound
    ? `Thanks for writing in. ${brand} saw this and is here to help — anything specific we can do for you?`
    : `Thanks for reaching out. ${brand} is here to help — how can we support you today?`;
}

function asTemplate(
  input: {
    kind: ContentAiKind;
    locale: string;
    brandName?: string;
    channel?: string;
    caption?: string;
    title?: string;
  },
  reason?: ContentAiFallbackReason,
): ContentAiProposal {
  const text = localContentProposal(input);
  return {
    text,
    variants: [{ text, rationale: isArLocale(input.locale) ? 'قالب محلي' : 'Local template' }],
    source: 'template',
    banner: templateBanner(input.locale, reason),
    brandProfileVersionId: null,
    usedApprovedProfile: false,
    fallbackReason: reason,
  };
}

/** Which errors fall back to a local template, and why (null = surface the error). */
export function fallbackReasonFor(err: unknown): ContentAiFallbackReason | null {
  const e = err as { code?: string; data?: { error?: { code?: string } } } | undefined;
  const code = e?.code ?? e?.data?.error?.code;
  if (code === 'AI_NOT_CONFIGURED' || code === 'NOT_CONFIGURED') return 'ai_not_configured';
  if (code === 'AI_DISABLED') return 'ai_disabled';
  if (code === 'BILLING_NOT_ENABLED' || code === 'PLAN_FEATURE_REQUIRED') return 'billing';
  if (code === 'BUDGET_EXCEEDED') return 'budget';
  if (code === 'BRAND_AI_BUDGET_EXCEEDED') return 'brand_budget';
  return null;
}

function isFallbackError(err: unknown): boolean {
  return fallbackReasonFor(err) !== null;
}

/** Short stable hash (FNV-1a) for idempotency keys. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Same window the API uses for auto keys: identical requests inside it replay one AI run. */
export const AI_IDEMPOTENCY_WINDOW_MS = 60_000;

/**
 * Stable Idempotency-Key for an AI request: the same payload in the same window maps to the
 * same key, so double clicks and retries never burn a second credit (a random UUID per click
 * did). A later "regenerate" lands in a new window and gets a fresh run.
 */
export function stableAiIdempotencyKey(
  scope: string,
  payload: Record<string, unknown>,
  now: number = Date.now(),
): string {
  const bucket = Math.floor(now / AI_IDEMPOTENCY_WINDOW_MS);
  return scope + '-' + fnv1a(JSON.stringify(payload)) + '-' + bucket.toString(36);
}

const inflight = new Map<string, Promise<unknown>>();

/** Shares one in-flight request per key (a second click awaits the first instead of re-sending). */
export function dedupeInflight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = inflight.get(key) as Promise<T> | undefined;
  if (current) return current;
  const next = run().finally(() => inflight.delete(key));
  inflight.set(key, next);
  return next;
}

/**
 * Requests this browser session already sent. Asking for the same thing again is a "regenerate":
 * it skips the API's short-lived result cache so the user gets a new answer, not a replay.
 */
const askedBefore = new Set<string>();
export function isRegenerate(key: string): boolean {
  const seen = askedBefore.has(key);
  askedBefore.add(key);
  if (askedBefore.size > 500) askedBefore.delete(askedBefore.values().next().value as string);
  return seen;
}

export async function proposeContentText(input: {
  kind: ContentAiKind;
  locale: string;
  brandName?: string;
  channel?: string;
  caption?: string;
  title?: string;
  contentId?: string;
  brandId?: string;
  /** Catalog product to write about (when there is no saved post yet). */
  productId?: string;
  /** POST | REEL | CAROUSEL | STATIC | STORY (used when there is no saved post yet). */
  contentType?: string;
}): Promise<ContentAiProposal> {
  if (!input.brandId) return asTemplate(input, 'no_brand');
  const body = {
    kind: input.kind,
    channel: input.channel,
    language: input.locale,
    caption: input.caption,
    title: input.title,
    content_id: input.contentId,
    product_id: input.productId,
    content_type: input.contentType,
  };
  const key = stableAiIdempotencyKey(`content-${input.brandId}`, body);
  const fresh = isRegenerate(`content-${input.brandId}:${JSON.stringify(body)}`);
  try {
    const res = await dedupeInflight(key, () =>
      api<{ data?: ApiProposalData }>(`/api/v1/brands/${input.brandId}/ai/generate`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key, ...(fresh ? { 'x-oma-ai-fresh': '1' } : {}) },
        body: JSON.stringify(body),
      }),
    );
    return mapAiProposal(res.data, input.locale) ?? asTemplate(input, 'empty_result');
  } catch (err) {
    const reason = fallbackReasonFor(err);
    if (reason) return asTemplate(input, reason);
    throw err;
  }
}

export async function proposeInboxReply(input: {
  locale: string;
  conversationId: string;
  brandName?: string;
  inbound?: string;
}): Promise<ContentAiProposal> {
  const text = localInboxReply(input);
  const template: ContentAiProposal = {
    text,
    variants: [{ text, rationale: isArLocale(input.locale) ? 'قالب محلي' : 'Local template' }],
    source: 'template',
    banner: templateBanner(input.locale),
    brandProfileVersionId: null,
    usedApprovedProfile: false,
  };
  const body = { language: input.locale };
  const key = stableAiIdempotencyKey(`inbox-${input.conversationId}`, body);
  try {
    const res = await dedupeInflight(key, () =>
      api<{ data?: ApiProposalData }>(
        `/api/v1/inbox/conversations/${input.conversationId}/ai/draft`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: JSON.stringify(body),
        },
      ),
    );
    return mapAiProposal(res.data, input.locale) ?? template;
  } catch (err) {
    if (isFallbackError(err)) return template;
    throw err;
  }
}

/** AI run ids to record after applying a proposal (template text is not AI output). */
export function appendAiRunId(
  current: string[],
  proposal: Pick<ContentAiProposal, 'source' | 'runId'>,
) {
  if (proposal.source !== 'ai' || !proposal.runId) return current;
  return current.includes(proposal.runId) ? current : [...current, proposal.runId];
}

/* ------------------------- Content loop phase 2: full post per slot ------------------------- */

export type PostContentType = 'POST' | 'STATIC' | 'REEL' | 'CAROUSEL' | 'STORY';
export type PostTone = 'professional' | 'friendly' | 'bold' | 'playful';
export type PostLength = 'short' | 'medium' | 'long';

export const POST_TONES: readonly PostTone[] = ['professional', 'friendly', 'bold', 'playful'];
export const POST_LENGTHS: readonly PostLength[] = ['short', 'medium', 'long'];

export type PostScene = {
  seconds: number;
  visual: string;
  onScreenText: string;
  voiceover: string;
};
export type PostSlide = { index: number; heading: string; body: string; visualNote: string };
export type PostFrame = { index: number; text: string; stickerPrompt: string; visualNote: string };

export type GeneratedPostVariant = {
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
  mediaBrief: string;
  scenes: PostScene[];
  coverTitle: string;
  slides: PostSlide[];
  ctaSlide: string;
  frames: PostFrame[];
  rationale: string;
  factual: boolean;
  groundingRefs: ContentAiGroundingRef[];
  /** Publishable caption ready to apply (hook + body + CTA + hashtags). */
  composedCaption: string;
  generic?: boolean;
};

export type PostFormatSpec = {
  channel: string;
  contentType: PostContentType;
  aspectRatio: string;
  captionMax: number;
  hashtagMax: number;
  note: string;
};

export type PostProductContext = {
  name: string;
  brandProductId: string | null;
  discoveredProductId: string | null;
  price: string | null;
  currency: string | null;
  discountPct: number | null;
};

export type GeneratedPostProposal = {
  source: 'ai' | 'template';
  contentType: PostContentType;
  variants: GeneratedPostVariant[];
  banner: string;
  runId: string | null;
  fallbackReason?: ContentAiFallbackReason;
  cached?: boolean;
  brandBudget?: BrandAiBudgetView | null;
  formatSpec: PostFormatSpec | null;
  product: PostProductContext | null;
  pillarName: string | null;
  grounded: boolean;
  warnings: string[];
};

type ApiPostVariant = {
  hook?: string;
  caption?: string;
  cta?: string;
  hashtags?: string[];
  media_brief?: string;
  scenes?: Array<{
    seconds?: number;
    visual?: string;
    on_screen_text?: string;
    voiceover?: string;
  }>;
  cover_title?: string;
  slides?: Array<{ index?: number; heading?: string; body?: string; visual_note?: string }>;
  cta_slide?: string;
  frames?: Array<{ index?: number; text?: string; sticker_prompt?: string; visual_note?: string }>;
  rationale?: string;
  factual?: boolean;
  grounding_refs?: ApiVariant['grounding_refs'];
  composed_caption?: string;
  generic?: boolean;
};

type ApiPostData = {
  source?: 'ai' | 'template';
  fallback_reason?: ContentAiFallbackReason | null;
  content_type?: string;
  cached?: boolean;
  brand_budget?: BrandAiBudgetView | null;
  run_id?: string | null;
  banner?: string;
  grounded?: boolean;
  warnings?: string[];
  variants?: ApiPostVariant[];
  format_spec?: {
    channel?: string;
    content_type?: string;
    aspect_ratio?: string;
    caption_max?: number;
    hashtag_max?: number;
    note?: string;
  } | null;
  product_context?: {
    name?: string | null;
    brand_product_id?: string | null;
    discovered_product_id?: string | null;
    price?: string | null;
    currency?: string | null;
    discount_pct?: number | null;
  } | null;
  strategy_context?: { pillar_name?: string | null; pillar_key?: string | null } | null;
};

export function normalizePostType(raw?: string | null): PostContentType {
  const v = (raw ?? '').trim().toUpperCase();
  if (v === 'VIDEO') return 'REEL';
  return (['POST', 'STATIC', 'REEL', 'CAROUSEL', 'STORY'] as const).includes(v as PostContentType)
    ? (v as PostContentType)
    : 'POST';
}

/** Publishable caption for a variant (same rules as the API's composed caption). */
export function composeVariantCaption(
  v: Pick<GeneratedPostVariant, 'hook' | 'caption' | 'cta' | 'hashtags' | 'frames'>,
  contentType: PostContentType,
): string {
  let body: string;
  if (contentType === 'STORY') {
    body = [v.frames.map((f) => f.text).join('\n'), v.cta].filter(Boolean).join('\n\n');
  } else {
    const head = v.hook && !v.caption.startsWith(v.hook) ? v.hook : '';
    const cta = v.cta && !v.caption.includes(v.cta) ? v.cta : '';
    body = [head, v.caption, cta].filter(Boolean).join('\n\n');
  }
  return [body, v.hashtags.join(' ')].filter(Boolean).join('\n\n');
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function mapPostProposal(
  data: ApiPostData | undefined,
  locale: string,
  fallbackType: PostContentType,
): GeneratedPostProposal | null {
  const contentType = normalizePostType(data?.content_type ?? fallbackType);
  const variants: GeneratedPostVariant[] = (data?.variants ?? []).map((v) => {
    const base = {
      hook: str(v.hook),
      caption: str(v.caption),
      cta: str(v.cta),
      hashtags: (v.hashtags ?? []).map((t) => String(t).trim()).filter(Boolean),
      mediaBrief: str(v.media_brief),
      scenes: (v.scenes ?? []).map((s) => ({
        seconds: Number(s.seconds) || 0,
        visual: str(s.visual),
        onScreenText: str(s.on_screen_text),
        voiceover: str(s.voiceover),
      })),
      coverTitle: str(v.cover_title),
      slides: (v.slides ?? []).map((s, i) => ({
        index: Number(s.index) || i + 1,
        heading: str(s.heading),
        body: str(s.body),
        visualNote: str(s.visual_note),
      })),
      ctaSlide: str(v.cta_slide),
      frames: (v.frames ?? []).map((f, i) => ({
        index: Number(f.index) || i + 1,
        text: str(f.text),
        stickerPrompt: str(f.sticker_prompt),
        visualNote: str(f.visual_note),
      })),
      rationale: str(v.rationale),
      factual: Boolean(v.factual),
      groundingRefs: mapRefs(v.grounding_refs),
      generic: v.generic,
    };
    return {
      ...base,
      composedCaption: str(v.composed_caption) || composeVariantCaption(base, contentType),
    };
  });
  const usable = variants.filter((v) => v.composedCaption || v.scenes.length || v.slides.length);
  if (!usable.length) return null;
  const source = data?.source === 'template' ? 'template' : 'ai';
  const reason = data?.fallback_reason ?? undefined;
  const spec = data?.format_spec;
  const product = data?.product_context;
  return {
    source,
    contentType,
    variants: usable,
    banner:
      source === 'template'
        ? templateBanner(locale, reason)
        : reviewBanner(locale, data?.banner ?? ''),
    runId: source === 'ai' ? (data?.run_id ?? null) : null,
    fallbackReason: source === 'template' ? reason : undefined,
    cached: Boolean(data?.cached),
    brandBudget: data?.brand_budget ?? null,
    formatSpec: spec
      ? {
          channel: str(spec.channel),
          contentType: normalizePostType(spec.content_type ?? contentType),
          aspectRatio: str(spec.aspect_ratio),
          captionMax: Number(spec.caption_max) || 0,
          hashtagMax: Number(spec.hashtag_max) || 0,
          note: str(spec.note),
        }
      : null,
    product: product?.name
      ? {
          name: product.name,
          brandProductId: product.brand_product_id ?? null,
          discoveredProductId: product.discovered_product_id ?? null,
          price: product.price ?? null,
          currency: product.currency ?? null,
          discountPct: product.discount_pct ?? null,
        }
      : null,
    pillarName: data?.strategy_context?.pillar_name ?? null,
    grounded: Boolean(data?.grounded),
    warnings: data?.warnings ?? [],
  };
}

const LOCAL_ASPECT: Record<PostContentType, string> = {
  POST: '4:5',
  STATIC: '4:5',
  CAROUSEL: '4:5',
  REEL: '9:16',
  STORY: '9:16',
};

/**
 * Realistic local template post for the slot's format (used when the API is unreachable for
 * AI reasons). Never states prices or claims; always shown with the template banner + reason.
 */
export function localPostProposal(input: {
  contentType: string;
  locale: string;
  brandName?: string;
  productName?: string | null;
  channel?: string;
  tone?: PostTone;
  variantCount?: number;
  reason?: ContentAiFallbackReason;
}): GeneratedPostProposal {
  const ar = isArLocale(input.locale);
  const type = normalizePostType(input.contentType);
  const brand = input.brandName?.trim() || (ar ? 'علامتنا' : 'our brand');
  const subject = input.productName?.trim() || brand;
  const tag = '#' + (brand.replace(/[^\p{L}\p{N}_]/gu, '') || 'brand');
  const cta = ar ? 'اكتشفوه الآن عبر الرابط في البايو' : 'Discover it now — link in bio';
  const n = Math.min(3, Math.max(1, input.variantCount ?? 2));
  const hooks = ar
    ? [
        'تعرّف على ' + subject,
        'هكذا يصير يومك أسهل مع ' + subject,
        'سؤال سريع: هل جرّبتم ' + subject + '؟',
      ]
    : [
        'Meet ' + subject,
        'This is how ' + subject + ' makes your day easier',
        'Quick question: have you tried ' + subject + '?',
      ];
  const variants: GeneratedPostVariant[] = [];
  for (let i = 0; i < n; i += 1) {
    const hook = hooks[i % hooks.length]!;
    const caption = ar
      ? hook + '. نشارككم لماذا يحبّه عملاؤنا وكيف يناسب روتينكم. شاركونا رأيكم في التعليقات.'
      : hook +
        '. Here is why customers love it and how it fits your routine. Tell us what you think in the comments.';
    const v: GeneratedPostVariant = {
      hook,
      caption,
      cta,
      hashtags: type === 'STORY' ? [] : [tag],
      mediaBrief:
        type === 'POST' || type === 'STATIC'
          ? ar
            ? 'صورة ' + subject + ' بمقاس ' + LOCAL_ASPECT[type] + ' بإضاءة طبيعية'
            : subject + ' photo, ' + LOCAL_ASPECT[type] + ', natural light'
          : '',
      scenes: [],
      coverTitle: '',
      slides: [],
      ctaSlide: '',
      frames: [],
      rationale: ar
        ? 'قالب محلي — عدّله ليناسب صوت علامتك قبل النشر.'
        : 'Local template — adapt it to your brand voice before publishing.',
      factual: false,
      groundingRefs: [],
      composedCaption: '',
    };
    if (type === 'REEL') {
      v.scenes = ar
        ? [
            {
              seconds: 2,
              visual: 'لقطة قريبة لـ' + subject + ' مع حركة سريعة',
              onScreenText: hook,
              voiceover: hook,
            },
            {
              seconds: 6,
              visual: 'استخدام ' + subject + ' في موقف يومي حقيقي',
              onScreenText: 'الاستخدام اليومي',
              voiceover: 'شوفوا كيف نستخدمه كل يوم.',
            },
            {
              seconds: 6,
              visual: 'تفاصيل المنتج عن قرب',
              onScreenText: 'التفاصيل اللي بتفرق',
              voiceover: 'التفاصيل الصغيرة هي اللي بتفرق.',
            },
            { seconds: 4, visual: 'لقطة نهائية مع الشعار', onScreenText: cta, voiceover: cta },
          ]
        : [
            {
              seconds: 2,
              visual: 'Close-up of ' + subject + ' with a quick move',
              onScreenText: hook,
              voiceover: hook,
            },
            {
              seconds: 6,
              visual: subject + ' in a real everyday moment',
              onScreenText: 'Everyday use',
              voiceover: 'Here is how we use it every day.',
            },
            {
              seconds: 6,
              visual: 'Detail shots up close',
              onScreenText: 'The details that matter',
              voiceover: 'It is the small details that make the difference.',
            },
            { seconds: 4, visual: 'End frame with logo', onScreenText: cta, voiceover: cta },
          ];
    } else if (type === 'CAROUSEL') {
      const heads = ar
        ? ['ما هو ' + subject + '؟', 'لماذا تحتاجه', 'كيف تستخدمه', 'نصيحة من فريقنا']
        : ['What is ' + subject + '?', 'Why you need it', 'How to use it', 'A tip from our team'];
      v.coverTitle = hook;
      v.slides = heads.map((heading, idx) => ({
        index: idx + 1,
        heading,
        body: ar
          ? 'نقطة قصيرة وواضحة تشرح الفكرة.'
          : 'One short, clear point that explains the idea.',
        visualNote: ar ? 'صورة المنتج بخلفية بسيطة' : 'Product photo on a clean background',
      }));
      v.ctaSlide = cta;
    } else if (type === 'STORY') {
      v.frames = [
        {
          index: 1,
          text: hook,
          stickerPrompt: ar ? 'استطلاع: جرّبتوه؟ نعم / لسا' : 'Poll: tried it? Yes / Not yet',
          visualNote: '',
        },
        {
          index: 2,
          text: ar ? 'شوفوا التفاصيل عن قرب' : 'See the details up close',
          stickerPrompt: '',
          visualNote: '',
        },
        {
          index: 3,
          text: ar ? 'شو رأيكم؟' : 'What do you think?',
          stickerPrompt: ar ? 'شريط تفاعل إيموجي' : 'Emoji slider',
          visualNote: '',
        },
        { index: 4, text: cta, stickerPrompt: ar ? 'ملصق رابط' : 'Link sticker', visualNote: '' },
      ];
    }
    v.composedCaption = composeVariantCaption(v, type);
    variants.push(v);
  }
  return {
    source: 'template',
    contentType: type,
    variants,
    banner: templateBanner(input.locale, input.reason),
    runId: null,
    fallbackReason: input.reason,
    formatSpec: {
      channel: input.channel?.split(',')[0]?.trim().toLowerCase() || 'instagram',
      contentType: type,
      aspectRatio: LOCAL_ASPECT[type],
      captionMax: 0,
      hashtagMax: 0,
      note: '',
    },
    product: input.productName
      ? {
          name: input.productName,
          brandProductId: null,
          discoveredProductId: null,
          price: null,
          currency: null,
          discountPct: null,
        }
      : null,
    pillarName: null,
    grounded: false,
    warnings: [],
  };
}

/**
 * Full format-aware post for a saved content slot. Stable Idempotency-Key (same payload in the
 * same minute replays one AI run, so double clicks never cost two credits) and one shared
 * in-flight request. AI-unavailable errors fall back to a local template with the reason.
 */
export async function generatePostForSlot(input: {
  contentId: string;
  contentType: string;
  locale: string;
  tone?: PostTone;
  length?: PostLength;
  variantCount?: number;
  brandName?: string;
  productName?: string | null;
  channel?: string;
}): Promise<GeneratedPostProposal> {
  const type = normalizePostType(input.contentType);
  const body = {
    tone: input.tone,
    length: input.length,
    language: input.locale,
    variant_count: Math.min(3, Math.max(1, input.variantCount ?? 2)),
  };
  const key = stableAiIdempotencyKey('post-' + input.contentId, body);
  const fresh = isRegenerate('post-' + input.contentId + ':' + JSON.stringify(body));
  const fallback = (reason: ContentAiFallbackReason) =>
    localPostProposal({
      contentType: type,
      locale: input.locale,
      brandName: input.brandName,
      productName: input.productName,
      channel: input.channel,
      tone: input.tone,
      variantCount: body.variant_count,
      reason,
    });
  try {
    const res = await dedupeInflight(key, () =>
      api<{ data?: ApiPostData }>('/api/v1/content/' + input.contentId + '/ai/generate-post', {
        method: 'POST',
        headers: { 'Idempotency-Key': key, ...(fresh ? { 'x-oma-ai-fresh': '1' } : {}) },
        body: JSON.stringify(body),
      }),
    );
    return mapPostProposal(res.data, input.locale, type) ?? fallback('empty_result');
  } catch (err) {
    const reason = fallbackReasonFor(err);
    if (reason) return fallback(reason);
    throw err;
  }
}

/** Internal production notes (script / slides / frames / media brief) for the post's team. */
export function postProductionNotes(
  variant: GeneratedPostVariant,
  contentType: PostContentType,
  locale: string,
): string {
  const ar = isArLocale(locale);
  const lines: string[] = [
    ar ? '🎬 خطة إنتاج المنشور (اقتراح ذكاء اصطناعي)' : '🎬 Post production plan (AI proposal)',
  ];
  if (contentType === 'REEL') {
    lines.push((ar ? 'الهوك (أول ثانيتين): ' : 'Hook (first 2s): ') + variant.hook);
    let t = 0;
    variant.scenes.forEach((s, i) => {
      const from = t;
      t += s.seconds;
      lines.push(
        (ar ? 'مشهد ' : 'Scene ') +
          (i + 1) +
          ' (' +
          from +
          '–' +
          t +
          's): ' +
          s.visual +
          (s.onScreenText ? (ar ? ' | نص الشاشة: ' : ' | On-screen: ') + s.onScreenText : '') +
          (s.voiceover ? (ar ? ' | التعليق الصوتي: ' : ' | Voiceover: ') + s.voiceover : ''),
      );
    });
  } else if (contentType === 'CAROUSEL') {
    lines.push((ar ? 'الغلاف: ' : 'Cover: ') + variant.coverTitle);
    for (const s of variant.slides) {
      lines.push(
        (ar ? 'شريحة ' : 'Slide ') +
          s.index +
          ': ' +
          s.heading +
          (s.body ? ' — ' + s.body : '') +
          (s.visualNote ? (ar ? ' | الصورة: ' : ' | Visual: ') + s.visualNote : ''),
      );
    }
    lines.push((ar ? 'شريحة الدعوة: ' : 'CTA slide: ') + variant.ctaSlide);
  } else if (contentType === 'STORY') {
    for (const f of variant.frames) {
      lines.push(
        (ar ? 'إطار ' : 'Frame ') +
          f.index +
          ': ' +
          f.text +
          (f.stickerPrompt ? (ar ? ' | ملصق: ' : ' | Sticker: ') + f.stickerPrompt : '') +
          (f.visualNote ? (ar ? ' | الصورة: ' : ' | Visual: ') + f.visualNote : ''),
      );
    }
  }
  if (variant.mediaBrief) lines.push((ar ? 'وصف الوسائط: ' : 'Media brief: ') + variant.mediaBrief);
  if (variant.rationale) lines.push((ar ? 'لماذا: ' : 'Why: ') + variant.rationale);
  return lines.filter(Boolean).join('\n');
}

/* ── Generation context (top examples + weekly-pick reason + audience question) ── */

export type GenerationContextView = {
  examples: Array<{
    content_id: string;
    tier: 'same_format' | 'same_platform' | 'brand';
    channel: string;
    format: string | null;
    score: number;
    hook: string;
    metrics: string;
    why: string;
  }>;
  pick: {
    reasons: Array<{ code: string; label: { en: string; ar: string } }>;
    recommended_format: string | null;
    week_start: string | null;
  } | null;
  listening: { kind: 'question' | 'topic'; text: string; mentions: number } | null;
};

/** What the next generation will lean on. Failures are silent: the panel just stays hidden. */
export async function fetchGenerationContext(
  contentId: string,
  locale: string,
): Promise<GenerationContextView | null> {
  try {
    const res = await api<{ data?: GenerationContextView }>(
      '/api/v1/content/' +
        encodeURIComponent(contentId) +
        '/ai/generation-context?language=' +
        (isArLocale(locale) ? 'ar' : 'en'),
    );
    return res.data ?? null;
  } catch {
    return null;
  }
}

export type BasedOnItem = {
  kind: 'examples' | 'reason' | 'format' | 'question' | 'topic';
  text: string;
};

/** Items for "سيتم الاعتماد على: …" (null-safe; empty when nothing will be used). */
export function basedOnItems(ctx: GenerationContextView | null, locale: string): BasedOnItem[] {
  if (!ctx) return [];
  const lang = isArLocale(locale) ? 'ar' : 'en';
  const out: BasedOnItem[] = [];
  const reasons = ctx.pick?.reasons ?? [];
  if (reasons.length) {
    out.push({ kind: 'reason', text: reasons.map((r) => r.label[lang]).join(' · ') });
  }
  if (ctx.pick?.recommended_format) out.push({ kind: 'format', text: ctx.pick.recommended_format });
  if (ctx.listening) out.push({ kind: ctx.listening.kind, text: ctx.listening.text });
  if (ctx.examples.length) out.push({ kind: 'examples', text: String(ctx.examples.length) });
  return out;
}
