import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { DomainError } from '@oma/domain';
import type { Request } from 'express';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { loadBrandSummaries } from './home.service';

/**
 * Brand cards for the app shell sidebar. Same shape as `GET /api/v1/home` → `brand_summaries`,
 * without the ~30 queries the full Home payload needs. Requires brand.read.
 */
@Controller('api/v1/home/brands')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class HomeBrandsController {
  @Get()
  async list(@Req() req: Request) {
    const tenantId = req.oma?.tenantId;
    if (!tenantId)
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    return { data: { brand_summaries: await loadBrandSummaries(tenantId) } };
  }
}
