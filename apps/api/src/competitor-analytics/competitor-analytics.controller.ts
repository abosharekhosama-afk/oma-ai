import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { competitorAnalyticsService } from './competitor-analytics.service';

function tenantId(req: Request) {
  const id = req.oma?.tenantId;
  if (!id)
    throw new DomainError(
      'TENANT_REQUIRED',
      'Active tenant required',
      409,
      'errors.tenant_required',
    );
  return id;
}

@Controller()
export class CompetitorAnalyticsController {
  @Get('api/v1/analytics/competitors')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  list(@Req() req: Request) {
    return competitorAnalyticsService.list(tenantId(req));
  }

  @Get('api/v1/analytics/competitors/overview')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  overview(
    @Req() req: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('platform') platform?: string,
  ) {
    return competitorAnalyticsService.overview(tenantId(req), { from, to, platform });
  }

  @Get('api/v1/analytics/competitors/timeseries')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  timeseries(
    @Req() req: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('platform') platform?: string,
    @Query('metric') metric?: string,
  ) {
    return competitorAnalyticsService.timeseries(tenantId(req), { from, to, platform, metric });
  }

  @Post('api/v1/analytics/competitors')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  create(@Req() req: Request, @Body() body: Record<string, unknown>) {
    return competitorAnalyticsService.create(tenantId(req), body);
  }

  @Patch('api/v1/analytics/competitors/:id')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  update(@Req() req: Request, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return competitorAnalyticsService.update(tenantId(req), id, body);
  }

  @Delete('api/v1/analytics/competitors/:id')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  remove(@Req() req: Request, @Param('id') id: string) {
    return competitorAnalyticsService.remove(tenantId(req), id);
  }

  @Post('api/v1/analytics/competitors/sync')
  @UseGuards(AuthGuard, CsrfGuard, CapabilitiesGuard)
  sync(@Req() req: Request, @Body() body: Record<string, unknown>) {
    return competitorAnalyticsService.sync(tenantId(req), body);
  }
}
