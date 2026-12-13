import { applyAiHookTag, getPrisma, tagContentItem } from '@oma/db';
import { openingHook } from '@oma/domain';
import {
  HOOK_CLASSIFY_BATCH_MAX,
  buildHookClassifyPrompt,
  hookClassifySchema,
  parseHookClassify,
  type HookClassifyResult,
} from '@oma/ai';
import {
  listeningAiAvailable,
  runListeningAi,
  type ListeningAiResult,
} from '../listening/ai-structured';

/**
 * Hook / CTA tagging for posts that were created without going through the API save path
 * (plan hand-off, generated drafts, imports) and, for the few posts the deterministic Arabic +
 * English rules cannot decide, an optional AI classification.
 *
 * - Step 1 (free): tag recently updated posts that have a caption but no tag.
 * - Step 2 (AI, background): published posts whose hook is still OTHER, batched per brand. It goes
 *   through the AI run ledger and stops when the brand's weekly AI budget leaves no room for
 *   background work, so it never competes with user-initiated generation.
 *
 * Env: CONTENT_HOOK_AI=false disables step 2 (default on, still needs live AI);
 * CONTENT_HOOK_AI_BRANDS_PER_TICK (1–50, default 10): brands per tick, one model call each.
 */
export function hookAiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.CONTENT_HOOK_AI ?? 'true').trim().toLowerCase();
  return flag !== 'false' && flag !== '0' && flag !== 'off';
}

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && raw !== undefined && raw !== ''
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
}

export type HookTaggingResult = {
  ruleTagged: number;
  aiCandidates: number;
  aiTagged: number;
  aiSkipped: string | null;
};

export type HookTaggingDeps = {
  available?: () => boolean;
  run?: typeof runListeningAi;
};

const DAY_MS = 86_400_000;

export async function runHookTaggingTick(
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  deps: HookTaggingDeps = {},
): Promise<HookTaggingResult> {
  const prisma = getPrisma();
  const result: HookTaggingResult = {
    ruleTagged: 0,
    aiCandidates: 0,
    aiTagged: 0,
    aiSkipped: null,
  };

  // Step 1: deterministic tags for untagged posts with a caption.
  const untagged = await prisma.contentItem.findMany({
    where: {
      hookType: null,
      archivedAt: null,
      updatedAt: { gte: new Date(now.getTime() - 3 * DAY_MS) },
      OR: [{ captionEn: { not: null } }, { captionAr: { not: null } }],
    },
    orderBy: { updatedAt: 'desc' },
    take: 300,
    select: { id: true, tenantId: true },
  });
  for (const item of untagged) {
    const tags = await tagContentItem(item.tenantId, item.id);
    if (tags && tags.language) result.ruleTagged += 1;
  }

  // Step 2: AI for unclear published posts, within the weekly brand budget.
  if (!hookAiEnabled(env)) return { ...result, aiSkipped: 'disabled' };
  if (!(deps.available ?? (() => listeningAiAvailable(env)))()) {
    return { ...result, aiSkipped: 'ai_not_configured' };
  }
  const run = deps.run ?? runListeningAi;
  const maxBrands = intEnv(env.CONTENT_HOOK_AI_BRANDS_PER_TICK, 10, 1, 50);
  const unclear = await prisma.contentItem.findMany({
    where: {
      hookType: 'OTHER',
      hookSource: 'RULE',
      archivedAt: null,
      publishedAt: { gte: new Date(now.getTime() - 30 * DAY_MS) },
    },
    orderBy: { publishedAt: 'desc' },
    take: 300,
    select: { id: true, tenantId: true, brandId: true, captionEn: true, captionAr: true },
  });
  result.aiCandidates = unclear.length;
  const byBrand = new Map<string, typeof unclear>();
  for (const u of unclear) {
    const key = u.tenantId + ':' + u.brandId;
    byBrand.set(key, [...(byBrand.get(key) ?? []), u]);
  }
  for (const [, list] of [...byBrand.entries()].slice(0, maxBrands)) {
    const { tenantId, brandId } = list[0]!;
    const batch = list
      .slice(0, HOOK_CLASSIFY_BATCH_MAX)
      .map((r, i) => ({
        row: r,
        id: String(i + 1),
        text: (r.captionAr?.trim() || r.captionEn?.trim() || '').slice(0, 600),
      }))
      .filter((b) => openingHook(b.text));
    if (!batch.length) continue;
    const items = batch.map((b) => ({ id: b.id, text: b.text }));
    const res: ListeningAiResult<HookClassifyResult[]> = await run({
      tenantId,
      brandId,
      sourceEntityType: 'content_hook',
      sourceEntityId: brandId,
      prompt: buildHookClassifyPrompt({ items }),
      schema: hookClassifySchema(),
      parse: (raw) =>
        parseHookClassify(
          raw,
          items.map((i) => i.id),
        ),
      maxOutputTokens: 60 + items.length * 40,
    });
    if (!res.ok) {
      result.aiSkipped = res.reason;
      continue;
    }
    for (const r of res.value) {
      const hit = batch.find((b) => b.id === r.id);
      if (!hit) continue;
      const ok = await applyAiHookTag(tenantId, hit.row.id, {
        hookType: r.hookType,
        ...(r.ctaType ? { ctaType: r.ctaType } : {}),
      });
      if (ok) result.aiTagged += 1;
    }
  }
  return result;
}
