import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { getPrisma, tenantWhere } from '@oma/db';
import {
  AUTOMATION_ACTIONS_BY_TRIGGER,
  AUTOMATION_TASK_STATUSES,
  AUTOMATION_TRIGGERS,
  DomainError,
  newId,
  parseAutomationConfig,
  parseAutomationRuleInput,
} from '@oma/domain';
import { AuthGuard } from '../common/guards/auth.guard';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { CapabilitiesGuard } from '../common/guards/capabilities.guard';
import { RequireCapabilities } from '../common/decorators/require-capabilities.decorator';
import { AuditService } from '../audit/audit.service';

const audit = new AuditService();

type RuleRow = {
  id: string;
  name: string;
  trigger: string;
  action: string;
  configJson: string;
  enabled: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

function serializeRule(row: RuleRow) {
  const config = parseAutomationConfig(row.configJson);
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    action: row.action,
    config: {
      brand_id: config.brandId ?? null,
      task_title: config.taskTitle ?? null,
      task_status: config.taskStatus ?? null,
    },
    enabled: row.enabled,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

const MAX_RULES_PER_TENANT = 50;

/**
 * Automation rules (OMA-027). Tenant-scoped from the session (never a
 * client-supplied tenant id) and gated on tenant.manage — the same
 * capability as workspace settings — so existing owners/admins can use it
 * without a grant backfill. New rules are disabled unless explicitly enabled.
 */
@Controller('api/v1/automation')
@UseGuards(AuthGuard)
export class AutomationController {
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

  @Get('rules')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async listRules(@Req() req: Request) {
    const { tenantId } = this.ctx(req);
    const rows = await getPrisma().automationRule.findMany({
      where: tenantWhere(tenantId),
      orderBy: { createdAt: 'asc' },
    });
    return {
      data: rows.map(serializeRule),
      catalog: {
        triggers: AUTOMATION_TRIGGERS,
        actions_by_trigger: AUTOMATION_ACTIONS_BY_TRIGGER,
        task_statuses: AUTOMATION_TASK_STATUSES,
      },
    };
  }

  @Post('rules')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async createRule(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId, userId } = this.ctx(req);
    const parsed = parseAutomationRuleInput(body ?? {});
    if (!parsed.ok) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Invalid automation rule',
        400,
        'errors.validation_failed',
        parsed.errors,
      );
    }
    const prisma = getPrisma();
    const count = await prisma.automationRule.count({ where: tenantWhere(tenantId) });
    if (count >= MAX_RULES_PER_TENANT) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `Automation rule limit reached (${MAX_RULES_PER_TENANT})`,
        409,
        'errors.validation_failed',
      );
    }
    if (parsed.value.config.brandId) {
      const brand = await prisma.brandWorkspace.findFirst({
        where: tenantWhere(tenantId, { id: parsed.value.config.brandId }),
        select: { id: true },
      });
      if (!brand) {
        throw new DomainError('NOT_FOUND', 'Brand not found', 404, 'errors.not_found');
      }
    }
    const row = await prisma.automationRule.create({
      data: {
        id: newId(),
        tenantId,
        name: parsed.value.name,
        trigger: parsed.value.trigger,
        action: parsed.value.action,
        configJson: JSON.stringify(parsed.value.config),
        enabled: parsed.value.enabled,
        createdBy: userId,
      },
    });
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'automation.rule_created',
      targetType: 'AutomationRule',
      targetId: row.id,
      correlationId: req.oma?.correlationId,
    });
    return { data: serializeRule(row) };
  }

  @Patch('rules/:ruleId')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async updateRule(
    @Req() req: Request,
    @Param('ruleId') ruleId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const { tenantId, userId } = this.ctx(req);
    const prisma = getPrisma();
    const current = await prisma.automationRule.findFirst({
      where: tenantWhere(tenantId, { id: ruleId }),
    });
    if (!current) throw new DomainError('NOT_FOUND', 'Rule not found', 404, 'errors.not_found');
    // Merge with current values so a bare { enabled } toggle is valid.
    const parsed = parseAutomationRuleInput({
      name: body?.name ?? current.name,
      trigger: body?.trigger ?? current.trigger,
      action: body?.action ?? current.action,
      config: body?.config ?? parseAutomationConfig(current.configJson),
      enabled: body?.enabled ?? current.enabled,
    });
    if (!parsed.ok) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Invalid automation rule',
        400,
        'errors.validation_failed',
        parsed.errors,
      );
    }
    const row = await prisma.automationRule.update({
      where: { id: current.id },
      data: {
        name: parsed.value.name,
        trigger: parsed.value.trigger,
        action: parsed.value.action,
        configJson: JSON.stringify(parsed.value.config),
        enabled: parsed.value.enabled,
      },
    });
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'automation.rule_updated',
      targetType: 'AutomationRule',
      targetId: row.id,
      afterRef: `enabled:${row.enabled}`,
      correlationId: req.oma?.correlationId,
    });
    return { data: serializeRule(row) };
  }

  @Delete('rules/:ruleId')
  @UseGuards(CsrfGuard, CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async deleteRule(@Req() req: Request, @Param('ruleId') ruleId: string) {
    const { tenantId, userId } = this.ctx(req);
    const prisma = getPrisma();
    const current = await prisma.automationRule.findFirst({
      where: tenantWhere(tenantId, { id: ruleId }),
      select: { id: true },
    });
    if (!current) throw new DomainError('NOT_FOUND', 'Rule not found', 404, 'errors.not_found');
    await prisma.automationRule.delete({ where: { id: current.id } });
    await audit.write({
      actorUserId: userId,
      tenantId,
      action: 'automation.rule_deleted',
      targetType: 'AutomationRule',
      targetId: current.id,
      correlationId: req.oma?.correlationId,
    });
    return { data: { id: current.id, deleted: true } };
  }

  @Get('runs')
  @UseGuards(CapabilitiesGuard)
  @RequireCapabilities('tenant.manage')
  async listRuns(@Req() req: Request) {
    const { tenantId } = this.ctx(req);
    const rows = await getPrisma().automationRun.findMany({
      where: tenantWhere(tenantId),
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { rule: { select: { name: true } } },
    });
    return {
      data: rows.map(
        (r: {
          id: string;
          ruleId: string;
          rule: { name: string };
          trigger: string;
          action: string;
          entityType: string;
          entityId: string;
          status: string;
          detail: string | null;
          createdAt: Date;
        }) => ({
          id: r.id,
          rule_id: r.ruleId,
          rule_name: r.rule.name,
          trigger: r.trigger,
          action: r.action,
          entity_type: r.entityType,
          entity_id: r.entityId,
          status: r.status,
          detail: r.detail,
          created_at: r.createdAt.toISOString(),
        }),
      ),
    };
  }
}
