import { getPrisma, tenantWhere } from '@oma/db';
import {
  DomainError,
  buildPostContract,
  clampPostVariantCount,
  composePostCaption,
  deterministicPostGeneration,
  formatSpec,
  isAiAnalysisAvailable,
  lengthBudget,
  moderatePostGeneration,
  normalizePostContentType,
  normalizePostTone,
  postGenerationMaxOutputTokens,
  postOutputForContract,
  type BrandContext,
  type ContentLength,
  type FormatSpec,
  type GeneratedPostVariant,
  type PostContentType,
  type PostGenerationOutput,
  type ProductContentContext,
  type ResolvedGroundingRef,
  type StrategyContentContext,
} from '@oma/domain';
import { buildPostGenerationPrompt } from '@oma/ai';
import { loadBrandContext } from './brand-context.service';
import { runStructuredGeneration } from './structured-run';
import { loadStrategyContentContext } from './strategy-content-context.service';
import { generationContextView, loadGenerationContext } from './generation-context.service';
import {
  loadContentProductLink,
  loadProductContentContext,
  withProductGroundingRef,
} from './product-content-context.service';

export type PostFallbackReason =
  'ai_not_configured' | 'ai_disabled' | 'billing' | 'budget' | 'brand_budget' | 'empty_result';

const LENGTHS: readonly ContentLength[] = ['short', 'medium', 'long'];

