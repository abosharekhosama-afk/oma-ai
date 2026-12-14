'use client';

import { Button, Input, Modal, Switch } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, isPlanGateError } from '../../lib/api';
import { getApiError } from '../../lib/brand-api';
import { SelectField, TextArea } from '@oma/ui/controls';

type Tr = (key: string) => string;

type SsoProtocol = 'oidc' | 'saml';
type SsoRole = 'administrator' | 'writer' | 'approver' | 'contributor' | 'guest';
const SSO_ROLES: SsoRole[] = ['administrator', 'writer', 'approver', 'contributor', 'guest'];

type RoleMapping = { group: string; role: SsoRole };

type SsoConfig = {
  domain: string;
  protocol: SsoProtocol;
  enabled: boolean;
  enforce_sso: boolean;
  jit_enabled: boolean;
  oidc_issuer: string | null;
  client_id: string | null;
  has_client_secret: boolean;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  userinfo_url: string | null;
  jwks_uri: string | null;
  saml_metadata_url: string | null;
  saml_entity_id: string | null;
  saml_sso_url: string | null;
  has_certificate: boolean;
  role_mapping: RoleMapping[];
  default_role: SsoRole | null;
  break_glass_user_id: string | null;
  domain_verified: boolean;
  dns_txt_name: string | null;
  dns_txt_value: string | null;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_message: string | null;
  /** Defensive: API may report that SAML assertion sign-in is not live yet. */
  saml_assertion_supported?: boolean;
};

type SsoMember = { user_id: string; name: string; email: string; is_owner: boolean };
type SsoActivity = {
  id: string;
  occurred_at: string;
  action: string;
  actor_email: string | null;
  detail: string | null;
};

type SsoPayload = {
  config: SsoConfig | null;
  plan_sso_enabled: boolean;
  acs_url?: string | null;
  sp_entity_id?: string | null;
  redirect_uri?: string | null;
  saml_assertion_supported?: boolean;
  members?: SsoMember[];
  activity?: SsoActivity[];
};

type Draft = {
  domain: string;
  protocol: SsoProtocol;
  enabled: boolean;
  enforce_sso: boolean;
  jit_enabled: boolean;
  oidc_issuer: string;
  client_id: string;
  client_secret: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_url: string;
  jwks_uri: string;
  saml_metadata_url: string;
  saml_entity_id: string;
  saml_sso_url: string;
  saml_certificate: string;
  role_mapping: RoleMapping[];
  default_role: SsoRole;
  break_glass_user_id: string;
};

const EMPTY_DRAFT: Draft = {
  domain: '',
  protocol: 'oidc',
  enabled: false,
  enforce_sso: false,
  jit_enabled: false,
  oidc_issuer: '',
  client_id: '',
  client_secret: '',
  authorization_endpoint: '',
  token_endpoint: '',
  userinfo_url: '',
  jwks_uri: '',
  saml_metadata_url: '',
  saml_entity_id: '',
  saml_sso_url: '',
  saml_certificate: '',
  role_mapping: [],
  default_role: 'contributor',
  break_glass_user_id: '',
};

function draftFromConfig(config: SsoConfig | null): Draft {
  if (!config) return { ...EMPTY_DRAFT, role_mapping: [] };
  return {
    domain: config.domain ?? '',
    protocol: config.protocol === 'saml' ? 'saml' : 'oidc',
    enabled: Boolean(config.enabled),
    enforce_sso: Boolean(config.enforce_sso),
    jit_enabled: Boolean(config.jit_enabled),
    oidc_issuer: config.oidc_issuer ?? '',
    client_id: config.client_id ?? '',
    client_secret: '',
    authorization_endpoint: config.authorization_endpoint ?? '',
    token_endpoint: config.token_endpoint ?? '',
    userinfo_url: config.userinfo_url ?? '',
    jwks_uri: config.jwks_uri ?? '',
    saml_metadata_url: config.saml_metadata_url ?? '',
    saml_entity_id: config.saml_entity_id ?? '',
    saml_sso_url: config.saml_sso_url ?? '',
    saml_certificate: '',
    role_mapping: (config.role_mapping ?? []).map((row) => ({
      group: row.group ?? '',
      role: SSO_ROLES.includes(row.role) ? row.role : 'contributor',
    })),
    default_role:
      config.default_role && SSO_ROLES.includes(config.default_role)
        ? config.default_role
        : 'contributor',
    break_glass_user_id: config.break_glass_user_id ?? '',
  };
}

