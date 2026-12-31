import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getPrisma } from '@oma/db';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { MeasurementService, type MeasurementPrisma } from './measurement.service';

const audit = new AuditService();

/**
 * Real HTTP poster for the Conversions API. It is only ever invoked when
 * every live gate holds (OMA_META_CAPI_LIVE=1 + enabled config + dataset +
 * token); the service decides, this just performs the POST. The access
 * token travels in the URL query (Meta's API shape) and is never logged.
 */
async function metaHttpPost(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

export const measurementService = new MeasurementService({
  prisma: getPrisma() as unknown as MeasurementPrisma,
  httpPost: metaHttpPost,
  audit: (input) => audit.write(input).then(() => undefined),
});

/**
 * Measurement centre (Meta Pixel + Conversions API + tracked links +
 * spend-vs-conversion). Tenant-scoped from the session, gated on the
 * separate ads.manage grant like every ads route (see route-requirements).
 */
@Controller('api/v1/ads/measurement')
@UseGuards(AuthGuard)
export class MeasurementController {
  private ctx(req: Request) {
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
    return { tenantId: req.oma.tenantId, userId: req.oma.userId };
  }

  @Get()
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async getMeasurement(@Req() req: Request, @Query('brand_id') brandId?: string) {
    const { tenantId } = this.ctx(req);
    return measurementService.getMeasurement(tenantId, brandId ?? '');
  }

  @Put('config')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async putConfig(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    return measurementService.putConfig(tenantId, userId, body ?? {});
  }

  @Post('events')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async ingestEvent(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    return measurementService.ingestEvent(tenantId, userId, body ?? {});
  }

  @Post('test-event')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async testEvent(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    return measurementService.testEvent(tenantId, userId, body ?? {});
  }

  @Post('links')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async createLink(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    return measurementService.createLink(tenantId, userId, body ?? {});
  }

  @Get('links')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async listLinks(@Req() req: Request, @Query('brand_id') brandId?: string) {
    const { tenantId } = this.ctx(req);
    return measurementService.listLinks(tenantId, brandId ?? '');
  }

  @Get('summary')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('ads.manage')
  async summary(
    @Req() req: Request,
    @Query('brand_id') brandId?: string,
    @Query('days') days?: string,
  ) {
    const { tenantId } = this.ctx(req);
    return measurementService.summary(tenantId, brandId ?? '', days);
  }
}

/**
 * Public tracked-link redirect. No auth/capability guard by design: the
 * slug must already be registered, the destination comes only from the
 * stored row (re-validated http/https), and each hit counts one click.
 * Unknown slugs 404 — this can never be an open redirect.
 */
@Controller('r')
export class TrackedLinkRedirectController {
  @Get(':slug')
  async redirect(@Param('slug') slug: string, @Res() res: Response) {
    const destination = await measurementService.resolveRedirect(slug);
    if (!destination) {
      throw new DomainError('NOT_FOUND', 'Link not found', 404, 'errors.not_found');
    }
    return res.redirect(302, destination);
  }
}
