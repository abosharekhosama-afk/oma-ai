import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { searchService } from './search.service';

@Controller()
@UseGuards(AuthGuard, CapabilitiesGuard)
export class SearchController {
  /** GET /api/v1/search?q=&limit=&locale=en|ar — grouped, tenant-scoped (OMA-025). */
  @Get('api/v1/search')
  async search(
    @Req() req: Request,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('locale') locale?: string,
  ) {
    if (!req.oma?.tenantId) {
      throw new DomainError('TENANT_REQUIRED', 'Tenant required', 403, 'errors.tenant_required');
    }
    return searchService.search(req.oma.tenantId, q, {
      limit,
      locale,
      viewer: {
        capabilities: req.oma.capabilities ?? [],
        membershipKind: req.oma.membershipKind,
        brandAccess: req.brandAccess,
      },
    });
  }
}
