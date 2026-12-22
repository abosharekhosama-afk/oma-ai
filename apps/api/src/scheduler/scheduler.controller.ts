/**
 * Scheduler intelligence + agent API endpoints, tenant-scoped.
 * Every route is registered in the CapabilitiesGuard route table
 * (deny-by-default lesson). Human routes use session + capabilities;
 * agent routes authenticate with a scoped API key instead
 * (draft.create / schedule.propose / analytics.read — never publish,
 * spend, resume or budget). Nothing here publishes or spends.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';
import { getPrisma } from '@oma/db';
import { SchedulerService, type SchedulerPrisma } from './scheduler.service';

const audit = new AuditService();
const service = new SchedulerService(getPrisma() as unknown as SchedulerPrisma, (input) =>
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
  return { tenantId: req.oma.tenantId, userId: req.oma.userId };
}

function agentSecret(req: Request): string {
  const header = req.headers['x-oma-agent-key'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization ?? '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : '';
}

@Controller('api/v1/brands/:brandId/scheduler')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class SchedulerController {
  @Get()
  @RequireCapabilities('strategy.read')
  overview(@Req() req: Request, @Param('brandId') brandId: string) {
    return service.overview(ctx(req).tenantId, brandId);
  }

  @Post('slots')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.schedule')
  createSlot(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.createSlot(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Delete('slots/:slotId')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.schedule')
  deleteSlot(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('slotId') slotId: string,
  ) {
    const c = ctx(req);
    return service.deleteSlot(c.tenantId, c.userId, brandId, slotId);
  }

  @Post('fill/apply')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.schedule')
  applyFill(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.applyFill(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Post('reschedule/propose')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.schedule')
  proposeReschedule(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.proposeReschedule(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Post('reschedule/:proposalId/decide')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.schedule')
  decideProposal(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('proposalId') proposalId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.decideProposal(c.tenantId, c.userId, brandId, proposalId, body ?? {});
  }

  @Post('copy')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  copy(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.copyToPlatforms(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Post('evergreen')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.update')
  addEvergreen(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.addEvergreen(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Post('evergreen/:evergreenId/recycle')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  recycle(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Param('evergreenId') evergreenId: string,
  ) {
    const c = ctx(req);
    return service.recycleEvergreen(c.tenantId, c.userId, brandId, evergreenId);
  }

  @Get('export.csv')
  @RequireCapabilities('analytics.read')
  async exportCsv(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Query('locale') locale: string | undefined,
    @Res() res: Response,
  ) {
    const csv = await service.exportCsv(ctx(req).tenantId, brandId, locale === 'en' ? 'en' : 'ar');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="scheduler-performance.csv"');
    res.send(csv);
  }

  @Post('templates')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.create')
  saveTemplate(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.saveTemplate(c.tenantId, c.userId, brandId, body ?? {});
  }

  @Post('hashtag-groups')
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('content.update')
  saveHashtagGroup(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = ctx(req);
    return service.saveHashtagGroup(c.tenantId, c.userId, brandId, body ?? {});
  }
}

@Controller('api/v1/agent-keys')
@UseGuards(AuthGuard, CapabilitiesGuard)
export class AgentKeysController {
  @Get()
  @RequireCapabilities('tenant.manage')
  list(@Req() req: Request) {
    return service.listAgentKeys(ctx(req).tenantId);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  create(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const c = ctx(req);
    return service.createAgentKey(c.tenantId, c.userId, body ?? {});
  }

  @Delete(':keyId')
  @UseGuards(CsrfGuard)
  @RequireCapabilities('tenant.manage')
  revoke(@Req() req: Request, @Param('keyId') keyId: string) {
    const c = ctx(req);
    return service.revokeAgentKey(c.tenantId, c.userId, keyId);
  }
}

/**
 * Agent API: scoped key auth only (no session). Drafts and proposals
 * land in the human approval flow; analytics is read-only. There is
 * deliberately no publish/spend/resume endpoint for agents.
 */
@Controller('api/v1/agent/brands/:brandId')
export class AgentApiController {
  @Post('drafts')
  @HttpCode(201)
  createDraft(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return service.agentCreateDraft(agentSecret(req), brandId, body ?? {});
  }

  @Post('schedule-proposals')
  @HttpCode(201)
  proposeSchedule(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return service.agentProposeSchedule(agentSecret(req), brandId, body ?? {});
  }

  @Get('analytics')
  analytics(@Req() req: Request, @Param('brandId') brandId: string) {
    return service.agentAnalytics(agentSecret(req), brandId);
  }
}
