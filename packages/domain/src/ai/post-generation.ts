import { z } from 'zod';
import type { BrandContext } from './brand-context';
import {
  AI_CONTRACT_SCHEMA_VERSION,
  FIGURE_PATTERN,
  HASHTAG_PATTERN,
  MAX_GROUNDING_REFS,
  contractText,
  parseAiOutput,
  proposalEnvelope,
  toProviderJsonSchema,
} from './contracts';
import {
  allowedGroundingRefs,
  bannedMatches,
  resolveGroundingRefs,
  type GroundedOutput,
} from './grounding';
import type { FormatSpec, PostContentType } from './generation';
import { matchesLanguage, type AiOutputLanguage } from './language';
import { AI_PROPOSAL_BANNER } from './proposal';
import type { ProductContentContext, StrategyContentContext } from '../strategy/content-context';

/**
 * Content loop phase 2: full, format-aware post generation for one planned slot.
 * One strict contract per format (POST/STATIC, REEL, CAROUSEL, STORY) so the model returns
 * production-ready structure (hook, scenes, slides, frames) instead of a flat caption.
 */

export const POST_TONES = ['professional', 'friendly', 'bold', 'playful'] as const;
export type PostTone = (typeof POST_TONES)[number];

export const POST_GENERATION_DEFAULT_VARIANTS = 2;
export const POST_GENERATION_MAX_VARIANTS = 3;
export const POST_GENERATION_CONTRACT_ID = 'content.post' as const;
export const POST_GENERATION_PROMPT_ID = 'oma.post_generation';
export const POST_GENERATION_PROMPT_VERSION = '1';

export function normalizePostTone(raw?: string | null): PostTone | null {
  const v = (raw ?? '').trim().toLowerCase();
  return (POST_TONES as readonly string[]).includes(v) ? (v as PostTone) : null;
}

export function clampPostVariantCount(raw?: number | string | null): number {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (n == null || !Number.isFinite(n)) return POST_GENERATION_DEFAULT_VARIANTS;
  return Math.min(POST_GENERATION_MAX_VARIANTS, Math.max(1, Math.round(n)));
}

/**
 * Output token budget for one structured post call. Structured Reel/Carousel scripts in
 * Arabic are long (Arabic tokenizes ~2x English), so they get 2200–3000 tokens.
 */
export function postGenerationMaxOutputTokens(
  contentType: PostContentType,
  language: AiOutputLanguage,
  variantCount: number = POST_GENERATION_DEFAULT_VARIANTS,
): number {
  const structured = contentType === 'REEL' || contentType === 'CAROUSEL';
  let budget = structured ? 2200 : 1600;
  if (language === 'ar') budget += 400;
  if (variantCount >= 3) budget += 400;
  return Math.min(3000, budget);
}

export type PostContractOptions = {
  spec: FormatSpec;
  /** Max caption characters (channel + requested length). */
  maxChars: number;
  variantCount?: number;
  language?: AiOutputLanguage;
  allowedRefs?: readonly string[];
  languageIgnore?: readonly string[];
};

const line = (max: number) => contractText(max);
const hashtag = z.string().trim().regex(HASHTAG_PATTERN, 'must be a single hashtag');
const rationale = z.string().trim().max(400);
const groundingRefs = z.array(z.string().trim().min(1).max(40)).max(MAX_GROUNDING_REFS);

