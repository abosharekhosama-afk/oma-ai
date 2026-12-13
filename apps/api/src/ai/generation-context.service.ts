import {
  getPrisma,
  loadAbResultsForStats,
  loadBrandListeningClusters,
  loadD7ScoredPosts,
  tenantWhere,
} from '@oma/db';
import {
  angleReasons,
  angleSummaryItems,
  bestClusterForProduct,
  computeHookStats,
  generationAngleText,
  hookGuidanceText,
  parseWeeklyPickReasons,
  pickListeningAngle,
  selectTopExamples,
  topExamplesText,
  type ExampleCandidate,
  type GenerationAngle,
  type HookStats,
  type ListeningAngle,
  type ProductContentContext,
  type StrategyEvidencePack,
  type TopPostExample,
} from '@oma/domain';
import { loadStrategyEvidencePack } from '../strategy/strategy-evidence-pack.service';
import {
  loadContentProductLink,
  loadProductContentContext,
} from './product-content-context.service';

const DAY_MS = 86_400_000;
const EXAMPLE_WINDOW_DAYS = 90;
const CACHE_TTL_MS = 5 * 60_000;
const IN_CHUNK = 500;
const LISTENING_SAMPLE = 500;
const PICK_LOOKBACK_DAYS = 21;

export type GenerationContext = {
  examples: TopPostExample[];
  examplesText: string | null;
  angle: GenerationAngle | null;
  angleText: string | null;
  /** Measured winning hook / CTA for the channel ("open with a question"); null when unknown. */
  hookGuidance: string | null;
};

export const EMPTY_GENERATION_CONTEXT: GenerationContext = {
  examples: [],
  examplesText: null,
  angle: null,
  angleText: null,
  hookGuidance: null,
};

type Pool = {
  at: number;
  candidates: ExampleCandidate[];
  pack: StrategyEvidencePack | null;
  hooks: HookStats | null;
};
const pools = new Map<string, Pool>();

/**
 * The brand's scored, visible, captioned past posts (90 days) — the pool examples are chosen
 * from. Excludes archived (deleted) posts and posts hidden from the client. Cached for 5 min.
 */
async function loadExamplePool(
  tenantId: string,
  brandId: string,
  language: 'en' | 'ar',
  now: Date,
): Promise<Pool> {
  const key = tenantId + ':' + brandId + ':' + language;
  const hit = pools.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;
  const from = new Date(now.getTime() - EXAMPLE_WINDOW_DAYS * DAY_MS);
  const [scored, pack, abResults] = await Promise.all([
    loadD7ScoredPosts({ tenantId, brandId, from, to: now, now }).catch(() => []),
    loadStrategyEvidencePack(tenantId, brandId).catch(() => null),
    loadAbResultsForStats(tenantId, brandId, from).catch(() => []),
  ]);
  const hooks = (() => {
    try {
      return computeHookStats(scored, abResults);
    } catch {
      return null;
    }
  })();
  const winners = scored.filter(
    (p) => typeof p.score === 'number' && p.score > 0 && p.contentItemId,
  );
  const ids = [...new Set(winners.map((p) => p.contentItemId as string))];
  const items = new Map<string, { caption: string | null }>();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const rows = await getPrisma()
      .contentItem.findMany({
        where: {
          tenantId,
          brandId,
          id: { in: ids.slice(i, i + IN_CHUNK) },
          archivedAt: null,
          clientVisible: true,
        },
        select: { id: true, captionEn: true, captionAr: true },
      })
      .catch(() => []);
    for (const r of rows) {
      const caption =
        language === 'ar' ? r.captionAr?.trim() || r.captionEn : r.captionEn?.trim() || r.captionAr;
      items.set(r.id, { caption: caption?.trim() || null });
    }
  }
  const candidates: ExampleCandidate[] = [];
  for (const p of winners) {
    const item = items.get(p.contentItemId as string);
    if (!item) continue; // hidden from the client, archived or deleted
    candidates.push({
      contentItemId: p.contentItemId as string,
      channel: p.channel ?? null,
      contentType: p.contentType ?? null,
      score: p.score,
      caption: item.caption,
      publishedAt: p.publishedAt,
      reach: p.reach,
      impressions: p.impressions,
      likes: p.likes,
      comments: p.comments,
      shares: p.shares,
      views: p.views,
      engagementRate: p.engagementRate,
      brandProductId: p.brandProductId,
      pillarKey: p.pillarKey,
    });
  }
  const pool = { at: Date.now(), candidates, pack, hooks };
  pools.set(key, pool);
  if (pools.size > 200) pools.delete(pools.keys().next().value!);
  return pool;
}

/** Test hook. */
export function clearGenerationContextCache() {
  pools.clear();
}