/** Write payload; secrets are write-only and omitted when left blank (keeps the stored value). */
function draftPayload(draft: Draft) {
  const orNull = (v: string) => v.trim() || null;
  return {
    domain: draft.domain.trim().toLowerCase(),
    protocol: draft.protocol,
    enabled: draft.enabled,
    enforce_sso: draft.enforce_sso,
    jit_enabled: draft.jit_enabled,
    oidc_issuer: orNull(draft.oidc_issuer),
    client_id: orNull(draft.client_id),
    ...(draft.client_secret.trim() ? { client_secret: draft.client_secret.trim() } : {}),
    authorization_endpoint: orNull(draft.authorization_endpoint),
    token_endpoint: orNull(draft.token_endpoint),
    userinfo_url: orNull(draft.userinfo_url),
    jwks_uri: orNull(draft.jwks_uri),
    saml_metadata_url: orNull(draft.saml_metadata_url),
    saml_entity_id: orNull(draft.saml_entity_id),
    saml_sso_url: orNull(draft.saml_sso_url),
    ...(draft.saml_certificate.trim() ? { saml_certificate: draft.saml_certificate.trim() } : {}),
    role_mapping: draft.role_mapping
      .map((row) => ({ group: row.group.trim(), role: row.role }))
      .filter((row) => row.group),
    default_role: draft.default_role,
    break_glass_user_id: draft.break_glass_user_id || null,
  };
}

function CopyRow({
  t,
  label,
  value,
  testId,
}: {
  t: Tr;
  label: string;
  value: string;
  testId: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="oma-ws-field">
      <label className="oma-ws-label">{label}</label>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Input
          readOnly
          value={value}
          dir="ltr"
          className="oma-ltr"
          data-testid={testId}
          style={{ flex: '1 1 260px', minWidth: 0 }}
          onFocus={(e) => e.target.select()}
        />
        <Button
          data-testid={`${testId}-copy`}
          onClick={() => {
            void navigator.clipboard
              ?.writeText(value)
              .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              })
              .catch(() => undefined);
          }}
        >
          {copied ? t('settings.sso.copied') : t('settings.sso.copy')}
        </Button>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  testId,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  testId: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className="oma-ws-field"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 16,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ flex: '1 1 240px', minWidth: 0 }}>
        <span className="oma-ws-label">{label}</span>
        {hint ? <p className="oma-ws-empty-desc">{hint}</p> : null}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        data-testid={testId}
        aria-label={label}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Workspace SSO (SAML/OIDC) administration — OMA-019..024.
 * Server is authoritative: plan gate, domain verification, enforcement and
 * deprovisioning are enforced by the API; this panel only edits the config.
 */
