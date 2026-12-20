'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Input, OmaSelect } from '@oma/ui/controls';
import {
  adsErrorMessage,
  connectAdsPlatform,
  disconnectAdsConnection,
  formatAdsDateTime,
  listAdsConnections,
  listAdsProviderAccounts,
  listAdsProviderAssets,
  selectAdsConnection,
  syncAdsConnection,
  type AdsConnection,
  type AdsPlatform,
  type AdsProviderAccount,
  type AdsProviderAsset,
} from '../../lib/ads-api';
import type { ApiBrandListItem } from '../../lib/campaign-api';
import { useLocale, useT } from '../../lib/use-locale';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';

type PickerState = {
  accounts?: AdsProviderAccount[];
  assets?: AdsProviderAsset[];
  accountId: string;
  pageId: string;
  igAccountId: string;
  whatsapp: string;
};

/**
 * Ad-account connection settings per brand + platform. Honest gated states:
 * unconfigured platforms list the missing server setting names (never values)
 * and cannot connect; write-disabled connections are read-only.
 */
export function AdsConnections({
  brands,
  initialBrandId,
  onSynced,
}: {
  brands: ApiBrandListItem[];
  initialBrandId?: string;
  onSynced?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const toast = useToast();
  const [brandId, setBrandId] = useState('');
  const [connections, setConnections] = useState<AdsConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pickers, setPickers] = useState<Partial<Record<AdsPlatform, PickerState>>>({});
  const [disconnectPlatform, setDisconnectPlatform] = useState<AdsPlatform | null>(null);

  useEffect(() => {
    if (!brandId && brands.length) {
      setBrandId(
        initialBrandId && brands.some((b) => b.id === initialBrandId)
          ? initialBrandId
          : brands[0].id,
      );
    }
  }, [brands, brandId, initialBrandId]);

  const load = useCallback(async () => {
    if (!brandId) return;
    setError(null);
    try {
      const res = await listAdsConnections(brandId);
      setConnections(res.data);
    } catch (err) {
      setConnections(null);
      setError(adsErrorMessage(err, t, 'ads.connections.loadError'));
    }
  }, [brandId, t]);

  useEffect(() => {
    setPickers({});
    void load();
  }, [load]);

  function pickerFor(conn: AdsConnection): PickerState {
    return (
      pickers[conn.platform] ?? {
        accountId: conn.external_account_id ?? '',
        pageId: conn.page_id ?? '',
        igAccountId: conn.ig_account_id ?? '',
        whatsapp: conn.whatsapp_number ?? '',
      }
    );
  }

  function setPicker(platform: AdsPlatform, patch: Partial<PickerState>, conn: AdsConnection) {
    setPickers((prev) => ({
      ...prev,
      [platform]: { ...pickerFor(conn), ...prev[platform], ...patch },
    }));
  }

  async function connect(conn: AdsConnection) {
    setBusy(`${conn.platform}:connect`);
    try {
      const res = await connectAdsPlatform(conn.platform, brandId);
      if (res.data.authorize_url) {
        toast.push(t('ads.toast.redirecting'), 'success');
        window.location.assign(res.data.authorize_url);
        return;
      }
      toast.push(
        res.data.mode === 'fixture'
          ? t('ads.toast.fixtureConnected')
          : t('ads.toast.connectionSaved'),
        'success',
      );
      await load();
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function loadAccounts(conn: AdsConnection) {
    setBusy(`${conn.platform}:accounts`);
    try {
      const res = await listAdsProviderAccounts(conn.platform, brandId);
      setPicker(conn.platform, { accounts: res.data }, conn);
      if (!res.data.length) toast.push(t('ads.connections.noAccounts'), 'danger');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function loadAssets(conn: AdsConnection) {
    setBusy(`${conn.platform}:assets`);
    try {
      const res = await listAdsProviderAssets(conn.platform, brandId);
      setPicker(conn.platform, { assets: res.data }, conn);
      if (!res.data.length) toast.push(t('ads.connections.noAssets'), 'danger');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function saveSelection(conn: AdsConnection) {
    const picker = pickerFor(conn);
    const whatsappDigits = picker.whatsapp.replace(/[^0-9]/g, '');
    if (picker.whatsapp.trim() && (whatsappDigits.length < 7 || whatsappDigits.length > 15)) {
      toast.push(t('ads.validation.whatsapp'), 'danger');
      return;
    }
    setBusy(`${conn.platform}:select`);
    try {
      const res = await selectAdsConnection(conn.platform, {
        brand_id: brandId,
        ...(picker.accountId ? { ad_account_id: picker.accountId } : {}),
        ...(picker.pageId ? { page_id: picker.pageId } : {}),
        ...(picker.igAccountId ? { ig_account_id: picker.igAccountId } : {}),
        ...(whatsappDigits ? { whatsapp_number: whatsappDigits } : {}),
      });
      setConnections((prev) =>
        prev ? prev.map((c) => (c.platform === conn.platform ? res.data : c)) : prev,
      );
      toast.push(t('ads.toast.connectionSaved'), 'success');
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function sync(conn: AdsConnection) {
    setBusy(`${conn.platform}:sync`);
    try {
      const res = await syncAdsConnection(conn.platform, brandId);
      toast.push(
        t('ads.connections.syncResult')
          .replace('{imported}', String(res.data.imported))
          .replace('{updated}', String(res.data.updated))
          .replace('{metrics}', String(res.data.metricRows)),
        'success',
      );
      await load();
      onSynced?.();
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  async function syncAll() {
    const targets = (connections ?? []).filter((c) => c.connected || c.status === 'FIXTURE');
    if (!targets.length) {
      toast.push(t('ads.connections.noConnected'), 'danger');
      return;
    }
    setBusy('sync-all');
    let done = 0;
    for (const conn of targets) {
      try {
        await syncAdsConnection(conn.platform, brandId);
        done += 1;
      } catch (err) {
        toast.push(`${t(`ads.platform.${conn.platform}`)}: ${adsErrorMessage(err, t)}`, 'danger');
      }
    }
    toast.push(
      t('ads.connections.syncAllResult')
        .replace('{done}', String(done))
        .replace('{total}', String(targets.length)),
      done === targets.length ? 'success' : 'danger',
    );
    setBusy(null);
    await load();
    onSynced?.();
  }

  async function disconnect() {
    if (!disconnectPlatform) return;
    setBusy(`${disconnectPlatform}:disconnect`);
    try {
      await disconnectAdsConnection(disconnectPlatform, brandId);
      toast.push(t('ads.toast.disconnected'), 'success');
      setDisconnectPlatform(null);
      await load();
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="oma-ads__card" id="ads-connections" aria-label={t('ads.connections.title')}>
      <div className="oma-ads__connections-head">
        <div>
          <h2>{t('ads.connections.title')}</h2>
          <p className="oma-ads__sub">{t('ads.connections.subtitle')}</p>
        </div>
        <div className="oma-ads__head-actions">
          <span className="oma-ads__filter">
            <OmaSelect
              value={brandId}
              onChange={setBrandId}
              options={brands.map((b) => ({ value: b.id, label: b.name }))}
            />
          </span>
          <button
            type="button"
            className="oma-ads__btn"
            disabled={busy !== null || !brandId}
            onClick={() => void syncAll()}
          >
            {t('ads.action.syncAll')}
          </button>
        </div>
      </div>

      {!brands.length ? (
        <p className="oma-ads__sub">{t('ads.connections.noBrand')}</p>
      ) : error ? (
        <div>
          <p className="oma-ads__error" role="alert">
            {error}
          </p>
          <button type="button" className="oma-ads__btn" onClick={() => void load()}>
            {t('ads.action.refresh')}
          </button>
        </div>
      ) : connections === null ? (
        <p className="oma-ads__sub">{t('ads.connections.title')}…</p>
      ) : (
        <div className="oma-ads__connections">
          {connections.map((conn) => {
            const fixture = conn.status === 'FIXTURE';
            const usable = conn.connected || fixture;
            const picker = pickerFor(conn);
            const platformBusy = busy?.startsWith(`${conn.platform}:`) ?? false;
            return (
              <article key={conn.platform} className="oma-ads__connection">
                <header className="oma-ads__connection-head">
                  <h3>{t(`ads.platform.${conn.platform}`)}</h3>
                  <span className="oma-ads__badges">
                    <span
                      className="oma-ads__badge"
                      data-tone={conn.connected ? 'success' : fixture ? 'demo' : 'neutral'}
                    >
                      {conn.connected
                        ? t('ads.connections.connected')
                        : t('ads.connections.notConnected')}
                    </span>
                    <span
                      className="oma-ads__badge"
                      data-tone={conn.configured ? 'info' : 'warning'}
                    >
                      {conn.configured
                        ? t('ads.connections.configured')
                        : t('ads.connections.notConfigured')}
                    </span>
                    <span
                      className="oma-ads__badge"
                      data-tone={conn.write_enabled ? 'success' : 'neutral'}
                    >
                      {conn.write_enabled
                        ? t('ads.connections.writeEnabled')
                        : t('ads.connections.writeDisabled')}
                    </span>
                  </span>
                </header>

                {conn.platform === 'meta' ? (
                  <p className="oma-ads__sub">{t('ads.connections.metaNote')}</p>
                ) : null}
                {fixture ? <p className="oma-ads__sub">{t('ads.connections.fixture')}</p> : null}
                {!conn.configured ? (
                  <p className="oma-ads__sub">{t('ads.connections.notConfiguredBody')}</p>
                ) : !conn.write_enabled && usable ? (
                  <p className="oma-ads__sub">{t('ads.connections.writeDisabledBody')}</p>
                ) : null}
                {conn.missing_env.length ? (
                  <p className="oma-ads__sub" dir="ltr">
                    {t('ads.connections.missingEnv').replace(
                      '{names}',
                      conn.missing_env.join(', '),
                    )}
                  </p>
                ) : null}
                {conn.scopes.length ? (
                  <p className="oma-ads__sub" dir="ltr">
                    {t('ads.connections.scopes').replace('{scopes}', conn.scopes.join(', '))}
                  </p>
                ) : null}

                <dl className="oma-ads__kv">
                  <div>
                    <dt>{t('ads.connections.account')}</dt>
                    <dd>
                      {conn.external_account_name ?? conn.external_account_id ?? '—'}
                      {conn.currency ? ` · ${conn.currency}` : ''}
                    </dd>
                  </div>
                  {conn.platform === 'meta' ? (
                    <>
                      <div>
                        <dt>{t('ads.connections.page')}</dt>
                        <dd dir="ltr">{conn.page_id ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>{t('ads.connections.igAccount')}</dt>
                        <dd dir="ltr">{conn.ig_account_id ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>{t('ads.connections.whatsappNumber')}</dt>
                        <dd dir="ltr">{conn.whatsapp_number ?? '—'}</dd>
                      </div>
                    </>
                  ) : null}
                  <div>
                    <dt>{t('ads.connections.lastSync')}</dt>
                    <dd>
                      {conn.last_sync_at
                        ? formatAdsDateTime(conn.last_sync_at, locale)
                        : t('ads.connections.never')}
                    </dd>
                  </div>
                  {conn.token_expires_at ? (
                    <div>
                      <dt>{t('ads.connections.tokenExpires')}</dt>
                      <dd>{formatAdsDateTime(conn.token_expires_at, locale)}</dd>
                    </div>
                  ) : null}
                </dl>
                {conn.last_error ? (
                  <p className="oma-ads__error" role="alert">
                    {t('ads.connections.lastError').replace('{error}', conn.last_error)}
                  </p>
                ) : null}

                <div className="oma-ads__row-actions oma-ads__connection-actions">
                  {!usable ? (
                    <button
                      type="button"
                      className="oma-ads__btn"
                      data-primary="true"
                      disabled={platformBusy || !conn.configured}
                      onClick={() => void connect(conn)}
                    >
                      {t('ads.action.connect')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="oma-ads__btn"
                        disabled={platformBusy}
                        onClick={() => void loadAccounts(conn)}
                      >
                        {t('ads.action.chooseAccount')}
                      </button>
                      {conn.platform === 'meta' ? (
                        <button
                          type="button"
                          className="oma-ads__btn"
                          disabled={platformBusy}
                          onClick={() => void loadAssets(conn)}
                        >
                          {t('ads.action.chooseAssets')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="oma-ads__btn"
                        disabled={platformBusy}
                        onClick={() => void sync(conn)}
                      >
                        {t('ads.action.syncNow')}
                      </button>
                      <button
                        type="button"
                        className="oma-ads__btn"
                        disabled={platformBusy}
                        onClick={() => setDisconnectPlatform(conn.platform)}
                      >
                        {t('ads.action.disconnect')}
                      </button>
                    </>
                  )}
                </div>

                {usable && (picker.accounts || picker.assets || conn.platform === 'meta') ? (
                  <div className="oma-ads__form-grid oma-ads__picker">
                    {picker.accounts ? (
                      <Field label={t('ads.connections.selectAccount')}>
                        <OmaSelect
                          value={picker.accountId}
                          onChange={(value) => setPicker(conn.platform, { accountId: value }, conn)}
                          options={[
                            { value: '', label: '—' },
                            ...picker.accounts.map((a) => ({
                              value: a.id,
                              label: `${a.name}${a.currency ? ` · ${a.currency}` : ''} (${a.id})`,
                            })),
                          ]}
                        />
                      </Field>
                    ) : null}
                    {picker.assets ? (
                      <>
                        <Field label={t('ads.connections.selectPage')}>
                          <OmaSelect
                            value={picker.pageId}
                            onChange={(value) => {
                              const asset = picker.assets?.find((a) => a.pageId === value);
                              setPicker(
                                conn.platform,
                                {
                                  pageId: value,
                                  igAccountId: asset?.igAccountId ?? picker.igAccountId,
                                },
                                conn,
                              );
                            }}
                            options={[
                              { value: '', label: '—' },
                              ...picker.assets.map((a) => ({
                                value: a.pageId,
                                label: `${a.pageName ?? a.pageId} (${a.pageId})`,
                              })),
                            ]}
                          />
                        </Field>
                        <Field label={t('ads.connections.selectIg')}>
                          <OmaSelect
                            value={picker.igAccountId}
                            onChange={(value) =>
                              setPicker(conn.platform, { igAccountId: value }, conn)
                            }
                            options={[
                              { value: '', label: '—' },
                              ...picker.assets
                                .filter((a) => a.igAccountId)
                                .map((a) => ({
                                  value: a.igAccountId as string,
                                  label: `${a.igUsername ?? a.igAccountId} (${a.igAccountId})`,
                                })),
                            ]}
                          />
                        </Field>
                      </>
                    ) : null}
                    {conn.platform === 'meta' ? (
                      <Field
                        label={t('ads.connections.whatsappNumber')}
                        help={t('ads.connections.whatsappHint')}
                      >
                        <Input
                          dir="ltr"
                          inputMode="tel"
                          value={picker.whatsapp}
                          onChange={(e) =>
                            setPicker(conn.platform, { whatsapp: e.target.value }, conn)
                          }
                          placeholder="9705xxxxxxxx"
                        />
                      </Field>
                    ) : null}
                    <div className="oma-ads__picker-save">
                      <button
                        type="button"
                        className="oma-ads__btn"
                        data-primary="true"
                        disabled={platformBusy}
                        onClick={() => void saveSelection(conn)}
                      >
                        {t('ads.action.saveSelection')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      <Dialog
        open={disconnectPlatform !== null}
        title={t('ads.confirm.disconnectTitle')}
        onClose={() => setDisconnectPlatform(null)}
      >
        <p>{t('ads.confirm.disconnectBody')}</p>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setDisconnectPlatform(null)}>{t('ads.action.cancel')}</Button>
          <Button type="primary" loading={busy !== null} onClick={() => void disconnect()}>
            {t('ads.action.disconnect')}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
