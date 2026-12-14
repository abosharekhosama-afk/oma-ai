import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { contentGapsService } from '../container';

function ctx(req: Request) {
  if (!req.oma?.tenantId) {
    throw new DomainError(
      'TENANT_REQUIRED',
      'Active tenant required',
      409,
      'errors.tenant_required',
    );
  }
  return { tenantId: req.oma.tenantId, userId: req.oma.userId! };
}

/** Phase 4: content gaps — audience demand with little or no content, + "make content for this". */
@Controller('api/v1/brands/:brandId')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class ContentGapsController {
  @Get('content-gaps')
  @RequireCapabilities('strategy.read')
  list(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('include_covered') includeCovered?: string,
  ) {
    return contentGapsService.list(ctx(req).tenantId, brandId, { include_covered: includeCovered });
  }

  @Post('content-gaps/make-content')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  makeContent(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: { key?: string; channel?: string },
  ) {
    const c = ctx(req);
    return contentGapsService.makeContent(c.tenantId, c.userId, brandId, body ?? {}, {
      correlationId: req.oma?.correlationId,
    });
  }
}
