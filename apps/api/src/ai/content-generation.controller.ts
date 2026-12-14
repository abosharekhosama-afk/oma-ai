import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError, type ContentGenerationKind, type ContentLength } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { generateBrandContent } from './content-generation.service';
import { generatePostForContent } from './post-generation.service';
import { generationContextForContent } from './generation-context.service';

type GeneratePostBody = {
  tone?: string;
  length?: string;
  language?: string;
  variant_count?: number;
  idempotency_key?: string;
  regenerate?: boolean;
};

type GenerateBody = {
  kind?: ContentGenerationKind;
  channel?: string;
  language?: string;
  caption?: string;
  title?: string;
  tone?: string;
  length?: ContentLength;
  variant_count?: number;
  content_id?: string;
  /** Catalog product to write about (BrandProduct or scan snapshot id). */
  product_id?: string;
  /** POST | REEL | CAROUSEL | STATIC | STORY when there is no content_id. */
  content_type?: string;
  idempotency_key?: string;
  /** Skip the short-lived result cache. */
  regenerate?: boolean;
};

/** "Regenerate": the web sends x-oma-ai-fresh: 1 (or body.regenerate) to skip the AI result cache. */
function wantsFresh(req: Request, body?: { regenerate?: boolean }): boolean {
  return req.header('x-oma-ai-fresh') === '1' || body?.regenerate === true;
}

@Controller()
@UseGuards(AuthGuard, CapabilitiesGuard)
export class ContentGenerationController {
  private actor(req: Request) {
    if (!req.oma?.userId) {
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    }
    if (!req.oma.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    return req.oma;
  }

  /** Without an explicit key the AI runner derives a short-window deterministic one. */
  private idempotencyKey(req: Request, body: GenerateBody): string | undefined {
    return req.header('idempotency-key') || body.idempotency_key || undefined;
  }

  private async run(
    req: Request,
    brandId: string,
    kind: ContentGenerationKind,
    body: GenerateBody,
  ) {
    const actor = this.actor(req);
    const data = await generateBrandContent({
      tenantId: actor.tenantId!,
      actorUserId: actor.userId!,
      brandId,
      kind,
      channel: body.channel,
      language: body.language,
      caption: body.caption,
      title: body.title,
      tone: body.tone,
      length: body.length,
      variantCount: body.variant_count,
      contentId: body.content_id,
      productId: typeof body.product_id === 'string' ? body.product_id : undefined,
      contentType: typeof body.content_type === 'string' ? body.content_type : undefined,
      idempotencyKey: this.idempotencyKey(req, body),
      correlationId: actor.correlationId,
      fresh: wantsFresh(req, body),
    });
    return { data };
  }

  @Post('api/v1/brands/:brandId/ai/generate')
  @UseGuards(CsrfGuard)
  generate(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    const kind = body.kind ?? 'caption';
    return this.run(req, brandId, kind, body);
  }

  @Post('api/v1/brands/:brandId/ai/captions')
  @UseGuards(CsrfGuard)
  captions(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return this.run(req, brandId, 'caption', body);
  }

  @Post('api/v1/brands/:brandId/ai/captions/rewrite')
  @UseGuards(CsrfGuard)
  rewrite(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return this.run(req, brandId, 'rewrite', body);
  }

  @Post('api/v1/brands/:brandId/ai/alt-text')
  @UseGuards(CsrfGuard)
  altText(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return this.run(req, brandId, 'alt', body);
  }

  @Post('api/v1/brands/:brandId/ai/ideas')
  @UseGuards(CsrfGuard)
  ideas(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return this.run(req, brandId, 'idea', body);
  }

  @Post('api/v1/brands/:brandId/ai/hashtags')
  @UseGuards(CsrfGuard)
  hashtags(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return this.run(req, brandId, 'hashtags', body);
  }

  /**
   * Content phase: what the next generation will lean on (top past posts, weekly-pick reason,
   * audience question). Read-only; shown next to the generate action.
   */
  @Get('api/v1/content/:contentId/ai/generation-context')
  async generationContext(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Query('language') language?: string,
  ) {
    const actor = this.actor(req);
    const data = await generationContextForContent({
      tenantId: actor.tenantId!,
      contentId,
      language,
    });
    if (!data) throw new DomainError('NOT_FOUND', 'Content not found', 404, 'errors.not_found');
    return { data };
  }

  /** Content loop phase 2: full format-aware post (Reel scenes, Carousel slides, Story frames). */
  @Post('api/v1/content/:contentId/ai/generate-post')
  @UseGuards(CsrfGuard)
  async generatePost(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: GeneratePostBody,
  ) {
    const actor = this.actor(req);
    const data = await generatePostForContent({
      tenantId: actor.tenantId!,
      actorUserId: actor.userId!,
      contentId,
      tone: typeof body?.tone === 'string' ? body.tone : undefined,
      length: typeof body?.length === 'string' ? body.length : undefined,
      language: typeof body?.language === 'string' ? body.language : undefined,
      variantCount: typeof body?.variant_count === 'number' ? body.variant_count : undefined,
      idempotencyKey: req.header('idempotency-key') || body?.idempotency_key || undefined,
      correlationId: actor.correlationId,
      fresh: wantsFresh(req, body),
    });
    return { data };
  }
}