export function SsoSettings({
  t,
  locale,
  canManage,
}: {
  t: Tr;
  locale: string;
  canManage: boolean;
}) {
  const [payload, setPayload] = useState<SsoPayload | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [planGated, setPlanGated] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'verify' | null>(null);
  const [checks, setChecks] = useState<Array<{ id: string; ok: boolean; message: string }> | null>(
    null,
  );
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [disableTarget, setDisableTarget] = useState<SsoMember | null>(null);
  const [disableBusy, setDisableBusy] = useState(false);
  const [disabledIds, setDisabledIds] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    if (!canManage) return;
    setLoadError(null);
    api<{ data: SsoPayload }>('/api/v1/workspace/sso')
      .then((r) => {
        setPayload(r.data);
        setDraft(draftFromConfig(r.data.config));
        setPlanGated(r.data.plan_sso_enabled === false);
        setLoadError(null);
      })
      .catch((e) => {
        // Defensive: a plan-gated workspace may answer 402 instead of plan_sso_enabled:false.
        // Any other failure keeps its localized server reason with a retry.
        if (isPlanGateError(e)) setPlanGated(true);
        else setLoadError(getApiError(e).message);
      });
  }, [canManage]);
  useEffect(load, [load]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const validate = (): string | null => {
    if (!draft.domain.trim()) return t('settings.sso.validation.domain');
    if (draft.enforce_sso && !draft.break_glass_user_id)
      return t('settings.sso.validation.breakGlass');
    return null;
  };

  const save = async () => {
    const problem = validate();
    if (problem) {
      setNotice({ kind: 'error', text: problem });
      return;
    }
    setBusy('save');
    setNotice(null);
    try {
      const r = await api<{ data: { config: SsoConfig } }>('/api/v1/workspace/sso', {
        method: 'PUT',
        body: JSON.stringify(draftPayload(draft)),
      });
      setPayload((p) => (p ? { ...p, config: r.data.config } : p));
      setDraft(draftFromConfig(r.data.config));
      setNotice({ kind: 'success', text: t('settings.sso.saved') });
    } catch (e) {
      if (isPlanGateError(e)) setPlanGated(true);
      else setNotice({ kind: 'error', text: getApiError(e).message });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    const problem = validate();
    if (problem) {
      setNotice({ kind: 'error', text: problem });
      return;
    }
    setBusy('test');
    setNotice(null);
    setChecks(null);
    try {
      const r = await api<{
        data: { ok: boolean; checks: Array<{ id: string; ok: boolean; message: string }> };
      }>('/api/v1/workspace/sso/test', {
        method: 'POST',
        body: JSON.stringify(draftPayload(draft)),
      });
      setChecks(r.data.checks ?? []);
      setNotice({
        kind: r.data.ok ? 'success' : 'error',
        text: r.data.ok ? t('settings.sso.test.ok') : t('settings.sso.test.failed'),
      });
    } catch (e) {
      if (isPlanGateError(e)) setPlanGated(true);
      else setNotice({ kind: 'error', text: getApiError(e).message });
    } finally {
      setBusy(null);
    }
  };

  const verifyDomain = async () => {
    setBusy('verify');
    setVerifyMsg(null);
    try {
      const r = await api<{
        data: {
          verified: boolean;
          dns_txt_name?: string | null;
          dns_txt_value?: string | null;
          message?: string | null;
        };
      }>('/api/v1/workspace/sso/domain/verify', { method: 'POST', body: JSON.stringify({}) });
      setPayload((p) =>
        p?.config
          ? {
              ...p,
              config: {
                ...p.config,
                domain_verified: r.data.verified,
                dns_txt_name: r.data.dns_txt_name ?? p.config.dns_txt_name,
                dns_txt_value: r.data.dns_txt_value ?? p.config.dns_txt_value,
              },
            }
          : p,
      );
      setVerifyMsg(
        r.data.verified
          ? t('settings.sso.domain.verifiedNow')
          : r.data.message || t('settings.sso.domain.notVerifiedYet'),
      );
    } catch (e) {
      if (isPlanGateError(e)) setPlanGated(true);
      else setVerifyMsg(getApiError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const disableMember = async () => {
    if (!disableTarget) return;
    setDisableBusy(true);
    try {
      await api(
        `/api/v1/workspace/sso/users/${encodeURIComponent(disableTarget.user_id)}/disable`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      setDisabledIds((prev) => new Set(prev).add(disableTarget.user_id));
      setNotice({
        kind: 'success',
        text: t('settings.sso.members.disabledDone').replace('{email}', disableTarget.email),
      });
      setDisableTarget(null);
    } catch (e) {
      if (isPlanGateError(e)) setPlanGated(true);
      else setNotice({ kind: 'error', text: getApiError(e).message });
    } finally {
      setDisableBusy(false);
    }
  };

  const header = (
    <>
      <h2 className="oma-ws-section-title">{t('demo.settings.section.sso')}</h2>
      <p className="oma-ws-empty-desc">{t('settings.sso.body')}</p>
    </>
  );

  if (!canManage) {
    return (
      <div className="oma-ws-section" data-testid="settings-sso">
        {header}
        <p className="oma-ws-empty-desc" data-testid="settings-sso-denied">
          {t('settings.sso.adminOnly')}
        </p>
      </div>
    );
  }
  if (planGated) {
    return (
      <div className="oma-ws-section" data-testid="settings-sso">
        {header}
        <div data-testid="settings-sso-plan-gate">
          <p className="oma-ws-empty-desc">{t('settings.sso.planGate.body')}</p>
          <div className="oma-ws-action-row">
            <Button
              type="primary"
              data-testid="settings-sso-upgrade"
              onClick={() => (window.location.href = '/app/billing')}
            >
              {t('settings.sso.planGate.upgrade')}
            </Button>
          </div>
        </div>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="oma-ws-section" data-testid="settings-sso">
        {header}
        <p className="oma-plx-error" role="alert">
          {loadError}
        </p>
        <div className="oma-ws-action-row">
          <Button onClick={load}>{t('settings.sso.retry')}</Button>
        </div>
      </div>
    );
  }
  if (!payload) {
    return (
      <div className="oma-ws-section" data-testid="settings-sso" aria-busy="true">
        {header}
      </div>
    );
  }

  const config = payload.config;
  const members = payload.members ?? [];
  const activity = payload.activity ?? [];
  const samlAssertionSupported =
    payload.saml_assertion_supported ?? config?.saml_assertion_supported;
  const roleOptions = SSO_ROLES.map((role) => (
    <option key={role} value={role}>
      {t(`members.role.${role}`)}
    </option>
  ));

  const textField = (
    key: keyof Draft,
    labelKey: string,
    opts: { hintKey?: string; placeholder?: string; testId: string; ltr?: boolean },
  ) => (
    <div className="oma-ws-field">
      <label className="oma-ws-label" htmlFor={`sso-${opts.testId}`}>
        {t(labelKey)}
      </label>
      <Input
        id={`sso-${opts.testId}`}
        value={String(draft[key])}
        placeholder={opts.placeholder}
        dir={opts.ltr === false ? undefined : 'ltr'}
        className={opts.ltr === false ? undefined : 'oma-ltr'}
        data-testid={`settings-sso-${opts.testId}`}
        onChange={(e) => set(key, e.target.value as Draft[typeof key])}
      />
      {opts.hintKey ? <p className="oma-ws-empty-desc">{t(opts.hintKey)}</p> : null}
    </div>
  );

  return (
    <div className="oma-ws-section" data-testid="settings-sso">
      {header}
      {notice ? (
        <p
          className={notice.kind === 'error' ? 'oma-plx-error' : 'oma-ws-save-msg'}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          data-testid="settings-sso-notice"
        >
          {notice.text}
        </p>
      ) : null}
      {config?.last_test_at ? (
        <p className="oma-ws-empty-desc" data-testid="settings-sso-last-test">
          {t('settings.sso.test.last')
            .replace('{when}', new Date(config.last_test_at).toLocaleString(locale))
            .replace(
              '{result}',
              config.last_test_ok
                ? t('settings.sso.test.passed')
                : t('settings.sso.test.failedShort'),
            )}
          {config.last_test_message ? ` — ${config.last_test_message}` : ''}
        </p>
      ) : null}

      {textField('domain', 'settings.sso.domain.label', {
        hintKey: 'settings.sso.domain.hint',
        placeholder: 'company.com',
        testId: 'domain',
      })}

      <div className="oma-ws-field">
        <span className="oma-ws-label">{t('settings.sso.protocol.label')}</span>
        <div
          role="group"
          aria-label={t('settings.sso.protocol.label')}
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
        >
          {(['oidc', 'saml'] as SsoProtocol[]).map((protocol) => (
            <Button
              key={protocol}
              type={draft.protocol === protocol ? 'primary' : 'default'}
              aria-pressed={draft.protocol === protocol}
              data-testid={`settings-sso-protocol-${protocol}`}
              onClick={() => set('protocol', protocol)}
            >
              {protocol === 'oidc' ? 'OIDC' : 'SAML'}
            </Button>
          ))}
        </div>
        <p className="oma-ws-empty-desc">{t('settings.sso.protocol.hint')}</p>
      </div>

      {draft.protocol === 'oidc' ? (
        <div data-testid="settings-sso-oidc-fields">
          {textField('oidc_issuer', 'settings.sso.oidc.issuer', {
            hintKey: 'settings.sso.oidc.issuerHint',
            placeholder: 'https://accounts.google.com',
            testId: 'oidc-issuer',
          })}
          {textField('client_id', 'settings.sso.oidc.clientId', { testId: 'client-id' })}
          <div className="oma-ws-field">
            <label className="oma-ws-label" htmlFor="sso-client-secret">
              {t('settings.sso.oidc.clientSecret')}
            </label>
            <Input.Password
              id="sso-client-secret"
              value={draft.client_secret}
              dir="ltr"
              className="oma-ltr"
              autoComplete="new-password"
              placeholder={
                config?.has_client_secret
                  ? t('settings.sso.secretKept')
                  : t('settings.sso.oidc.clientSecretPlaceholder')
              }
              data-testid="settings-sso-client-secret"
              onChange={(e) => set('client_secret', e.target.value)}
            />
            <p className="oma-ws-empty-desc">{t('settings.sso.secretHint')}</p>
          </div>
          <p className="oma-ws-empty-desc">{t('settings.sso.oidc.endpointsHint')}</p>
          {textField('authorization_endpoint', 'settings.sso.oidc.authorizationEndpoint', {
            testId: 'authorization-endpoint',
          })}
          {textField('token_endpoint', 'settings.sso.oidc.tokenEndpoint', {
            testId: 'token-endpoint',
          })}
          {textField('userinfo_url', 'settings.sso.oidc.userinfoUrl', { testId: 'userinfo-url' })}
          {textField('jwks_uri', 'settings.sso.oidc.jwksUri', { testId: 'jwks-uri' })}
          {payload.redirect_uri ? (
            <CopyRow
              t={t}
              label={t('settings.sso.oidc.redirectUri')}
              value={payload.redirect_uri}
              testId="settings-sso-redirect-uri"
            />
          ) : null}
        </div>
      ) : (
        <div data-testid="settings-sso-saml-fields">
          {samlAssertionSupported ? (
            <p className="oma-ws-empty-desc" role="note" data-testid="settings-sso-saml-note">
              {t('settings.sso.saml.notLiveYet')}
            </p>
          ) : null}
          {textField('saml_metadata_url', 'settings.sso.saml.metadataUrl', {
            hintKey: 'settings.sso.saml.metadataUrlHint',
            testId: 'saml-metadata-url',
          })}
          {textField('saml_entity_id', 'settings.sso.saml.entityId', { testId: 'saml-entity-id' })}
          {textField('saml_sso_url', 'settings.sso.saml.ssoUrl', { testId: 'saml-sso-url' })}
          <div className="oma-ws-field">
            <label className="oma-ws-label" htmlFor="sso-saml-certificate">
              {t('settings.sso.saml.certificate')}
            </label>
            <TextArea
              id="sso-saml-certificate"
              value={draft.saml_certificate}
              dir="ltr"
              className="oma-ltr"
              rows={5}
              placeholder={
                config?.has_certificate
                  ? t('settings.sso.secretKept')
                  : '-----BEGIN CERTIFICATE-----'
              }
              data-testid="settings-sso-saml-certificate"
              onChange={(e) => set('saml_certificate', e.target.value)}
            />
            <p className="oma-ws-empty-desc">{t('settings.sso.secretHint')}</p>
          </div>
          {payload.acs_url ? (
            <CopyRow
              t={t}
              label={t('settings.sso.saml.acsUrl')}
              value={payload.acs_url}
              testId="settings-sso-acs-url"
            />
          ) : null}
          {payload.sp_entity_id ? (
            <CopyRow
              t={t}
              label={t('settings.sso.saml.spEntityId')}
              value={payload.sp_entity_id}
              testId="settings-sso-sp-entity-id"
            />
          ) : null}
        </div>
      )}

      <ToggleRow
        label={t('settings.sso.enabled.label')}
        hint={t('settings.sso.enabled.hint')}
        checked={draft.enabled}
        testId="settings-sso-enabled"
        onChange={(v) => set('enabled', v)}
      />
      <ToggleRow
        label={t('settings.sso.jit.label')}
        hint={t('settings.sso.jit.hint')}
        checked={draft.jit_enabled}
        testId="settings-sso-jit"
        onChange={(v) => set('jit_enabled', v)}
      />
      <ToggleRow
        label={t('settings.sso.enforce.label')}
        hint={t('settings.sso.enforce.hint')}
        checked={draft.enforce_sso}
        testId="settings-sso-enforce"
        onChange={(v) => set('enforce_sso', v)}
      />
      {draft.enforce_sso ? (
        <div data-testid="settings-sso-break-glass">
          <p className="oma-plx-error" role="note">
            {t('settings.sso.enforce.warning')}
          </p>
          <div className="oma-ws-field">
            <label className="oma-ws-label">{t('settings.sso.breakGlass.label')}</label>
            <SelectField
              value={draft.break_glass_user_id}
              data-testid="settings-sso-break-glass-select"
              onChange={(e) => set('break_glass_user_id', e.target.value)}
            >
              <option value="">{t('settings.sso.breakGlass.placeholder')}</option>
              {members.map((member) => (
                <option key={member.user_id} value={member.user_id}>
                  {member.name} ({member.email})
                </option>
              ))}
            </SelectField>
            <p className="oma-ws-empty-desc">{t('settings.sso.breakGlass.hint')}</p>
          </div>
        </div>
      ) : null}

      <h3 className="oma-ws-label">{t('settings.sso.roleMapping.title')}</h3>
      <p className="oma-ws-empty-desc">{t('settings.sso.roleMapping.hint')}</p>
      {draft.role_mapping.map((row, index) => (
        <div
          key={index}
          data-testid="settings-sso-role-row"
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          <Input
            value={row.group}
            dir="ltr"
            className="oma-ltr"
            placeholder={t('settings.sso.roleMapping.groupPlaceholder')}
            aria-label={t('settings.sso.roleMapping.group')}
            data-testid={`settings-sso-role-group-${index}`}
            style={{ flex: '1 1 180px', minWidth: 0 }}
            onChange={(e) =>
              set(
                'role_mapping',
                draft.role_mapping.map((r, i) =>
                  i === index ? { ...r, group: e.target.value } : r,
                ),
              )
            }
          />
          <SelectField
            value={row.role}
            aria-label={t('settings.sso.roleMapping.role')}
            data-testid={`settings-sso-role-value-${index}`}
            onChange={(e) =>
              set(
                'role_mapping',
                draft.role_mapping.map((r, i) =>
                  i === index ? { ...r, role: e.target.value as SsoRole } : r,
                ),
              )
            }
          >
            {roleOptions}
          </SelectField>
          <Button
            data-testid={`settings-sso-role-remove-${index}`}
            onClick={() =>
              set(
                'role_mapping',
                draft.role_mapping.filter((_, i) => i !== index),
              )
            }
          >
            {t('settings.sso.roleMapping.remove')}
          </Button>
        </div>
      ))}
      <div className="oma-ws-action-row">
        <Button
          data-testid="settings-sso-role-add"
          onClick={() =>
            set('role_mapping', [...draft.role_mapping, { group: '', role: 'contributor' }])
          }
        >
          {t('settings.sso.roleMapping.add')}
        </Button>
      </div>
      <div className="oma-ws-field">
        <label className="oma-ws-label">{t('settings.sso.defaultRole.label')}</label>
        <SelectField
          value={draft.default_role}
          data-testid="settings-sso-default-role"
          onChange={(e) => set('default_role', e.target.value as SsoRole)}
        >
          {roleOptions}
        </SelectField>
        <p className="oma-ws-empty-desc">{t('settings.sso.defaultRole.hint')}</p>
      </div>

      <h3 className="oma-ws-label">{t('settings.sso.domainVerify.title')}</h3>
      {config?.domain_verified ? (
        <p className="oma-ws-save-msg" role="status" data-testid="settings-sso-domain-verified">
          ✓ {t('settings.sso.domain.verified')}
        </p>
      ) : (
        <p className="oma-ws-empty-desc">{t('settings.sso.domainVerify.hint')}</p>
      )}
      {config?.dns_txt_name ? (
        <CopyRow
          t={t}
          label={t('settings.sso.domainVerify.txtName')}
          value={config.dns_txt_name}
          testId="settings-sso-dns-name"
        />
      ) : null}
      {config?.dns_txt_value ? (
        <CopyRow
          t={t}
          label={t('settings.sso.domainVerify.txtValue')}
          value={config.dns_txt_value}
          testId="settings-sso-dns-value"
        />
      ) : null}
      {!config?.dns_txt_value ? (
        <p className="oma-ws-empty-desc">{t('settings.sso.domainVerify.saveFirst')}</p>
      ) : null}
      <div className="oma-ws-action-row">
        <Button
          data-testid="settings-sso-verify-domain"
          loading={busy === 'verify'}
          disabled={busy !== null || !config}
          onClick={() => void verifyDomain()}
        >
          {t('settings.sso.domainVerify.verify')}
        </Button>
      </div>
      {verifyMsg ? (
        <p className="oma-ws-save-msg" role="status" data-testid="settings-sso-verify-msg">
          {verifyMsg}
        </p>
      ) : null}

      <div className="oma-ws-action-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button
          data-testid="settings-sso-test"
          loading={busy === 'test'}
          disabled={busy !== null}
          onClick={() => void test()}
        >
          {t('settings.sso.test.button')}
        </Button>
        <Button
          type="primary"
          data-testid="settings-sso-save"
          loading={busy === 'save'}
          disabled={busy !== null}
          onClick={() => void save()}
        >
          {t('settings.sso.save')}
        </Button>
      </div>
      {checks ? (
        <ul data-testid="settings-sso-test-checks" style={{ paddingInlineStart: 20 }}>
          {checks.map((check) => {
            const labelKey = `settings.sso.check.${check.id}`;
            const label = t(labelKey);
            return (
              <li key={check.id} data-ok={check.ok ? '1' : '0'}>
                {check.ok ? '✓' : '✕'} {label !== labelKey ? label : check.id}
                {check.message ? <span dir="auto"> — {check.message}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {members.length ? (
        <>
          <h3 className="oma-ws-label">{t('settings.sso.members.title')}</h3>
          <p className="oma-ws-empty-desc">{t('settings.sso.members.hint')}</p>
          <table className="oma-table" data-testid="settings-sso-members">
            <thead>
              <tr>
                <th>{t('settings.sso.members.name')}</th>
                <th>{t('settings.sso.members.email')}</th>
                <th>{t('settings.sso.members.action')}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.user_id}>
                  <td>
                    {member.name}
                    {member.is_owner ? (
                      <span className="oma-ws-badge oma-ws-badge--ghost">
                        {t('settings.sso.members.owner')}
                      </span>
                    ) : null}
                  </td>
                  <td dir="ltr" className="oma-ltr">
                    {member.email}
                  </td>
                  <td>
                    {disabledIds.has(member.user_id) ? (
                      <span data-testid={`settings-sso-member-disabled-${member.user_id}`}>
                        {t('settings.sso.members.disabled')}
                      </span>
                    ) : (
                      <Button
                        danger
                        disabled={member.is_owner}
                        title={member.is_owner ? t('settings.sso.members.ownerHint') : undefined}
                        data-testid={`settings-sso-member-disable-${member.user_id}`}
                        onClick={() => setDisableTarget(member)}
                      >
                        {t('settings.sso.members.disable')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      <h3 className="oma-ws-label">{t('settings.sso.activity.title')}</h3>
      {activity.length ? (
        <table className="oma-table" data-testid="settings-sso-activity">
          <thead>
            <tr>
              <th>{t('settings.sso.activity.when')}</th>
              <th>{t('settings.sso.activity.action')}</th>
              <th>{t('settings.sso.activity.actor')}</th>
              <th>{t('settings.sso.activity.detail')}</th>
            </tr>
          </thead>
          <tbody>
            {activity.map((row) => (
              <tr key={row.id}>
                <td>{new Date(row.occurred_at).toLocaleString(locale)}</td>
                <td dir="auto">{row.action}</td>
                <td dir="ltr" className="oma-ltr">
                  {row.actor_email ?? '—'}
                </td>
                <td dir="auto">{row.detail ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="oma-ws-empty-desc" data-testid="settings-sso-activity-empty">
          {t('settings.sso.activity.empty')}
        </p>
      )}

      <Modal
        open={disableTarget !== null}
        title={t('settings.sso.members.disableTitle')}
        okText={t('settings.sso.members.disable')}
        cancelText={t('demo.create.cancel')}
        okButtonProps={{
          danger: true,
          loading: disableBusy,
          'data-testid': 'settings-sso-disable-confirm',
        }}
        onOk={() => void disableMember()}
        onCancel={() => setDisableTarget(null)}
      >
        <p>
          {t('settings.sso.members.disableBody').replace('{email}', disableTarget?.email ?? '')}
        </p>
      </Modal>
    </div>
  );
}
