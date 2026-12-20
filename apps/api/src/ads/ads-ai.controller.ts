/**
 * Ads AI Intelligence endpoints (all ads.manage, tenant-scoped).
 *
 * Deterministic rule engine underneath; AI provider only enriches
 * narrative/copy when available and failures are reported honestly with the
 * deterministic result still served. Recommendations are approve-to-apply
 * cards — nothing here auto-spends, auto-resumes, or raises a budget.
 */
import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { adsAiPrisma, recomputeAdsIntelligence } from '@oma/db';
import {
  AD_VARIANT_ANGLES,
  DomainError,
  estimateTokens,
  isAiAnalysisAvailable,
  type AdCopyVariantDraft,
} from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { aiStatus } from '../ai/ai.service';
import { loadBrandContext } from '../ai/brand-context.service';
import { runStructuredGeneration } from '../ai/structured-run';
import { providerService } from './ads.controller';
import { AdsAiService } from './ads-ai.service';

const audit = new AuditService();

function aiNotConfigured(): DomainError {
  return new DomainError(
    'AI_NOT_CONFIGURED',
    'AI is not configured. Deterministic results are served instead.',
    503,
    'errors.ai_not_configured',
    [{ code: 'NOT_CONFIGURED', manual_journey: true, fallback: 'deterministic' }],
  );
}

const service = new AdsAiService({
  prisma: adsAiPrisma(),
  recompute: (tenantId, brandId) => recomputeAdsIntelligence(tenantId, { brandId }),
  manageExternal: (tenantId, userId, row, action, body) =>
    providerService.manageExternal(tenantId, userId, row, action, body ?? {}),
  aiStatus: () => aiStatus() as unknown as Record<string, unknown>,
  audit: (input) => audit.write(input).then(() => undefined),

  // Narrative enrichment only: the model rewrites the deterministic summary,
  // it may not invent numbers. Any failure leaves the template narrative.
  enrichNarrative: async (input) => {
    if (!isAiAnalysisAvailable()) throw aiNotConfigured();
    const brand = await loadBrandContext(input.tenantId, input.brandId);
    const system =
      'You rewrite an ads performance summary for a marketing dashboard. ' +
      'Keep every number exactly as given; do not invent metrics, claims, or recommendations. ' +
      'Return JSON only.';
    const user = [
      `Brand: ${brand.brandName}`,
      `Summary (EN): ${input.narrativeEn}`,
      `Summary (AR): ${input.narrativeAr}`,
      ...input.bulletsEn.map((b) => `- ${b}`),
      'Rewrite as narrative_en (max 600 chars) and narrative_ar (max 600 chars), plain and specific.',
    ].join('\n');
    const run = await runStructuredGeneration<{
      narrative_en: string;
      narrative_ar: string;
    }>({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      useCase: 'summary',
      sourceEntityType: 'ad_ai_insight',
      sourceEntityId: input.brandId,
      sourceVersion: brand.profileVersionId ?? 'none',
      brandId: input.brandId,
      prompt: {
        promptId: 'ads-ai-narrative',
        promptVersion: '1',
        useCase: 'summary',
        system,
        user,
        language: 'en',
        estimatedTokens: estimateTokens(system + '\n' + user),
      },
      schema: {
        type: 'object',
        properties: {
          narrative_en: { type: 'string' },
          narrative_ar: { type: 'string' },
        },
        required: ['narrative_en', 'narrative_ar'],
        additionalProperties: false,
      },
      contractId: 'ads-ai-narrative',
      schemaVersion: '1',
      parse: (raw) => {
        const value = raw as Record<string, unknown> | null;
        if (
          !value ||
          typeof value.narrative_en !== 'string' ||
          typeof value.narrative_ar !== 'string' ||
          !value.narrative_en.trim() ||
          !value.narrative_ar.trim()
        ) {
          return { ok: false, code: 'SCHEMA_INVALID' };
        }
        return {
          ok: true,
          value: {
            narrative_en: value.narrative_en.slice(0, 900),
            narrative_ar: value.narrative_ar.slice(0, 900),
          },
        };
      },
      testValue: () => ({
        narrative_en: input.narrativeEn,
        narrative_ar: input.narrativeAr,
      }),
      serialize: (value) => value,
      brandProfileVersionId: brand.profileVersionId,
      metadata: { feature: 'ads_ai_intelligence' },
    });
    return { ...run.value, model: run.model, provider: run.provider };
  },

  // Copy enrichment only: variants are drafts for human review.
  enrichVariants: async (input) => {
    if (!isAiAnalysisAvailable()) throw aiNotConfigured();
    const brand = await loadBrandContext(input.tenantId, input.brandId);
    const ar = input.language === 'ar';
    const system =
      'You write short ad copy variants for human review. Use only facts given; ' +
      'never invent discounts, prices, statistics, or guarantees. Return JSON only.';
    const user = [
      brand.compactText,
      `Platform: ${input.platform}; objective: ${input.objective}; language: ${input.language}`,
      input.baseTitle ? `Base headline: ${input.baseTitle}` : '',
      input.baseCaption ? `Base copy: ${input.baseCaption}` : '',
      `Write ${input.count} distinct variants. Each: angle (one of ${AD_VARIANT_ANGLES.join(', ')}), headline (max 90 chars), primary_text (max 280 chars), cta (max 30 chars).`,
      ar ? 'Write all copy in Arabic.' : 'Write all copy in English.',
    ]
      .filter(Boolean)
      .join('\n');
    const run = await runStructuredGeneration<{ variants: AdCopyVariantDraft[] }>({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      useCase: 'caption_generation',
      sourceEntityType: 'ad_campaign',
      sourceEntityId: input.campaignId,
      sourceVersion: brand.profileVersionId ?? 'none',
      brandId: input.brandId,
      prompt: {
        promptId: 'ads-ai-variants',
        promptVersion: '1',
        useCase: 'caption_generation',
        system,
        user,
        language: input.language,
        estimatedTokens: estimateTokens(system + '\n' + user),
      },
      schema: {
        type: 'object',
        properties: {
          variants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                angle: { type: 'string' },
                headline: { type: 'string' },
                primary_text: { type: 'string' },
                cta: { type: 'string' },
              },
              required: ['angle', 'headline', 'primary_text', 'cta'],
              additionalProperties: false,
            },
          },
        },
        required: ['variants'],
        additionalProperties: false,
      },
      contractId: 'ads-ai-variants',
      schemaVersion: '1',
      parse: (raw) => {
        const value = raw as { variants?: unknown } | null;
        if (!value || !Array.isArray(value.variants) || !value.variants.length) {
          return { ok: false, code: 'SCHEMA_INVALID' };
        }
        const variants: AdCopyVariantDraft[] = [];
        for (const item of value.variants.slice(0, input.count)) {
          const v = item as Record<string, unknown>;
          if (
            typeof v.headline !== 'string' ||
            typeof v.primary_text !== 'string' ||
            typeof v.cta !== 'string' ||
            !v.headline.trim() ||
            !v.primary_text.trim()
          ) {
            return { ok: false, code: 'SCHEMA_INVALID' };
          }
          variants.push({
            angle: (AD_VARIANT_ANGLES as readonly string[]).includes(String(v.angle))
              ? (v.angle as AdCopyVariantDraft['angle'])
              : 'direct_benefit',
            headline: v.headline.slice(0, 90),
            primary_text: v.primary_text.slice(0, 280),
            cta: v.cta.slice(0, 30),
            language: input.language,
            source: 'ai',
          });
        }
        return { ok: true, value: { variants } };
      },
      testValue: () => ({
        variants: Array.from({ length: input.count }, (_, i) => ({
          angle: AD_VARIANT_ANGLES[i % AD_VARIANT_ANGLES.length]!,
          headline: input.baseTitle ?? input.brandName,
          primary_text: input.baseCaption ?? input.brandName,
          cta: ar ? 'اعرف المزيد' : 'Learn more',
          language: input.language,
          source: 'ai' as const,
        })),
      }),
      serialize: (value) => value,
      brandProfileVersionId: brand.profileVersionId,
      metadata: { feature: 'ads_ai_intelligence' },
    });
    return run.value.variants;
  },
});