function variantShape(type: PostContentType, opts: PostContractOptions) {
  const { spec } = opts;
  const caption = line(Math.max(1, opts.maxChars));
  const tags = z.array(hashtag).max(Math.max(0, spec.hashtagMax));
  const common = { rationale, factual: z.boolean(), groundingRefs };
  if (type === 'REEL') {
    const reel = spec.reel ?? { minScenes: 3, maxScenes: 7 };
    return z.strictObject({
      hook: line(160),
      scenes: z
        .array(
          z.strictObject({
            seconds: z.number().int().min(1).max(60),
            visual: line(300),
            onScreenText: z.string().trim().max(120),
            voiceover: z.string().trim().max(400),
          }),
        )
        .min(Math.min(2, reel.minScenes))
        .max(reel.maxScenes + 1),
      caption,
      cta: line(160),
      hashtags: tags,
      ...common,
    });
  }
  if (type === 'CAROUSEL') {
    const c = spec.carousel ?? { minSlides: 2, maxSlides: 10 };
    return z.strictObject({
      coverTitle: line(120),
      slides: z
        .array(
          z.strictObject({
            index: z.number().int().min(1).max(20),
            heading: line(120),
            body: z.string().trim().max(400),
            visualNote: z.string().trim().max(300),
          }),
        )
        .min(Math.max(1, c.minSlides - 1))
        .max(c.maxSlides),
      ctaSlide: line(200),
      caption,
      hashtags: tags,
      ...common,
    });
  }
  if (type === 'STORY') {
    const s = spec.story ?? { minFrames: 2, maxFrames: 6, frameTextMax: 120 };
    return z.strictObject({
      frames: z
        .array(
          z.strictObject({
            index: z.number().int().min(1).max(10),
            text: line(s.frameTextMax),
            stickerPrompt: z.string().trim().max(160),
            visualNote: z.string().trim().max(300),
          }),
        )
        .min(s.minFrames)
        .max(s.maxFrames),
      cta: line(120),
      ...common,
    });
  }
  return z.strictObject({
    hook: line(200),
    caption,
    cta: line(200),
    hashtags: tags,
    mediaBrief: z.string().trim().max(400),
    ...common,
  });
}

/** Everything a viewer reads in a variant (moderation, language and figure checks). */
export function postVariantPublicText(variant: Record<string, unknown>): string {
  const parts: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) parts.push(v.trim());
  };
  for (const key of ['hook', 'coverTitle', 'caption', 'cta', 'ctaSlide']) push(variant[key]);
  for (const s of (variant.scenes as Array<Record<string, unknown>> | undefined) ?? []) {
    push(s.onScreenText);
    push(s.voiceover);
  }
  for (const s of (variant.slides as Array<Record<string, unknown>> | undefined) ?? []) {
    push(s.heading);
    push(s.body);
  }
  for (const f of (variant.frames as Array<Record<string, unknown>> | undefined) ?? []) {
    push(f.text);
    push(f.stickerPrompt);
  }
  return parts.join('\n');
}

/** Strict per-format contract for full post generation (provider JSON schema derives from it). */
export function postGenerationSchema(type: PostContentType, opts: PostContractOptions) {
  const n = clampPostVariantCount(opts.variantCount);
  const allowed = opts.allowedRefs ? new Set(opts.allowedRefs) : null;
  const variant = variantShape(type, opts).superRefine((v, ctx) => {
    const refs = (v as { groundingRefs: string[] }).groundingRefs;
    for (const [i, ref] of refs.entries()) {
      if (allowed && !allowed.has(ref)) {
        ctx.addIssue({
          code: 'custom',
          path: ['groundingRefs', i],
          message: allowed.size
            ? 'unknown grounding ref "' + ref + '"; use only ids shown in the brand context'
            : 'unknown grounding ref "' + ref + '"; no brand facts are available, so cite none',
        });
      }
    }
    if ((v as { factual: boolean }).factual && refs.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['groundingRefs'],
        message: 'a factual variant must cite at least one grounding ref, or drop the fact',
      });
    }
    const text = postVariantPublicText(v as Record<string, unknown>);
    if (refs.length === 0 && FIGURE_PATTERN.test(text)) {
      ctx.addIssue({
        code: 'custom',
        path: ['caption'],
        message: 'prices and percentages need a grounding ref; remove the figure or cite it',
      });
    }
    if (opts.language && !matchesLanguage(text, opts.language, opts.languageIgnore ?? [])) {
      ctx.addIssue({
        code: 'custom',
        path: ['caption'],
        message: 'text must be written in ' + (opts.language === 'ar' ? 'Arabic' : 'English'),
      });
    }
  });
  return z.strictObject({
    ...proposalEnvelope,
    language: opts.language ? z.literal(opts.language) : proposalEnvelope.language,
    contentType: z.literal(type),
    variants: z.array(variant).min(1).max(n),
    warnings: z.array(z.string().trim().max(200)).max(10),
  });
}

