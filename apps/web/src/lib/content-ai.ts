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
};

export type ContentAiFallbackReason =
  'ai_not_configured' | 'ai_disabled' | 'billing' | 'no_brand' | 'empty_result';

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
  if (code === 'BILLING_NOT_ENABLED') return 'billing';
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
  try {
    const res = await dedupeInflight(key, () =>
      api<{ data?: ApiProposalData }>(`/api/v1/brands/${input.brandId}/ai/generate`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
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
