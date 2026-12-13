/**
 * DEC-029 4.4: what an approved strategy tells content AI about one post.
 * Built only from APPROVED strategy versions; all fields are human-reviewed data.
 */
export type StrategyContentContext = {
  strategy_version_id: string;
  pillar_key: string | null;
  pillar_name: string | null;
  pillar_description: string | null;
  funnel_stage: string | null;
  objective: string | null;
  audience: string | null;
  key_message: string | null;
  cta: string | null;
  target_keyword: string | null;
};

const clip = (v: string | null | undefined, max: number) => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

export function normalizeStrategyContentContext(
  ctx: StrategyContentContext,
): StrategyContentContext {
  return {
    strategy_version_id: ctx.strategy_version_id,
    pillar_key: clip(ctx.pillar_key, 48),
    pillar_name: clip(ctx.pillar_name, 120),
    pillar_description: clip(ctx.pillar_description, 400),
    funnel_stage: clip(ctx.funnel_stage, 40),
    objective: clip(ctx.objective, 300),
    audience: clip(ctx.audience, 300),
    key_message: clip(ctx.key_message, 300),
    cta: clip(ctx.cta, 160),
    target_keyword: clip(ctx.target_keyword, 120),
  };
}

/** Compact prompt block; empty when nothing useful is known. */
export function strategyContextText(ctx: StrategyContentContext | null | undefined): string {
  if (!ctx) return '';
  const n = normalizeStrategyContentContext(ctx);
  const lines = [
    n.pillar_name ? `pillar=${n.pillar_name}${n.funnel_stage ? ` (${n.funnel_stage})` : ''}` : '',
    n.pillar_description ? `pillarFocus=${n.pillar_description}` : '',
    n.objective ? `objective=${n.objective}` : '',
    n.audience ? `audience=${n.audience}` : '',
    n.key_message ? `keyMessage=${n.key_message}` : '',
    n.cta ? `cta=${n.cta}` : '',
    n.target_keyword ? `targetKeyword=${n.target_keyword}` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * Content loop phase 1: facts about the catalog product a post features, from the brand's own
 * website scan (observed, not AI-inferred). Passed to content AI so copy is product-specific.
 */
export type ProductContentContext = {
  brand_product_id: string | null;
  discovered_product_id: string | null;
  name: string;
  description: string | null;
  category: string | null;
  price: string | null;
  compare_at_price: string | null;
  currency: string | null;
  discount_pct: number | null;
  availability: string | null;
  attributes: Array<{ label: string; value: string }>;
  /** Usable product photos/videos in the catalog. */
  media_count: number;
  /** Media already attached to the post. */
  post_media_count: number;
  source_url: string | null;
};

/** Grounding ref id the model cites for product facts (only offered with an approved profile). */
export const PRODUCT_GROUNDING_REF = 'PR-product';

export function normalizeProductContentContext(ctx: ProductContentContext): ProductContentContext {
  return {
    ...ctx,
    name: clip(ctx.name, 160) ?? '',
    description: clip(ctx.description, 600),
    category: clip(ctx.category, 120),
    price: clip(ctx.price, 40),
    compare_at_price: clip(ctx.compare_at_price, 40),
    currency: clip(ctx.currency, 8),
    availability: clip(ctx.availability, 60),
    attributes: ctx.attributes
      .map((a) => ({ label: clip(a.label, 40) ?? '', value: clip(a.value, 80) ?? '' }))
      .filter((a) => a.label && a.value)
      .slice(0, 8),
    source_url: clip(ctx.source_url, 300),
    media_count: Math.max(0, Math.floor(ctx.media_count || 0)),
    post_media_count: Math.max(0, Math.floor(ctx.post_media_count || 0)),
  };
}

/** Compact product block for prompts; empty when there is no product. */
export function productContextText(
  ctx: ProductContentContext | null | undefined,
  options?: { ref?: string | null },
): string {
  if (!ctx || !ctx.name.trim()) return '';
  const n = normalizeProductContentContext(ctx);
  const money = (v: string | null) => (v ? v + (n.currency ? ' ' + n.currency : '') : null);
  const lines = [
    'product=' + n.name + (options?.ref ? ' [' + options.ref + ']' : ''),
    n.category ? 'category=' + n.category : '',
    money(n.price) ? 'price=' + money(n.price) : '',
    n.discount_pct != null && money(n.compare_at_price)
      ? 'regularPrice=' + money(n.compare_at_price) + ' (discount ' + n.discount_pct + '%)'
      : '',
    n.availability ? 'availability=' + n.availability : '',
    n.description ? 'description=' + n.description : '',
    n.attributes.length
      ? 'attributes=' + n.attributes.map((a) => a.label + ': ' + a.value).join('; ')
      : '',
    'catalogMedia=' + n.media_count + ' photo/video(s); attachedToPost=' + n.post_media_count,
  ].filter(Boolean);
  return lines.join('\n');
}

const FORMAT_GUIDANCE: Record<string, string> = {
  POST: 'Format POST (single feed post): strong first-line hook, 1–3 short paragraphs, clear CTA.',
  STATIC:
    'Format STATIC (single image): short headline-style hook that works with one product photo, then a concise CTA.',
  REEL: 'Format REEL (short vertical video): open with a 1–2 second hook line, then a caption that summarizes 3–5 quick scenes/beats (e.g. "Scene 1: …"), and end with a CTA. Keep it punchy.',
  CAROUSEL:
    'Format CAROUSEL (multi-slide): caption that teases the slides, then a numbered slide outline (Slide 1 hook, Slides 2–4 benefits/how-to, last slide CTA).',
  STORY:
    'Format STORY (24h vertical): very short, conversational text overlay copy (one or two lines) with a direct action such as "swipe up" / "tap the link".',
};

/** Format-specific structure instruction for content AI; empty for unknown formats. */
export function contentFormatGuidance(contentType: string | null | undefined): string {
  if (!contentType) return '';
  return FORMAT_GUIDANCE[contentType.toUpperCase()] ?? '';
}