export type PostScene = {
  seconds: number;
  visual: string;
  onScreenText: string;
  voiceover: string;
};
export type PostSlide = { index: number; heading: string; body: string; visualNote: string };
export type PostFrame = { index: number; text: string; stickerPrompt: string; visualNote: string };

/** One generated post variant in a single shape (fields not used by the format are empty). */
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
  groundingRefs: string[];
};

export type PostGenerationOutput = {
  promptId: string;
  promptVersion: string;
  schemaVersion: typeof AI_CONTRACT_SCHEMA_VERSION;
  language: AiOutputLanguage;
  sourceVersion: string;
  banner: typeof AI_PROPOSAL_BANNER;
  contentType: PostContentType;
  variants: GeneratedPostVariant[];
  warnings: string[];
};

export function normalizePostVariant(raw: Record<string, unknown>): GeneratedPostVariant {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    hook: str(raw.hook),
    caption: str(raw.caption),
    cta: str(raw.cta),
    hashtags: arr<string>(raw.hashtags)
      .map((t) => String(t).trim())
      .filter(Boolean)
      .map((t) => (t.startsWith('#') ? t : '#' + t)),
    mediaBrief: str(raw.mediaBrief),
    scenes: arr<PostScene>(raw.scenes),
    coverTitle: str(raw.coverTitle),
    slides: arr<PostSlide>(raw.slides),
    ctaSlide: str(raw.ctaSlide),
    frames: arr<PostFrame>(raw.frames),
    rationale: str(raw.rationale),
    factual: Boolean(raw.factual),
    groundingRefs: arr<string>(raw.groundingRefs),
  };
}

/** Per-call contract: strict schema narrowed to the format, channel, language and refs. */
export function buildPostContract(input: {
  contentType: PostContentType;
  spec: FormatSpec;
  maxChars: number;
  brand: BrandContext;
  language: AiOutputLanguage;
  variantCount?: number;
  extraLanguageIgnore?: readonly string[];
}) {
  const schema = postGenerationSchema(input.contentType, {
    spec: input.spec,
    maxChars: input.maxChars,
    variantCount: input.variantCount,
    language: input.language,
    allowedRefs: allowedGroundingRefs(input.brand),
    languageIgnore: [input.brand.brandName, ...(input.extraLanguageIgnore ?? [])].filter(Boolean),
  });
  return {
    contractId: POST_GENERATION_CONTRACT_ID,
    schemaVersion: AI_CONTRACT_SCHEMA_VERSION,
    schema,
    jsonSchema: () => toProviderJsonSchema(schema),
    parse: (raw: unknown) => {
      const parsed = parseAiOutput(schema, raw);
      if (!parsed.ok) return parsed;
      const value = parsed.value as Record<string, unknown> & {
        variants: Record<string, unknown>[];
      };
      return {
        ok: true as const,
        value: {
          ...(value as unknown as Omit<PostGenerationOutput, 'variants'>),
          variants: value.variants.map(normalizePostVariant),
        } as PostGenerationOutput,
      };
    },
  };
}

/**
 * Drops variants that use a banned word or rejected claim anywhere (hook, scenes, slides,
 * frames, caption) and banned hashtags. Never rewrites text; callers refuse when none is left.
 */
