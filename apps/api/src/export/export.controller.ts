import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { exportService, type ExportFile } from './export.service';

function requireTenant(req: Request): string {
  if (!req.oma?.tenantId) {
    throw new DomainError('TENANT_REQUIRED', 'Tenant required', 403, 'errors.tenant_required');
  }
  return req.oma.tenantId;
}

function sendFile(res: Response, file: ExportFile) {
  res
    .status(200)
    .setHeader('Content-Type', file.contentType)
    .setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
    .setHeader('Cache-Control', 'no-store')
    .send(file.body);
}

@Controller()
@UseGuards(AuthGuard, CapabilitiesGuard)
export class ExportController {
  /** GET /api/v1/exports/calendar?format=csv|ics&brandId=&from=&to=&locale= (OMA-028). */
  @Get('api/v1/exports/calendar')
  async calendar(
    @Req() req: Request,
    @Res() res: Response,
    @Query('format') format?: string,
    @Query('brandId') brandId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('locale') locale?: string,
  ) {
    const file = await exportService.calendar(requireTenant(req), {
      format,
      brandId,
      from,
      to,
      locale,
      viewer: {
        capabilities: req.oma?.capabilities ?? [],
        membershipKind: req.oma?.membershipKind,
        brandAccess: req.brandAccess,
      },
    });
    sendFile(res, file);
  }

  /** GET /api/v1/exports/analytics?period=7|30|90|from&to&brandId=&locale= — plan-gated like analytics. */
  @Get('api/v1/exports/analytics')
  async analytics(
    @Req() req: Request,
    @Res() res: Response,
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('brandId') brandId?: string,
    @Query('channels') channels?: string,
    @Query('granularity') granularity?: string,
    @Query('locale') locale?: string,
  ) {
    const file = await exportService.analyticsReport(requireTenant(req), {
      period,
      from,
      to,
      brandId,
      channels,
      granularity,
      locale,
    });
    sendFile(res, file);
  }
}
