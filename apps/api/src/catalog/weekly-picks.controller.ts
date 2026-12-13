import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { weeklyPicksService } from '../container';

type GenerateBody = { week_start?: string | null; count?: number | string | null };
type UpdateBody = { action?: string; brand_product_id?: string | null };

/** Deterministic weekly product picks (content loop phase 1). */
@Controller('api/v1/brands/:brandId/weekly-picks')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class WeeklyPicksController {
  @Get()
  @RequireCapabilities('brand.read')
  list(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('weekStart') weekStart?: string,
  ) {
    return weeklyPicksService.list(this.tenant(req), brandId, weekStart);
  }

  @Post('generate')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  generate(@Req() req: Request, @Param('brandId') brandId: string, @Body() body: GenerateBody) {
    return weeklyPicksService.generate(
      this.tenant(req),
      this.user(req),
      brandId,
      body ?? {},
      req.oma?.correlationId,
    );
  }

  @Patch(':pickId')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  update(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('pickId') pickId: string,
    @Body() body: UpdateBody,
  ) {
    return weeklyPicksService.update(
      this.tenant(req),
      this.user(req),
      brandId,
      pickId,
      body ?? {},
      req.oma?.correlationId,
    );
  }

  private tenant(req: Request): string {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    return req.oma.tenantId;
  }

  private user(req: Request): string {
    if (!req.oma?.userId) {
      throw new DomainError('UNAUTHENTICATED', 'Sign in required', 401, 'errors.unauthenticated');
    }
    return req.oma.userId;
  }
}
