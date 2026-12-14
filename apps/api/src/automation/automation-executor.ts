import { getPrisma, tenantWhere } from '@oma/db';
import {
  automationRuleMatches,
  newId,
  parseAutomationConfig,
  planAutomationAction,
  type AutomationEvent,
} from '@oma/domain';
import { createLogger } from '@oma/observability';
import { deliverNotifications } from '../notifications/notify';

const log = createLogger('automation');

/**
 * Execute enabled automation rules for one domain event (OMA-027).
 *
 * Called from the real transition points (post approved/scheduled, request
 * created, task completed). Best-effort by design: a failing rule must never
 * roll back or fail the user action that triggered it, so this never throws.
 * Every attempted rule writes an AutomationRun row (SUCCEEDED/FAILED) plus an
 * audit event, which is what the settings run-history reads.
 */
export async function runAutomationRules(input: {
  tenantId: string;
  actorUserId: string;
  event: AutomationEvent;
}): Promise<void> {
  const { tenantId, actorUserId, event } = input;
  try {
    const prisma = getPrisma();
    const rules = await prisma.automationRule.findMany({
      where: tenantWhere(tenantId, { trigger: event.trigger, enabled: true }),
      orderBy: { createdAt: 'asc' },
    });
    for (const rule of rules) {
      const config = parseAutomationConfig(rule.configJson);
      if (!automationRuleMatches({ trigger: rule.trigger, enabled: rule.enabled, config }, event))
        continue;
      const plan = planAutomationAction({ action: rule.action, config }, event);
      if (!plan) continue;
      let status = 'SUCCEEDED';
      let detail: string | null = null;
      try {
        detail = await executePlan(tenantId, actorUserId, event, plan);
      } catch (err) {
        status = 'FAILED';
        detail = err instanceof Error ? err.message.slice(0, 300) : 'unknown error';
        log.warn({ err, ruleId: rule.id, trigger: event.trigger }, 'automation rule failed');
      }
      try {
        await prisma.automationRun.create({
          data: {
            id: newId(),
            tenantId,
            ruleId: rule.id,
            trigger: event.trigger,
            action: rule.action,
            entityType: event.entityType,
            entityId: event.entityId,
            status,
            detail,
          },
        });
        await prisma.auditEvent.create({
          data: {
            id: newId(),
            actorUserId,
            actorType: 'AUTOMATION',
            tenantId,
            action: status === 'SUCCEEDED' ? 'automation.rule_executed' : 'automation.rule_failed',
            targetType: event.entityType,
            targetId: event.entityId,
            afterRef: `rule:${rule.id};action:${rule.action}${detail ? `;${detail.slice(0, 160)}` : ''}`,
          },
        });
      } catch (err) {
        log.warn({ err, ruleId: rule.id }, 'automation run log write failed');
      }
    }
  } catch (err) {
    // Includes "table missing before migration" — automation must not break
    // approvals/scheduling if the deploy order is wrong.
    log.warn({ err, trigger: event.trigger }, 'automation execution skipped');
  }
}

async function executePlan(
  tenantId: string,
  actorUserId: string,
  event: AutomationEvent,
  plan: NonNullable<ReturnType<typeof planAutomationAction>>,
): Promise<string> {
  const prisma = getPrisma();
  if (plan.kind === 'notify_workspace') {
    const members = await prisma.membership.findMany({
      where: tenantWhere(tenantId, { status: 'ACTIVE', userId: { not: null } }),
      select: { userId: true },
      distinct: ['userId'],
    });
    const deepLinkPath =
      event.entityType === 'ContentItem'
        ? `/app/content?item=${encodeURIComponent(event.entityId)}`
        : event.entityType === 'WorkRequest'
          ? `/app/requests?request=${encodeURIComponent(event.entityId)}`
          : `/app/tasks?task=${encodeURIComponent(event.entityId)}`;
    const delivered = await deliverNotifications({
      tenantId,
      actorUserId,
      type: 'automation.rule',
      recipients: members.map((m: { userId: string | null }) => m.userId),
      objectType: event.entityType,
      objectId: event.entityId,
      deepLinkPath,
    });
    return `notified:${delivered}`;
  }
  if (plan.kind === 'create_task') {
    const task = await prisma.workTask.create({
      data: {
        id: newId(),
        tenantId,
        brandId: event.brandId,
        contentId: event.entityType === 'ContentItem' ? event.entityId : null,
        requestId: event.entityType === 'WorkRequest' ? event.entityId : null,
        titleEn: plan.title,
        titleAr: plan.title,
        status: plan.status,
        createdBy: actorUserId,
      },
    });
    return `task:${task.id}`;
  }
  // move_task_status — only planned for task_completed events.
  const updated = await prisma.workTask.updateMany({
    where: tenantWhere(tenantId, { id: event.entityId }),
    data: { status: plan.status },
  });
  if (updated.count === 0) throw new Error('task not found in tenant');
  return `status:${plan.status}`;
}