@Controller('api/v1/ads')
@UseGuards(AuthGuard)
export class AdsAiController {
  private ctx(req: Request) {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    if (!req.oma.userId) {
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    }
    return { tenantId: req.oma.tenantId, userId: req.oma.userId };
  }

  private brandId(query: Record<string, string | undefined>): string | undefined {
    return query.brand_id || query.brandId || undefined;
  }

  @Get('ai/suggestions')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async suggestions(@Req() req: Request, @Query() query: Record<string, string | undefined>) {
    const { tenantId } = this.ctx(req);
    return service.suggestions(tenantId, {
      brandId: this.brandId(query),
      includeDismissed: query.include_dismissed === '1' || query.include_dismissed === 'true',
      limit: Number(query.limit) || undefined,
    });
  }

  @Post('ai/suggestions/:id/dismiss')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async dismissSuggestion(@Req() req: Request, @Param('id') id: string) {
    const { tenantId, userId } = this.ctx(req);
    return service.dismissSuggestion(tenantId, userId, id);
  }

  @Post('ai/suggestions/:id/snooze')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async snoozeSuggestion(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    return service.snoozeSuggestion(tenantId, userId, id, body ?? {});
  }

  @Get('ai/warnings')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async warnings(@Req() req: Request, @Query() query: Record<string, string | undefined>) {
    const { tenantId } = this.ctx(req);
    return service.warnings(tenantId, {
      brandId: this.brandId(query),
      status: query.status,
      severity: query.severity,
    });
  }

  @Post('ai/warnings/:id/acknowledge')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async acknowledgeWarning(@Req() req: Request, @Param('id') id: string) {
    const { tenantId, userId } = this.ctx(req);
    return service.acknowledgeWarning(tenantId, userId, id);
  }

  @Post('ai/warnings/:id/apply')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async applyWarning(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    return service.applyWarning(tenantId, userId, id, body ?? {});
  }

  @Get('ai/insights')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async insights(@Req() req: Request, @Query() query: Record<string, string | undefined>) {
    const { tenantId } = this.ctx(req);
    // brand_id preferred; without it the tenant's first brand is used so the
    // section still renders before a brand is picked.
    return service.insights(tenantId, this.brandId(query));
  }

  @Get('ai/listening-alerts')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async listeningAlerts(@Req() req: Request, @Query() query: Record<string, string | undefined>) {
    const { tenantId } = this.ctx(req);
    return service.listeningAlerts(tenantId, this.brandId(query));
  }

  @Post('ai/recompute')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async recompute(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    return service.recompute(tenantId, userId, body ?? {});
  }

  @Get('campaigns/:id/ai-analysis')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async campaignAnalysis(@Req() req: Request, @Param('id') id: string) {
    const { tenantId } = this.ctx(req);
    return service.campaignAnalysis(tenantId, id);
  }

  @Post('campaigns/:id/variants/generate')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async generateVariants(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    return service.generateVariants(tenantId, userId, id, body ?? {});
  }

  @Get('campaigns/:id/variants')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async listVariants(@Req() req: Request, @Param('id') id: string) {
    const { tenantId } = this.ctx(req);
    return service.listVariants(tenantId, id);
  }
}
