/**
 * Adaptive (self-adjusting) strategy endpoints, tenant-scoped.
 *
 * Reads need strategy.read; recompute/predict need strategy.edit; deciding
 * a revision needs strategy.approve (enforced again in the service safety
 * gate); promotion suggestions additionally need ads.manage and are hidden
 * from members without it. Nothing here publishes or spends.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { getPrisma } from '@oma/db';
import { AdaptiveStrategyService, type AdaptivePrisma } from './adaptive-strategy.service';

const audit = new AuditService();
const service = new AdaptiveStrategyService(getPrisma() as unknown as AdaptivePrisma, (input) =>
  audit.write(input).then(() => undefined),
);

function ctx(req: Request) {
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
  return {
    tenantId: req.oma.tenantId,
    userId: req.oma.userId,
    capabilities: req.oma.capabilities ?? [],
  };
}

@Controller('api/v1/brands/:brandId/adaptive-strategy')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class AdaptiveStrategyController {
  @Get()
  @RequireCapabilities('strategy.read')
  overview(@Req() req: Request, @Param('brandId') brandId: string) {
    const c = ctx(req);
    return service.overview(c.tenantId, brandId, c.capabilities);
  }

  @Post('recompute')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('strategy.edit')
  recompute(@Req() req: Request, @Param('brandId') brandId: string) {
    const c = ctx(req);
    return service.recompute(c.tenantId, c.userId, brandId);
  }

  @Post('proposals/:proposalId/decide')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('strategy.approve')
  decideProposal(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('proposalId') proposalId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.decideProposal(
      c.tenantId,
      c.userId,
      brandId,
      proposalId,
      body ?? {},
      c.capabilities,
    );
  }

  @Post('suggestions/:suggestionId/decide')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('strategy.edit')
  decideSuggestion(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('suggestionId') suggestionId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.decideSuggestion(
      c.tenantId,
      c.userId,
      brandId,
      suggestionId,
      body ?? {},
      c.capabilities,
    );
  }

  @Post('predict/:contentItemId')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('strategy.edit')
  predict(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('contentItemId') contentItemId: string,
  ) {
    const c = ctx(req);
    return service.predict(c.tenantId, c.userId, brandId, contentItemId);
  }
}
