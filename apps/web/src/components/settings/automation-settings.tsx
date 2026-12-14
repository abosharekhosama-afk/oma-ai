'use client';

import { Button, Input, Switch } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { SelectField } from '@oma/ui/controls';
import { api } from '../../lib/api';

type Tr = (key: string) => string;

type Rule = {
  id: string;
  name: string;
  trigger: string;
  action: string;
  config: { brand_id: string | null; task_title: string | null; task_status: string | null };
  enabled: boolean;
  created_at: string;
};

type Run = {
  id: string;
  rule_id: string;
  rule_name: string;
  trigger: string;
  action: string;
  entity_type: string;
  entity_id: string;
  status: string;
  detail: string | null;
  created_at: string;
};

const TRIGGERS = ['post_approved', 'post_scheduled', 'request_created', 'task_completed'] as const;
const ACTIONS_BY_TRIGGER: Record<string, string[]> = {
  post_approved: ['notify_workspace', 'create_task'],
  post_scheduled: ['notify_workspace', 'create_task'],
  request_created: ['notify_workspace', 'create_task'],
  task_completed: ['notify_workspace', 'create_task', 'move_task_status'],
};
const TASK_STATUSES = ['BACKLOG', 'TODO', 'READY', 'IN_PROGRESS', 'BLOCKED', 'IN_REVIEW'];

/**
 * Automation rules settings (OMA-027): list/create/toggle/delete rules and
 * the run history. Rules are created disabled unless the switch is turned
 * on explicitly. Server enforces tenant scope + tenant.manage.
 */
