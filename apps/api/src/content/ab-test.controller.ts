import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { billingService } from '../billing/billing.service';
import { abTestForContent, abTestsForBrand, createAbTest } from './ab-test.service';

/** Content phase 3 — A/B caption tests. */
@Controller()
@UseGuards(AuthGuard, CapabilitiesGuard)
export class AbTestController {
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

  /** POST /api/v1/content/:contentId/ab-test  { other_channel?, language? } */
  @Post('api/v1/content/:contentId/ab-test')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  async create(
    @Req() req: Request,
    @Param('contentId') contentId: string,
    @Body() body: { other_channel?: unknown; language?: unknown } | undefined,
  ) {
    const actor = this.actor(req);
    await billingService.assertFeature(actor.tenantId!, 'ai_assist');
    return createAbTest({
      tenantId: actor.tenantId!,
      actorUserId: actor.userId!,
      contentId,
      otherChannel: typeof body?.other_channel === 'string' ? body.other_channel : null,
      language: typeof body?.language === 'string' ? body.language : undefined,
      correlationId: actor.correlationId,
    });
  }

  /** GET /api/v1/content/:contentId/ab-test — the variant group of this post (null when none). */
  @Get('api/v1/content/:contentId/ab-test')
  @RequireCapabilities('content.read')
  forContent(@Req() req: Request, @Param('contentId') contentId: string) {
    return abTestForContent(this.actor(req).tenantId!, contentId);
  }

  /** GET /api/v1/brands/:brandId/ab-tests?limit=30 */
  @Get('api/v1/brands/:brandId/ab-tests')
  @RequireCapabilities('content.read')
  forBrand(@Req() req: Request, @Param('brandId') brandId: string, @Query('limit') limit?: string) {
    const n = Number(limit);
    return abTestsForBrand(this.actor(req).tenantId!, brandId, Number.isFinite(n) ? n : undefined);
  }
}
