/**
 * Publish & promotion timing endpoints, tenant-scoped.
 * Reads need strategy.read; recompute needs strategy.edit. Promotion
 * proposals inside the payload additionally require ads.manage and are
 * hidden from members without it. Routes are registered in the
 * CapabilitiesGuard route table (deny-by-default lesson from #327).
 * Nothing here publishes or spends.
 */
import { Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { getPrisma } from '@oma/db';
import { PublishTimingService, type TimingPrisma } from './publish-timing.service';

const audit = new AuditService();
const service = new PublishTimingService(getPrisma() as unknown as TimingPrisma, (input) =>
  audit.write(input).then(() => undefined),
);

function ctx(req: Request) {
  if (!req.oma?.tenantId) {
    throw new DomainError('TENANT_REQUIRED', 'Active tenant required', 409, 'errors.tenant_required');
  }
  if (!req.oma.userId) {
    throw new DomainError('UNAUTHENTICATED', 'Authentication required', 401, 'errors.unauthenticated');
  }
  return {
    tenantId: req.oma.tenantId,
    userId: req.oma.userId,
    capabilities: req.oma.capabilities ?? [],
  };
}

@Controller('api/v1/brands/:brandId/publish-timing')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class PublishTimingController {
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
    return service.recompute(c.tenantId, c.userId, brandId, c.capabilities);
  }
}