export function moderatePostGeneration(
  value: PostGenerationOutput,
  brand: BrandContext,
): GroundedOutput<PostGenerationOutput> {
  const warnings = [...value.warnings];
  const kept: GeneratedPostVariant[] = [];
  let dropped = 0;
  for (const variant of value.variants) {
    const matches = bannedMatches(postVariantPublicText(variant), brand);
    if (matches.length) {
      dropped += 1;
      warnings.push('banned_claim:' + matches[0]);
      continue;
    }
    kept.push({
      ...variant,
      hashtags: variant.hashtags.filter((tag) => !bannedMatches(tag, brand).length),
    });
  }
  return {
    value: { ...value, variants: kept },
    grounded: brand.usedApprovedProfile,
    refs: resolveGroundingRefs(
      kept.flatMap((v) => v.groundingRefs),
      brand,
    ),
    warnings: [...new Set(warnings)],
    dropped,
  };
}

/** Publishable caption for a variant (hook + body + CTA + hashtags), within the caption limit. */
export function composePostCaption(
  variant: GeneratedPostVariant,
  contentType: PostContentType,
  captionMax?: number,
): string {
  const tags = variant.hashtags.join(' ');
  let body: string;
  if (contentType === 'STORY') {
    body = [variant.frames.map((f) => f.text).join('\n'), variant.cta].filter(Boolean).join('\n\n');
  } else {
    const head = variant.hook && !variant.caption.startsWith(variant.hook) ? variant.hook : '';
    const cta = variant.cta && !variant.caption.includes(variant.cta) ? variant.cta : '';
    body = [head, variant.caption, cta].filter(Boolean).join('\n\n');
  }
  const full = [body, tags].filter(Boolean).join('\n\n');
  if (!captionMax || full.length <= captionMax) return full;
  return body.length <= captionMax ? body : body.slice(0, Math.max(1, captionMax - 1)) + '…';
}

function hashtagFor(name: string): string {
  const cleaned = name.replace(/[^\p{L}\p{N}_]/gu, '');
  return '#' + (cleaned || 'brand');
}

const TONE_OPENERS: Record<PostTone, { ar: string; en: string }> = {
  professional: { ar: 'تعرّف على', en: 'Meet' },
  friendly: { ar: 'جرّبتوا', en: 'Have you tried' },
  bold: { ar: 'لا تفوّت', en: "Don't miss" },
  playful: { ar: 'خمّنوا شو وصل؟', en: 'Guess what just landed?' },
};

/**
 * Template post for one format. Used by the test adapter and as the server-side fallback when
 * live AI is unavailable (no credits charged). Never states prices, numbers or claims.
 */
