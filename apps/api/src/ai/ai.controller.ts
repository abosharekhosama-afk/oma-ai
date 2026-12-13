import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError, type BrandAiBudgetState } from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import {
  aiStatus,
  aiBudgetForTenant,
  acceptAiRun,
  rejectAiRun,
  cancelAiRun,
  createAiRun,
  readAiRun,
  listAiRuns,
  aiUsageForTenant,
} from './ai.service';

/** API shape of a brand's weekly AI budget state. */
export function brandBudgetApi(b: BrandAiBudgetState) {
  return {
    enabled: b.enabled,
    weekly_calls: b.limit,
    is_default: b.isDefault,
    used: b.used,
    background_used: b.backgroundUsed,
    background_limit: b.backgroundLimit,
    tokens: b.tokens,
    remaining: b.remaining,
    pct: b.pct,
    status: b.status,
    warn_at_pct: b.warnAtPct,
    week_start: b.weekStart,
    resets_at: b.resetsAt,
  };
}

@Controller('api/v1/ai')
export class AiController {
  private requireTenant(req: Request) {
    if (!req.oma?.userId)
      throw new DomainError(
        'UNAUTHENTICATED',
        'Authentication required',
        401,
        'errors.unauthenticated',
      );
    if (!req.oma.tenantId)
      throw new DomainError(
        'TENANT_REQUIRED',
        'Active tenant required',
        409,
        'errors.tenant_required',
      );
    return req.oma;
  }

  @Get('status')
  status() {
    return { data: aiStatus() };
  }

  @Get('budget')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  async budget(@Req() req: Request) {
    const actor = this.requireTenant(req);
    return { data: await aiBudgetForTenant(actor.tenantId!) };
  }

  /** Weekly AI budget meter of every brand (settings page; warn at 80%, block at 100%). */
  @Get('brand-budget')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  async brandBudgets(@Req() req: Request) {
    const actor = this.requireTenant(req);
    const { listBrandAiBudgets } = await import('@oma/db');
    const rows = await listBrandAiBudgets(actor.tenantId!);
    return {
      data: rows.map((r) => ({
        brand_id: r.brand_id,
        brand_name: r.brand_name,
        ...brandBudgetApi(r.budget),
      })),
    };
  }

  /** Sets a brand's weekly AI call limit (weekly_calls: null restores the default). */
  @Put('brand-budget/:brandId')
  @UseGuards(AuthGuard, CapabilitiesGuard, CsrfGuard)
  async setBrandBudget(
    @Req() req: Request,
    @Param('brandId') brandId: string,
    @Body() body: { weekly_calls?: unknown } | undefined,
  ) {
    const actor = this.requireTenant(req);
    const raw = body?.weekly_calls;
    if (raw !== null && raw !== undefined && !Number.isFinite(Number(raw))) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'weekly_calls must be a number or null',
        400,
        'errors.validation_failed',
      );
    }
    const { setBrandAiWeeklyLimit, loadBrandAiBudget } = await import('@oma/db');
    const res = await setBrandAiWeeklyLimit(actor.tenantId!, brandId, raw ?? null);
    if (!res.ok) throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
    return {
      data: {
        brand_id: brandId,
        ...brandBudgetApi(await loadBrandAiBudget(actor.tenantId!, brandId)),
      },
    };
  }

  @Get('usage')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  async usage(@Req() req: Request, @Query('month') month?: string) {
    const actor = this.requireTenant(req);
    return { data: await aiUsageForTenant(actor.tenantId!, month) };
  }

  @Get('runs')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  async list(
    @Req() req: Request,
    @Query() query: { cursor?: string; limit?: string; use_case?: string; status?: string },
  ) {
    const actor = this.requireTenant(req);
    return { data: await listAiRuns(actor.tenantId!, query) };
  }

  @Post('runs')
  @UseGuards(AuthGuard, CapabilitiesGuard, CsrfGuard)
  async create(
    @Req() req: Request,
    @Body()
    body: {
      use_case: string;
      source_entity_type: string;
      source_entity_id: string;
      source_version: string;
      idempotency_key: string;
      evidence_refs?: string[];
    },
  ) {
    const actor = this.requireTenant(req);
    const result = await createAiRun({
      tenantId: actor.tenantId!,
      actorUserId: actor.userId!,
      useCase: body.use_case,
      sourceEntityType: body.source_entity_type,
      sourceEntityId: body.source_entity_id,
      sourceVersion: body.source_version,
      idempotencyKey: body.idempotency_key,
      correlationId: actor.correlationId,
      evidenceRefs: body.evidence_refs,
    });
    return { data: result };
  }

  @Get('runs/:id')
  @UseGuards(AuthGuard, CapabilitiesGuard)
  async read(@Req() req: Request, @Param('id') id: string) {
    const actor = this.requireTenant(req);
    return { data: await readAiRun(actor.tenantId!, id) };
  }

  @Post('runs/:id/cancel')
  @UseGuards(AuthGuard, CapabilitiesGuard, CsrfGuard)
  async cancel(@Req() req: Request, @Param('id') id: string) {
    const actor = this.requireTenant(req);
    return { data: await cancelAiRun(actor.tenantId!, id) };
  }

  @Post('runs/:id/accept')
  @UseGuards(AuthGuard, CapabilitiesGuard, CsrfGuard)
  async accept(@Req() req: Request, @Param('id') id: string) {
    const actor = this.requireTenant(req);
    return { data: await acceptAiRun(actor.tenantId!, id, actor.userId!) };
  }

  @Post('runs/:id/reject')
  @UseGuards(AuthGuard, CapabilitiesGuard, CsrfGuard)
  async reject(@Req() req: Request, @Param('id') id: string, @Body() body?: { reason?: string }) {
    const actor = this.requireTenant(req);
    return { data: await rejectAiRun(actor.tenantId!, id, actor.userId!, body?.reason ?? null) };
  }
}