function languageOf(input?: string | null): 'en' | 'ar' {
  return (input ?? '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

/** Errors that degrade to a template post (the user keeps working, no credit charged). */
export function postFallbackReasonFor(err: unknown): PostFallbackReason | null {
  if (!(err instanceof DomainError)) return null;
  switch (err.code) {
    case 'AI_NOT_CONFIGURED':
      return 'ai_not_configured';
    case 'AI_DISABLED':
      return 'ai_disabled';
    case 'PLAN_FEATURE_REQUIRED':
    case 'BILLING_NOT_ENABLED':
      return 'billing';
    case 'BUDGET_EXCEEDED':
      return 'budget';
    case 'BRAND_AI_BUDGET_EXCEEDED':
      return 'brand_budget';
    default:
      return null;
  }
}

function variantView(
  variant: GeneratedPostVariant,
  contentType: PostContentType,
  spec: FormatSpec,
  refs: ResolvedGroundingRef[],
  brand: BrandContext,
) {
  const byRef = new Map(refs.map((r) => [r.ref, r]));
  return {
    hook: variant.hook,
    caption: variant.caption,
    cta: variant.cta,
    hashtags: variant.hashtags,
    media_brief: variant.mediaBrief,
    scenes: variant.scenes.map((s) => ({
      seconds: s.seconds,
      visual: s.visual,
      on_screen_text: s.onScreenText,
      voiceover: s.voiceover,
    })),
    cover_title: variant.coverTitle,
    slides: variant.slides.map((s) => ({
      index: s.index,
      heading: s.heading,
      body: s.body,
      visual_note: s.visualNote,
    })),
    cta_slide: variant.ctaSlide,
    frames: variant.frames.map((f) => ({
      index: f.index,
      text: f.text,
      sticker_prompt: f.stickerPrompt,
      visual_note: f.visualNote,
    })),
    rationale: variant.rationale,
    factual: variant.factual,
    grounding_refs: variant.groundingRefs
      .map((ref) => byRef.get(ref))
      .filter((r): r is ResolvedGroundingRef => Boolean(r)),
    /** Ready-to-apply publishable caption (hook + body + CTA + hashtags, within the limit). */
    composed_caption: composePostCaption(variant, contentType, spec.captionMax),
    ...(brand.usedApprovedProfile ? {} : { generic: true }),
  };
}

function formatSpecView(spec: FormatSpec) {
  return {
    channel: spec.channel,
    content_type: spec.contentType,
    aspect_ratio: spec.aspectRatio,
    caption_max: spec.captionMax,
    hashtag_max: spec.hashtagMax,
    recommended_hashtags: spec.recommendedHashtags,
    note: spec.note,
    reel: spec.reel
      ? {
          min_seconds: spec.reel.minSeconds,
          max_seconds: spec.reel.maxSeconds,
          recommended_seconds: spec.reel.recommendedSeconds,
          min_scenes: spec.reel.minScenes,
          max_scenes: spec.reel.maxScenes,
        }
      : null,
    carousel: spec.carousel
      ? {
          min_slides: spec.carousel.minSlides,
          max_slides: spec.carousel.maxSlides,
          recommended_slides: spec.carousel.recommendedSlides,
        }
      : null,
    story: spec.story
      ? {
          min_frames: spec.story.minFrames,
          max_frames: spec.story.maxFrames,
          recommended_frames: spec.story.recommendedFrames,
          frame_text_max: spec.story.frameTextMax,
        }
      : null,
  };
}

function productView(product: ProductContentContext | null) {
  if (!product) return null;
  return {
    brand_product_id: product.brand_product_id,
    discovered_product_id: product.discovered_product_id,
    name: product.name,
    category: product.category,
    price: product.price,
    currency: product.currency,
    discount_pct: product.discount_pct,
    availability: product.availability,
    media_count: product.media_count,
  };
}

function strategyView(strategy: StrategyContentContext | null) {
  if (!strategy) return null;
  return {
    strategy_version_id: strategy.strategy_version_id,
    pillar_key: strategy.pillar_key,
    pillar_name: strategy.pillar_name,
    target_keyword: strategy.target_keyword,
  };
}

/**
 * Content loop phase 2: full, format-aware post for one planned content slot.
 * Loads the post (format, channel, strategy pillar, product link), the product facts and the
 * approved strategy context, runs the strict per-format contract and moderates the result.
 * When live AI is unavailable (not configured, disabled, plan or budget) it returns a clearly
 * marked template post instead (source=template, fallback_reason, no credit charged).
 */
export async function generatePostForContent(input: {
  tenantId: string;
  actorUserId: string;
  contentId: string;
  tone?: string;
  length?: string;
  language?: string;
  variantCount?: number | string;
  idempotencyKey?: string;
  correlationId?: string;
  /** Skip the short-lived result cache (the "regenerate" button). */
  fresh?: boolean;
  /** Overrides the measured hook guidance (A/B tests pin one hook per variant). */
  hookGuidance?: string | null;
}) {
  const item = await getPrisma().contentItem.findFirst({
    where: tenantWhere(input.tenantId, { id: input.contentId }),
    select: {
      id: true,
      brandId: true,
      channel: true,
      contentType: true,
      pillarKey: true,
      plannedAt: true,
      scheduledAt: true,
      strategyVersionId: true,
      brandProductId: true,
      discoveredProductId: true,
      briefId: true,
      titleEn: true,
      titleAr: true,
      captionEn: true,
      captionAr: true,
      archivedAt: true,
    },
  });
  if (!item) throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
  if (item.archivedAt) {
    throw new DomainError('CONFLICT_STATE', 'Content is archived', 409, 'errors.conflict_state');
  }

  const baseBrand = await loadBrandContext(input.tenantId, item.brandId);
  const language = languageOf(input.language ?? baseBrand.languages[0]);
  const contentType = normalizePostContentType(item.contentType);
  const spec = formatSpec(item.channel, contentType);
  const length = LENGTHS.includes(input.length as ContentLength)
    ? (input.length as ContentLength)
    : undefined;
  const tone = normalizePostTone(input.tone);
  const variantCount = clampPostVariantCount(input.variantCount);
  const maxChars = lengthBudget(length, spec);

  const [strategy, link] = await Promise.all([
    loadStrategyContentContext(input.tenantId, item.brandId, item.id, language),
    loadContentProductLink(input.tenantId, item.brandId, item.id),
  ]);
  const product = await loadProductContentContext(input.tenantId, item.brandId, { link });
  const brand = withProductGroundingRef(baseBrand, product);
  const title =
    (language === 'ar' ? item.titleAr || item.titleEn : item.titleEn || item.titleAr) ?? '';
  const caption =
    (language === 'ar' ? item.captionAr || item.captionEn : item.captionEn || item.captionAr) ?? '';

  const contract = buildPostContract({
    contentType,
    spec,
    maxChars,
    brand,
    language,
    variantCount,
    extraLanguageIgnore: product?.name ? [product.name] : [],
  });
  const template = () =>
    deterministicPostGeneration({
      contentType,
      spec,
      language,
      brand,
      product,
      strategy,
      tone,
      variantCount,
      maxChars,
    });

  const base = {
    content_id: item.id,
    brand_id: item.brandId,
    brand_name: brand.brandName,
    language,
    channel: spec.channel,
    content_type: contentType,
    tone,
    length: length ?? null,
    format_spec: formatSpecView(spec),
    product_context: productView(product),
    strategy_context: strategyView(strategy),
    brief_id: item.briefId ?? null,
    used_approved_profile: brand.usedApprovedProfile,
  };

  const templateResponse = (reason: PostFallbackReason) => {
    const value = template();
    const moderated = moderatePostGeneration(value, brand);
    const variants = moderated.value.variants.length ? moderated.value.variants : value.variants;
    return {
      ...base,
      source: 'template' as const,
      fallback_reason: reason,
      run_id: null,
      replayed: false,
      model: null,
      grounded: false,
      prompt_id: value.promptId,
      prompt_version: value.promptVersion,
      banner: value.banner,
      variants: variants.map((v) => variantView(v, contentType, spec, [], brand)),
      grounding_refs: [],
      warnings: moderated.warnings,
    };
  };

  if (!isAiAnalysisAvailable()) return templateResponse('ai_not_configured');

  // Content phase: top past posts as few-shot examples + weekly-pick reason / listening angle.
  const generationContext = await loadGenerationContext({
    tenantId: input.tenantId,
    brandId: item.brandId,
    channel: item.channel,
    contentType,
    contentId: item.id,
    language,
    product,
    refDate: item.scheduledAt ?? item.plannedAt ?? null,
  });
  const prompt = buildPostGenerationPrompt({
    topExamples: generationContext.examplesText,
    contentAngle: generationContext.angleText,
    language,
    brand,
    spec,
    maxChars,
    strategy,
    product,
    tone,
    length,
    variantCount,
    title,
    caption,
    hookGuidance:
      input.hookGuidance !== undefined ? input.hookGuidance : generationContext.hookGuidance,
  });

  let run: Awaited<ReturnType<typeof runStructuredGeneration<PostGenerationOutput>>>;
  try {
    run = await runStructuredGeneration<PostGenerationOutput>({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      useCase: 'caption_generation',
      sourceEntityType: 'content',
      sourceEntityId: item.id,
      sourceVersion: brand.profileVersionId ?? 'none',
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      brandId: item.brandId,
      fresh: input.fresh,
      prompt,
      schema: contract.jsonSchema(),
      contractId: contract.contractId,
      schemaVersion: contract.schemaVersion,
      parse: contract.parse,
      // The runner validates the test value with the strict contract, so hand it the raw shape.
      testValue: () => postOutputForContract(template()) as unknown as PostGenerationOutput,
      serialize: (value) => postOutputForContract(value),
      brandProfileVersionId: brand.profileVersionId,
      maxOutputTokens: postGenerationMaxOutputTokens(contentType, language, variantCount),
      metadata: {
        kind: 'post',
        channel: spec.channel,
        language,
        contentType,
        tone,
        length: length ?? null,
        variantCount,
        strategyVersionId: strategy?.strategy_version_id ?? item.strategyVersionId ?? null,
        pillarKey: strategy?.pillar_key ?? item.pillarKey ?? null,
        brandProductId: product?.brand_product_id ?? null,
        discoveredProductId: product?.discovered_product_id ?? null,
        briefId: item.briefId ?? null,
        grounded: brand.usedApprovedProfile,
        allowedRefs: brand.groundingRefs.length,
        topExamples: generationContext.examples.length,
        pickReasons: generationContext.angle?.pick?.reasons.map((r) => r.code) ?? [],
        listeningAngle: generationContext.angle?.listening?.kind ?? null,
      },
    });
  } catch (err) {
    const reason = postFallbackReasonFor(err);
    if (reason) return templateResponse(reason);
    throw err;
  }

  const moderated = moderatePostGeneration(run.value, brand);
  if (!moderated.value.variants.length) {
    throw new DomainError(
      'AI_REFUSED',
      'Generated post used banned or rejected brand claims.',
      422,
      'errors.ai_refused',
      [{ code: 'BANNED_CLAIM', manual_journey: true, dropped: moderated.dropped }],
    );
  }
  return {
    ...base,
    source: 'ai' as const,
    fallback_reason: null,
    run_id: run.runId,
    replayed: run.replayed,
    cached: run.cached ?? false,
    brand_budget: run.brandBudget ?? null,
    model: run.model,
    grounded: moderated.grounded,
    prompt_id: prompt.promptId,
    prompt_version: prompt.promptVersion,
    banner: moderated.value.banner,
    variants: moderated.value.variants.map((v) =>
      variantView(v, contentType, spec, moderated.refs, brand),
    ),
    grounding_refs: moderated.refs,
    warnings: moderated.warnings,
    generation_context: generationContextView(generationContext, language),
  };
}