export function deterministicPostGeneration(input: {
  contentType: PostContentType;
  spec: FormatSpec;
  language: AiOutputLanguage;
  brand: BrandContext;
  product?: ProductContentContext | null;
  strategy?: StrategyContentContext | null;
  tone?: PostTone | null;
  variantCount?: number;
  maxChars: number;
  promptId?: string;
  promptVersion?: string;
}): PostGenerationOutput {
  const ar = input.language === 'ar';
  const brand = input.brand.brandName || (ar ? 'علامتنا' : 'our brand');
  const subject = input.product?.name?.trim() || brand;
  const tone = input.tone ?? 'friendly';
  const opener = TONE_OPENERS[tone][ar ? 'ar' : 'en'];
  const pillar = input.strategy?.pillar_name?.trim();
  const ctaText =
    input.strategy?.cta?.trim() ||
    (ar ? 'اكتشفوه الآن عبر الرابط في البايو' : 'Discover it now — link in bio');
  const tagSet = input.spec.hashtagMax > 0 ? [hashtagFor(brand)] : [];
  if (input.product?.name && input.spec.hashtagMax > 1) tagSet.push(hashtagFor(input.product.name));
  const clip = (t: string, max: number) =>
    t.length <= max ? t : t.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
  const angles = ar
    ? ['زاوية الفائدة اليومية', 'زاوية التجربة الحقيقية', 'زاوية السؤال والتفاعل']
    : ['Everyday benefit angle', 'Real-life experience angle', 'Question & engagement angle'];
  const n = clampPostVariantCount(input.variantCount);
  const variants: GeneratedPostVariant[] = [];
  for (let i = 0; i < n; i += 1) {
    const angle = angles[i % angles.length]!;
    const hook = ar
      ? i === 0
        ? opener + ' ' + subject
        : i === 1
          ? 'هكذا يصير يومك أسهل مع ' + subject
          : 'سؤال سريع: هل جرّبتم ' + subject + '؟'
      : i === 0
        ? opener + ' ' + subject
        : i === 1
          ? 'This is how ' + subject + ' makes your day easier'
          : 'Quick question: have you tried ' + subject + '?';
    const caption = clip(
      ar
        ? hook +
            '. ' +
            (pillar ? 'ضمن ' + pillar + '، ' : '') +
            'نشارككم لماذا يحبّه عملاؤنا وكيف يناسب روتينكم. شاركونا رأيكم في التعليقات.'
        : hook +
            '. ' +
            (pillar ? 'Part of ' + pillar + ': ' : '') +
            'here is why customers love it and how it fits your routine. Tell us what you think in the comments.',
      input.maxChars,
    );
    const base: GeneratedPostVariant = {
      hook: clip(hook, 150),
      caption,
      cta: clip(ctaText, 150),
      hashtags: tagSet,
      mediaBrief: '',
      scenes: [],
      coverTitle: '',
      slides: [],
      ctaSlide: '',
      frames: [],
      rationale: ar
        ? 'قالب جاهز (' + angle + ') — عدّله ليناسب صوت علامتك قبل النشر.'
        : 'Template (' + angle + ') — adapt it to your brand voice before publishing.',
      factual: false,
      groundingRefs: [],
    };
    if (input.contentType === 'REEL') {
      const scenes = ar
        ? [
            {
              visual: 'لقطة قريبة لـ' + subject + ' مع حركة سريعة',
              onScreenText: hook,
              voiceover: hook,
            },
            {
              visual: 'استخدام ' + subject + ' في موقف يومي حقيقي',
              onScreenText: 'الاستخدام اليومي',
              voiceover: 'شوفوا كيف نستخدمه كل يوم.',
            },
            {
              visual: 'تفاصيل المنتج والملمس عن قرب',
              onScreenText: 'التفاصيل اللي بتفرق',
              voiceover: 'التفاصيل الصغيرة هي اللي بتفرق.',
            },
            {
              visual: 'لقطة نهائية مع الشعار والدعوة للإجراء',
              onScreenText: clip(ctaText, 100),
              voiceover: ctaText,
            },
          ]
        : [
            {
              visual: 'Close-up of ' + subject + ' with a quick move',
              onScreenText: hook,
              voiceover: hook,
            },
            {
              visual: subject + ' used in a real everyday moment',
              onScreenText: 'Everyday use',
              voiceover: 'Here is how we use it every day.',
            },
            {
              visual: 'Detail shots: texture and finish up close',
              onScreenText: 'The details that matter',
              voiceover: 'It is the small details that make the difference.',
            },
            {
              visual: 'End frame with logo and call to action',
              onScreenText: clip(ctaText, 100),
              voiceover: ctaText,
            },
          ];
      const seconds = [2, 6, 6, 4];
      base.scenes = scenes.map((s, idx) => ({
        seconds: seconds[idx]!,
        visual: clip(s.visual, 280),
        onScreenText: clip(s.onScreenText, 110),
        voiceover: clip(s.voiceover, 380),
      }));
    } else if (input.contentType === 'CAROUSEL') {
      const count = Math.max(
        input.spec.carousel?.minSlides ?? 2,
        Math.min(4, input.spec.carousel?.maxSlides ?? 4),
      );
      const ideas = ar
        ? ['ما هو ' + subject + '؟', 'لماذا تحتاجه', 'كيف تستخدمه', 'نصيحة من فريقنا']
        : ['What is ' + subject + '?', 'Why you need it', 'How to use it', 'A tip from our team'];
      base.coverTitle = clip(hook, 110);
      base.slides = Array.from({ length: count }, (_, idx) => ({
        index: idx + 1,
        heading: clip(ideas[idx % ideas.length]!, 110),
        body: ar
          ? 'نقطة قصيرة وواضحة تشرح الفكرة.'
          : 'One short, clear point that explains the idea.',
        visualNote: ar ? 'صورة المنتج بخلفية بسيطة' : 'Product photo on a clean background',
      }));
      base.ctaSlide = clip(ctaText, 190);
    } else if (input.contentType === 'STORY') {
      base.frames = [
        {
          text: hook,
          sticker: ar ? 'استطلاع: جرّبتوه؟ نعم / لسا' : 'Poll: tried it? Yes / Not yet',
        },
        { text: ar ? 'شوفوا التفاصيل عن قرب' : 'See the details up close', sticker: '' },
        {
          text: ar ? 'شو رأيكم؟' : 'What do you think?',
          sticker: ar ? 'شريط تفاعل إيموجي' : 'Emoji slider',
        },
        { text: clip(ctaText, 110), sticker: ar ? 'ملصق رابط' : 'Link sticker' },
      ]
        .slice(0, Math.max(input.spec.story?.minFrames ?? 2, 4))
        .map((f, idx) => ({
          index: idx + 1,
          text: clip(f.text, input.spec.story?.frameTextMax ?? 120),
          stickerPrompt: f.sticker,
          visualNote: ar
            ? 'خلفية عمودية بصورة المنتج'
            : 'Vertical background with the product photo',
        }));
      base.hashtags = [];
    } else {
      base.mediaBrief = ar
        ? 'صورة ' + subject + ' بمقاس ' + input.spec.aspectRatio + ' بإضاءة طبيعية'
        : subject + ' photo, ' + input.spec.aspectRatio + ', natural light';
    }
    variants.push(base);
  }
  return {
    promptId: input.promptId ?? POST_GENERATION_PROMPT_ID,
    promptVersion: input.promptVersion ?? POST_GENERATION_PROMPT_VERSION,
    schemaVersion: AI_CONTRACT_SCHEMA_VERSION,
    language: input.language,
    sourceVersion: input.brand.profileVersionId ?? 'none',
    banner: AI_PROPOSAL_BANNER,
    contentType: input.contentType,
    variants,
    warnings: [],
  };
}