async function loadAngle(input: {
  tenantId: string;
  brandId: string;
  product: ProductContentContext | null;
  refDate: Date;
  now: Date;
}): Promise<GenerationAngle | null> {
  const { product } = input;
  if (!product) return null;
  const prisma = getPrisma();
  const brandProductId = product.brand_product_id;
  const pickRow = brandProductId
    ? await prisma.weeklyProductPick
        .findFirst({
          where: {
            tenantId: input.tenantId,
            brandId: input.brandId,
            brandProductId,
            status: { in: ['ACTIVE', 'USED'] },
            weekStart: {
              gte: new Date(input.refDate.getTime() - PICK_LOOKBACK_DAYS * DAY_MS),
              lte: new Date(input.refDate.getTime() + 7 * DAY_MS),
            },
          },
          orderBy: { weekStart: 'desc' },
          select: { reasonJson: true, recommendedFormat: true, weekStart: true },
        })
        .catch(() => null)
    : null;
  // Weekly clusters first (Arabic-normalized, best-matching audience question / topic); raw
  // mentions are only the fallback while no cluster exists for the brand.
  const clusters = await loadBrandListeningClusters(input.tenantId, input.brandId, input.now).catch(
    () => null,
  );
  const clusterMatch = clusters
    ? bestClusterForProduct(clusters.clusters, { name: product.name, category: product.category })
    : null;
  const clusterAngle: ListeningAngle | null = clusterMatch
    ? {
        kind: clusterMatch.kind,
        text: clusterMatch.cluster.label,
        mentions: clusterMatch.cluster.mentions,
        trend: clusterMatch.cluster.trend,
        source: 'cluster',
      }
    : null;
  const hits = clusterAngle
    ? []
    : await prisma.listeningHit
        .findMany({
          where: {
            tenantId: input.tenantId,
            isExcluded: false,
            isHidden: false,
            capturedAt: {
              gte: new Date(input.now.getTime() - EXAMPLE_WINDOW_DAYS * DAY_MS),
              lte: input.now,
            },
            rule: { brandId: input.brandId },
          },
          orderBy: { capturedAt: 'desc' },
          take: LISTENING_SAMPLE,
          select: {
            content: true,
            matchedKeywordsJson: true,
            likeCount: true,
            commentCount: true,
            shareCount: true,
          },
        })
        .catch(() => []);
  const listening =
    clusterAngle ?? pickListeningAngle(hits, { name: product.name, category: product.category });
  const reasons = pickRow ? angleReasons(parseWeeklyPickReasons(pickRow.reasonJson)) : [];
  const pick = pickRow
    ? {
        reasons,
        recommendedFormat: pickRow.recommendedFormat ?? null,
        weekStart: pickRow.weekStart.toISOString().slice(0, 10),
      }
    : null;
  if (!(pick && (pick.reasons.length || pick.recommendedFormat)) && !listening) return null;
  return { pick: pick && (pick.reasons.length || pick.recommendedFormat) ? pick : null, listening };
}

/**
 * Content phase: examples + angle for one generation. Never throws — every source degrades to
 * "nothing", and with nothing the prompts are unchanged.
 */
export async function loadGenerationContext(input: {
  tenantId: string;
  brandId: string;
  channel?: string | null;
  contentType?: string | null;
  contentId?: string | null;
  language: 'en' | 'ar';
  product?: ProductContentContext | null;
  /** Date the slot is planned for (picks are weekly); defaults to now. */
  refDate?: Date | null;
  now?: Date;
}): Promise<GenerationContext> {
  const now = input.now ?? new Date();
  try {
    const [pool, angle] = await Promise.all([
      loadExamplePool(input.tenantId, input.brandId, input.language, now).catch((): Pool => ({
        at: 0,
        candidates: [],
        pack: null,
        hooks: null,
      })),
      loadAngle({
        tenantId: input.tenantId,
        brandId: input.brandId,
        product: input.product ?? null,
        refDate: input.refDate ?? now,
        now,
      }).catch(() => null),
    ]);
    const examples = selectTopExamples({
      candidates: pool.candidates,
      channel: input.channel,
      contentType: input.contentType,
      excludeContentId: input.contentId,
      pack: pool.pack,
    });
    return {
      examples,
      examplesText: topExamplesText(examples),
      angle,
      angleText: generationAngleText(angle),
      hookGuidance: hookGuidanceText(pool.hooks, input.channel),
    };
  } catch (err) {
    console.warn('[ai] generation context unavailable', String(err));
    return EMPTY_GENERATION_CONTEXT;
  }
}

/** API view of the context (what the UI shows next to the generate action). */
export function generationContextView(ctx: GenerationContext, language: 'en' | 'ar') {
  return {
    examples: ctx.examples.map((e) => ({
      content_id: e.contentItemId,
      tier: e.tier,
      channel: e.channel,
      format: e.format,
      score: e.score,
      hook: e.hook,
      metrics: e.metrics,
      why: e.why,
    })),
    pick: ctx.angle?.pick
      ? {
          reasons: ctx.angle.pick.reasons.map((r) => ({ code: r.code, label: r.label })),
          recommended_format: ctx.angle.pick.recommendedFormat,
          week_start: ctx.angle.pick.weekStart,
        }
      : null,
    listening: ctx.angle?.listening
      ? {
          kind: ctx.angle.listening.kind,
          text: ctx.angle.listening.text,
          mentions: ctx.angle.listening.mentions,
          trend: ctx.angle.listening.trend ?? null,
        }
      : null,
    summary: angleSummaryItems(ctx.angle, language),
    hook_guidance: ctx.hookGuidance,
  };
}

/** GET handler: context preview for one content item (404 for unknown content). */
export async function generationContextForContent(input: {
  tenantId: string;
  contentId: string;
  language?: string;
}) {
  const item = await getPrisma().contentItem.findFirst({
    where: tenantWhere(input.tenantId, { id: input.contentId }),
    select: {
      id: true,
      brandId: true,
      channel: true,
      contentType: true,
      brandProductId: true,
      plannedAt: true,
      scheduledAt: true,
    },
  });
  if (!item) return null;
  const language: 'en' | 'ar' = (input.language ?? '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
  const link = await loadContentProductLink(input.tenantId, item.brandId, item.id);
  const product = await loadProductContentContext(input.tenantId, item.brandId, { link });
  const ctx = await loadGenerationContext({
    tenantId: input.tenantId,
    brandId: item.brandId,
    channel: item.channel,
    contentType: item.contentType,
    contentId: item.id,
    language,
    product,
    refDate: item.scheduledAt ?? item.plannedAt ?? null,
  });
  return generationContextView(ctx, language);
}
