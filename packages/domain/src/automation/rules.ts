/**
 * Automation rules (OMA-027): event → action rules scoped to one tenant.
 *
 * Only triggers with a real server-side transition hook are in the catalog:
 * - post_approved    ContentService.finishApproval reaches APPROVED
 * - post_scheduled   ContentService.schedule persists SCHEDULED
 * - request_created  OpsService.createRequest persists a WorkRequest
 * - task_completed   OpsService.updateTask transitions a WorkTask into DONE
 *
 * Actions are executed by the API automation executor; this module is pure
 * (catalog, input parsing, matching, action planning) so it is unit-testable
 * without a database.
 */

export const AUTOMATION_TRIGGERS = [
  'post_approved',
  'post_scheduled',
  'request_created',
  'task_completed',
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_ACTIONS = ['notify_workspace', 'create_task', 'move_task_status'] as const;
export type AutomationAction = (typeof AUTOMATION_ACTIONS)[number];

/** WorkTask statuses an automation may set (subset of WorkTaskStatus; never DONE/CANCELLED). */
export const AUTOMATION_TASK_STATUSES = [
  'BACKLOG',
  'TODO',
  'READY',
  'IN_PROGRESS',
  'BLOCKED',
  'IN_REVIEW',
] as const;
export type AutomationTaskStatus = (typeof AUTOMATION_TASK_STATUSES)[number];

/**
 * Which actions make sense per trigger. `move_task_status` needs a task
 * entity, so it is only offered for task_completed (e.g. DONE → IN_REVIEW
 * for a QA pass). notify/create_task work for every trigger because every
 * trigger entity carries a brand.
 */
export const AUTOMATION_ACTIONS_BY_TRIGGER: Record<AutomationTrigger, AutomationAction[]> = {
  post_approved: ['notify_workspace', 'create_task'],
  post_scheduled: ['notify_workspace', 'create_task'],
  request_created: ['notify_workspace', 'create_task'],
  task_completed: ['notify_workspace', 'create_task', 'move_task_status'],
};

export type AutomationRuleConfig = {
  /** Optional brand filter: rule only fires for entities of this brand. */
  brandId?: string;
  /** create_task: title template; `{title}` is replaced with the entity title. */
  taskTitle?: string;
  /** create_task / move_task_status: target WorkTask status. */
  taskStatus?: AutomationTaskStatus;
};

export type AutomationRuleInput = {
  name: string;
  trigger: AutomationTrigger;
  action: AutomationAction;
  config: AutomationRuleConfig;
  enabled: boolean;
};

export type AutomationEvent = {
  trigger: AutomationTrigger;
  entityType: 'ContentItem' | 'WorkRequest' | 'WorkTask';
  entityId: string;
  brandId: string;
  /** Human title of the entity, used in task titles / notifications. */
  title: string;
};

export function isAutomationTrigger(v: unknown): v is AutomationTrigger {
  return typeof v === 'string' && (AUTOMATION_TRIGGERS as readonly string[]).includes(v);
}

export function isAutomationAction(v: unknown): v is AutomationAction {
  return typeof v === 'string' && (AUTOMATION_ACTIONS as readonly string[]).includes(v);
}

export function isAutomationActionAllowed(
  trigger: AutomationTrigger,
  action: AutomationAction,
): boolean {
  return AUTOMATION_ACTIONS_BY_TRIGGER[trigger].includes(action);
}

const MAX_NAME = 120;
const MAX_TASK_TITLE = 200;

function cleanString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

/** Parse/validate a stored config JSON blob; unknown/invalid fields are dropped. */
export function parseAutomationConfig(raw: unknown): AutomationRuleConfig {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw || '{}');
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const obj = value as Record<string, unknown>;
  const config: AutomationRuleConfig = {};
  const brandId = cleanString(obj.brandId ?? obj.brand_id, 64);
  if (brandId) config.brandId = brandId;
  const taskTitle = cleanString(obj.taskTitle ?? obj.task_title, MAX_TASK_TITLE);
  if (taskTitle) config.taskTitle = taskTitle;
  const status = obj.taskStatus ?? obj.task_status;
  if (
    typeof status === 'string' &&
    (AUTOMATION_TASK_STATUSES as readonly string[]).includes(status)
  ) {
    config.taskStatus = status as AutomationTaskStatus;
  }
  return config;
}

export type AutomationInputError = { field: string; code: string };

/**
 * Validate a create/update payload. Returns the normalized input or the list
 * of field errors (API maps these to VALIDATION_FAILED). Rules default to
 * disabled: automation is opt-in, never on by surprise.
 */
export function parseAutomationRuleInput(
  body: Record<string, unknown>,
): { ok: true; value: AutomationRuleInput } | { ok: false; errors: AutomationInputError[] } {
  const errors: AutomationInputError[] = [];
  const name = cleanString(body.name, MAX_NAME);
  if (!name) errors.push({ field: 'name', code: 'required' });
  const trigger = body.trigger;
  if (!isAutomationTrigger(trigger)) errors.push({ field: 'trigger', code: 'invalid' });
  const action = body.action;
  if (!isAutomationAction(action)) errors.push({ field: 'action', code: 'invalid' });
  if (
    isAutomationTrigger(trigger) &&
    isAutomationAction(action) &&
    !isAutomationActionAllowed(trigger, action)
  ) {
    errors.push({ field: 'action', code: 'not_allowed_for_trigger' });
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    errors.push({ field: 'enabled', code: 'invalid' });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name: name!,
      trigger: trigger as AutomationTrigger,
      action: action as AutomationAction,
      config: parseAutomationConfig(body.config ?? {}),
      enabled: body.enabled === true,
    },
  };
}

/** A rule fires only when enabled, the trigger matches, and the brand filter passes. */
export function automationRuleMatches(
  rule: { trigger: string; enabled: boolean; config: AutomationRuleConfig },
  event: AutomationEvent,
): boolean {
  if (!rule.enabled) return false;
  if (rule.trigger !== event.trigger) return false;
  if (rule.config.brandId && rule.config.brandId !== event.brandId) return false;
  return true;
}

export type AutomationActionPlan =
  | { kind: 'notify_workspace' }
  | { kind: 'create_task'; title: string; status: AutomationTaskStatus }
  | { kind: 'move_task_status'; status: AutomationTaskStatus };

/** Resolve a rule + event into the concrete action the executor performs. */
export function planAutomationAction(
  rule: { action: string; config: AutomationRuleConfig },
  event: AutomationEvent,
): AutomationActionPlan | null {
  if (!isAutomationAction(rule.action)) return null;
  if (!isAutomationActionAllowed(event.trigger, rule.action)) return null;
  if (rule.action === 'notify_workspace') return { kind: 'notify_workspace' };
  if (rule.action === 'move_task_status') {
    return { kind: 'move_task_status', status: rule.config.taskStatus ?? 'IN_REVIEW' };
  }
  const template = rule.config.taskTitle ?? '{title}';
  const title = template.replaceAll('{title}', event.title).trim().slice(0, MAX_TASK_TITLE);
  return {
    kind: 'create_task',
    title: title || event.title.slice(0, MAX_TASK_TITLE),
    status: rule.config.taskStatus ?? 'TODO',
  };
}
