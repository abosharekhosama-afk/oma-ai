import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { billingService } from '../billing/billing.service';
import { performanceAttributionService } from './performance-attribution.service';
import { hookStatsForBrand } from './hook-stats.service';
import { strategyEvidencePackResponse } from '../strategy/strategy-evidence-pack.service';

/** Content loop phase 3 — content & product performance attribution for one brand. */
@Controller('api/v1/brands/:brandId/analytics')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class BrandPerformanceController {
  /** GET /api/v1/brands/:brandId/analytics/performance?groupBy=product|format|platform|pillar&days=30 */
  @Get('performance')
  @RequireCapabilities('analytics.read')
  async performance(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('groupBy') groupBy?: string,
    @Query('days') days?: string,
  ) {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    const tenantId = req.oma.tenantId;
    await billingService.assertFeature(tenantId, 'analytics');
    return performanceAttributionService.performance(tenantId, brandId, { groupBy, days });
  }

  /** GET /api/v1/brands/:brandId/analytics/hooks?days=90 — best hook / CTA types by D7 score. */
  @Get('hooks')
  @RequireCapabilities('analytics.read')
  async hooks(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('days') days?: string,
  ) {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    const tenantId = req.oma.tenantId;
    await billingService.assertFeature(tenantId, 'analytics');
    return hookStatsForBrand(tenantId, brandId, days);
  }

  /** GET /api/v1/brands/:brandId/analytics/evidence-pack?days=60 — phase 1 strategy evidence. */
  @Get('evidence-pack')
  @RequireCapabilities('analytics.read')
  async evidencePack(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('days') days?: string,
  ) {
    if (!req.oma?.tenantId) {
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    }
    const tenantId = req.oma.tenantId;
    await billingService.assertFeature(tenantId, 'analytics');
    return strategyEvidencePackResponse(tenantId, brandId, { days });
  }
}