/** The variant in the strict per-format JSON shape (what the provider returns). */
export function postVariantForContract(
  variant: GeneratedPostVariant,
  contentType: PostContentType,
): Record<string, unknown> {
  const common = {
    rationale: variant.rationale,
    factual: variant.factual,
    groundingRefs: variant.groundingRefs,
  };
  if (contentType === 'REEL') {
    return {
      hook: variant.hook,
      scenes: variant.scenes,
      caption: variant.caption,
      cta: variant.cta,
      hashtags: variant.hashtags,
      ...common,
    };
  }
  if (contentType === 'CAROUSEL') {
    return {
      coverTitle: variant.coverTitle,
      slides: variant.slides,
      ctaSlide: variant.ctaSlide,
      caption: variant.caption,
      hashtags: variant.hashtags,
      ...common,
    };
  }
  if (contentType === 'STORY') return { frames: variant.frames, cta: variant.cta, ...common };
  return {
    hook: variant.hook,
    caption: variant.caption,
    cta: variant.cta,
    hashtags: variant.hashtags,
    mediaBrief: variant.mediaBrief,
    ...common,
  };
}

/** Raw provider-shaped output (contract JSON) for an already normalized result. */
export function postOutputForContract(value: PostGenerationOutput): Record<string, unknown> {
  return {
    ...value,
    variants: value.variants.map((v) => postVariantForContract(v, value.contentType)),
  };
}
