import { describe, expect, it } from 'vitest';
import {
  automationRuleMatches,
  isAutomationActionAllowed,
  parseAutomationConfig,
  parseAutomationRuleInput,
  planAutomationAction,
  type AutomationEvent,
} from './rules';

const postApproved: AutomationEvent = {
  trigger: 'post_approved',
  entityType: 'ContentItem',
  entityId: 'post-1',
  brandId: 'brand-1',
  title: 'Launch post',
};

describe('automation catalog', () => {
  it('only allows move_task_status for task_completed', () => {
    expect(isAutomationActionAllowed('task_completed', 'move_task_status')).toBe(true);
    expect(isAutomationActionAllowed('post_approved', 'move_task_status')).toBe(false);
    expect(isAutomationActionAllowed('request_created', 'create_task')).toBe(true);
    expect(isAutomationActionAllowed('post_scheduled', 'notify_workspace')).toBe(true);
  });
});

describe('parseAutomationRuleInput', () => {
  it('defaults new rules to disabled (opt-in)', () => {
    const parsed = parseAutomationRuleInput({
      name: 'Notify on approval',
      trigger: 'post_approved',
      action: 'notify_workspace',
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: 'Notify on approval',
        trigger: 'post_approved',
        action: 'notify_workspace',
        config: {},
        enabled: false,
      },
    });
  });

  it('rejects unknown trigger/action and disallowed combinations', () => {
    expect(
      parseAutomationRuleInput({ name: 'x', trigger: 'post_deleted', action: 'notify_workspace' }),
    ).toMatchObject({ ok: false });
    expect(
      parseAutomationRuleInput({ name: 'x', trigger: 'post_approved', action: 'send_email' }),
    ).toMatchObject({ ok: false });
    const combo = parseAutomationRuleInput({
      name: 'x',
      trigger: 'post_approved',
      action: 'move_task_status',
    });
    expect(combo).toEqual({
      ok: false,
      errors: [{ field: 'action', code: 'not_allowed_for_trigger' }],
    });
  });

  it('requires a name and a boolean enabled flag', () => {
    expect(
      parseAutomationRuleInput({ name: '  ', trigger: 'post_approved', action: 'create_task' }),
    ).toMatchObject({ ok: false });
    expect(
      parseAutomationRuleInput({
        name: 'x',
        trigger: 'post_approved',
        action: 'create_task',
        enabled: 'yes',
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('parseAutomationConfig', () => {
  it('keeps valid fields and drops invalid ones', () => {
    expect(
      parseAutomationConfig({
        brand_id: 'brand-9',
        task_title: 'Follow up: {title}',
        task_status: 'READY',
        bogus: true,
      }),
    ).toEqual({ brandId: 'brand-9', taskTitle: 'Follow up: {title}', taskStatus: 'READY' });
    expect(parseAutomationConfig({ taskStatus: 'DONE' })).toEqual({});
    expect(parseAutomationConfig('not json')).toEqual({});
    expect(parseAutomationConfig('{"brandId":"b1"}')).toEqual({ brandId: 'b1' });
  });
});

describe('automationRuleMatches', () => {
  it('requires enabled + same trigger', () => {
    expect(
      automationRuleMatches({ trigger: 'post_approved', enabled: true, config: {} }, postApproved),
    ).toBe(true);
    expect(
      automationRuleMatches({ trigger: 'post_approved', enabled: false, config: {} }, postApproved),
    ).toBe(false);
    expect(
      automationRuleMatches({ trigger: 'post_scheduled', enabled: true, config: {} }, postApproved),
    ).toBe(false);
  });

  it('honours the brand filter', () => {
    expect(
      automationRuleMatches(
        { trigger: 'post_approved', enabled: true, config: { brandId: 'brand-1' } },
        postApproved,
      ),
    ).toBe(true);
    expect(
      automationRuleMatches(
        { trigger: 'post_approved', enabled: true, config: { brandId: 'brand-2' } },
        postApproved,
      ),
    ).toBe(false);
  });
});

describe('planAutomationAction', () => {
  it('plans notify and create_task with title template + defaults', () => {
    expect(planAutomationAction({ action: 'notify_workspace', config: {} }, postApproved)).toEqual({
      kind: 'notify_workspace',
    });
    expect(
      planAutomationAction(
        { action: 'create_task', config: { taskTitle: 'Publish check: {title}' } },
        postApproved,
      ),
    ).toEqual({ kind: 'create_task', title: 'Publish check: Launch post', status: 'TODO' });
    expect(planAutomationAction({ action: 'create_task', config: {} }, postApproved)).toEqual({
      kind: 'create_task',
      title: 'Launch post',
      status: 'TODO',
    });
  });

  it('plans move_task_status only for task events, defaulting to IN_REVIEW', () => {
    const taskDone: AutomationEvent = {
      trigger: 'task_completed',
      entityType: 'WorkTask',
      entityId: 'task-1',
      brandId: 'brand-1',
      title: 'Design banner',
    };
    expect(planAutomationAction({ action: 'move_task_status', config: {} }, taskDone)).toEqual({
      kind: 'move_task_status',
      status: 'IN_REVIEW',
    });
    expect(planAutomationAction({ action: 'move_task_status', config: {} }, postApproved)).toBe(
      null,
    );
    expect(planAutomationAction({ action: 'unknown', config: {} }, postApproved)).toBe(null);
  });
});