export function AutomationSettings({
  t,
  locale,
  canManage,
}: {
  t: Tr;
  locale: string;
  canManage: boolean;
}) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<string>('post_approved');
  const [action, setAction] = useState<string>('notify_workspace');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskStatus, setTaskStatus] = useState<string>('TODO');
  const [enabled, setEnabled] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rulesRes, runsRes] = await Promise.all([
        api<{ data: Rule[] }>('/api/v1/automation/rules'),
        api<{ data: Run[] }>('/api/v1/automation/runs'),
      ]);
      setRules(rulesRes.data ?? []);
      setRuns(runsRes.data ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('automation.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (canManage) void load();
    else setLoading(false);
  }, [canManage, load]);

  function onTriggerChange(next: string) {
    setTrigger(next);
    if (!ACTIONS_BY_TRIGGER[next]?.includes(action)) {
      setAction(ACTIONS_BY_TRIGGER[next]?.[0] ?? 'notify_workspace');
    }
  }

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/api/v1/automation/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          trigger,
          action,
          enabled,
          config: {
            ...(action === 'create_task' && taskTitle.trim()
              ? { taskTitle: taskTitle.trim() }
              : {}),
            ...(action !== 'notify_workspace' ? { taskStatus } : {}),
          },
        }),
      });
      setName('');
      setTaskTitle('');
      setEnabled(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('automation.createFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(rule: Rule, next: boolean) {
    setError(null);
    try {
      await api(`/api/v1/automation/rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: next }),
      });
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, enabled: next } : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('automation.updateFailed'));
    }
  }

  async function remove(rule: Rule) {
    setError(null);
    try {
      await api(`/api/v1/automation/rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('automation.deleteFailed'));
    }
  }

  if (!canManage) {
    return (
      <div className="oma-ws-section" data-testid="automation-settings">
        <h2 className="oma-ws-section-title">{t('automation.title')}</h2>
        <p className="oma-ws-empty-desc">{t('automation.noPermission')}</p>
      </div>
    );
  }

  return (
    <div className="oma-ws-section" data-testid="automation-settings">
      <h2 className="oma-ws-section-title">{t('automation.title')}</h2>
      <p className="oma-ws-empty-desc">{t('automation.description')}</p>
      {error ? (
        <p role="alert" className="oma-field-error">
          {error}
        </p>
      ) : null}

      <div style={{ display: 'grid', gap: 10, marginBlock: 16 }}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('automation.namePlaceholder')}
          aria-label={t('automation.name')}
          maxLength={120}
          data-testid="automation-name"
        />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <SelectField
            value={trigger}
            onChange={(e) => onTriggerChange(e.target.value)}
            aria-label={t('automation.trigger')}
            data-testid="automation-trigger"
          >
            {TRIGGERS.map((id) => (
              <option key={id} value={id}>
                {t(`automation.trigger.${id}`)}
              </option>
            ))}
          </SelectField>
          <SelectField
            value={action}
            onChange={(e) => setAction(e.target.value)}
            aria-label={t('automation.action')}
            data-testid="automation-action"
          >
            {(ACTIONS_BY_TRIGGER[trigger] ?? []).map((id) => (
              <option key={id} value={id}>
                {t(`automation.action.${id}`)}
              </option>
            ))}
          </SelectField>
          {action !== 'notify_workspace' ? (
            <SelectField
              value={taskStatus}
              onChange={(e) => setTaskStatus(e.target.value)}
              aria-label={t('automation.taskStatus')}
              data-testid="automation-task-status"
            >
              {TASK_STATUSES.map((id) => (
                <option key={id} value={id}>
                  {t(`automation.taskStatus.${id}`)}
                </option>
              ))}
            </SelectField>
          ) : null}
        </div>
        {action === 'create_task' ? (
          <Input
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder={t('automation.taskTitlePlaceholder')}
            aria-label={t('automation.taskTitle')}
            maxLength={200}
            data-testid="automation-task-title"
          />
        ) : null}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            <Switch checked={enabled} onChange={setEnabled} data-testid="automation-enabled" />
            <span>{t('automation.enabled')}</span>
          </label>
          <Button
            type="primary"
            loading={busy}
            disabled={!name.trim()}
            onClick={() => void create()}
            data-testid="automation-create"
          >
            {t('automation.create')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="oma-muted">{t('common.loading')}</p>
      ) : rules.length === 0 ? (
        <p className="oma-ws-empty-desc" data-testid="automation-empty">
          {t('automation.empty')}
        </p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {rules.map((rule) => (
            <li
              key={rule.id}
              data-testid="automation-rule"
              style={{
                display: 'flex',
                gap: 12,
                alignItems: 'center',
                flexWrap: 'wrap',
                border: '1px solid var(--oma-border)',
                borderRadius: 'var(--radius-xl)',
                padding: '10px 12px',
                background: 'var(--oma-surface)',
              }}
            >
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <strong>{rule.name}</strong>
                <div className="oma-muted" style={{ fontSize: 'var(--text-meta)' }}>
                  {t(`automation.trigger.${rule.trigger}`)} →{' '}
                  {t(`automation.action.${rule.action}`)}
                  {rule.config.task_title ? ` · ${rule.config.task_title}` : ''}
                </div>
              </div>
              <Switch
                checked={rule.enabled}
                onChange={(next) => void toggle(rule, next)}
                aria-label={t('automation.enabled')}
                data-testid="automation-rule-toggle"
              />
              <Button danger onClick={() => void remove(rule)} data-testid="automation-rule-delete">
                {t('automation.delete')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <h3 style={{ marginBlockStart: 24 }}>{t('automation.runs.title')}</h3>
      {runs.length === 0 ? (
        <p className="oma-ws-empty-desc" data-testid="automation-runs-empty">
          {t('automation.runs.empty')}
        </p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
          {runs.map((run) => (
            <li key={run.id} data-testid="automation-run" className="oma-muted">
              {new Date(run.created_at).toLocaleString(locale)} · {run.rule_name} ·{' '}
              {t(`automation.trigger.${run.trigger}`)} → {t(`automation.action.${run.action}`)} ·{' '}
              {t(`automation.runs.status.${run.status}`)}
              {run.detail ? ` · ${run.detail}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
