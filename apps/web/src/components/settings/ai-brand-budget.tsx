'use client';

import { Button } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_BRAND_WEEKLY_AI_CALLS,
  MAX_BRAND_WEEKLY_AI_CALLS,
  MIN_BRAND_WEEKLY_AI_CALLS,
} from '@oma/domain/browser';
import { getApiError } from '../../lib/brand-api';
import { aiBrandBudgetApi, type AiBrandBudget } from '../../lib/content-hooks';

type Tr = (key: string) => string;

/** Weekly AI budget per brand: usage meter, 80% warning, and the limit setting. */
export function AiBrandBudgetSettings({
  t,
  locale,
  canEdit,
}: {
  t: Tr;
  locale: string;
  canEdit: boolean;
}) {
  const [rows, setRows] = useState<Array<AiBrandBudget & { brand_name?: string }> | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    aiBrandBudgetApi
      .list()
      .then((r) => setRows(r.data))
      .catch((e) => setError(getApiError(e).message));
  }, []);
  useEffect(load, [load]);

  const save = (brandId: string, value: number | null) => {
    setBusy(brandId);
    setError(null);
    aiBrandBudgetApi
      .set(brandId, value)
      .then(() => {
        setDraft((d) => {
          const { [brandId]: _drop, ...rest } = d;
          return rest;
        });
        load();
      })
      .catch((e) => setError(getApiError(e).message))
      .finally(() => setBusy(null));
  };

  if (!rows) return error ? <p className="oma-plx-error">{error}</p> : null;
  if (!rows.length) return null;
  const date = (iso: string) => new Date(iso).toLocaleDateString(locale);

  return (
    <div data-testid="settings-ai-brand-budget">
      <h3 className="oma-ws-label">{t('settings.ai.brandBudget.title')}</h3>
      <p className="oma-ws-empty-desc">{t('settings.ai.brandBudget.body')}</p>
      {error ? (
        <p className="oma-plx-error" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="oma-ai-budget__list">
        {rows.map((r) => {
          const value = draft[r.brand_id] ?? String(r.weekly_calls);
          return (
            <li key={r.brand_id} className="oma-ai-budget__row" data-status={r.status}>
              <div className="oma-ai-budget__line">
                <strong>{r.brand_name ?? r.brand_id}</strong>
                <span className="oma-ltr" data-testid="ai-budget-usage">
                  {r.used} / {r.weekly_calls} ({r.pct}%)
                </span>
              </div>
              <progress
                className="oma-ai-budget__meter"
                max={100}
                value={Math.min(100, r.pct)}
                aria-label={t('settings.ai.brandBudget.meter')}
              />
              {r.status === 'warn' ? (
                <p
                  className="oma-banner oma-banner-warning"
                  role="status"
                  data-testid="ai-budget-warn"
                >
                  {t('settings.ai.brandBudget.warn').replace('{pct}', String(r.pct))}
                </p>
              ) : null}
              {r.status === 'exceeded' ? (
                <p
                  className="oma-banner oma-banner-danger"
                  role="alert"
                  data-testid="ai-budget-exceeded"
                >
                  {t('settings.ai.brandBudget.exceeded').replace('{date}', date(r.resets_at))}
                </p>
              ) : (
                <p className="oma-muted">
                  {t('settings.ai.brandBudget.resets').replace('{date}', date(r.resets_at))}
                  {' · '}
                  {t('settings.ai.brandBudget.background').replace(
                    '{n}',
                    String(r.background_limit),
                  )}
                </p>
              )}
              {canEdit ? (
                <div className="oma-ws-action-row">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={MIN_BRAND_WEEKLY_AI_CALLS}
                    max={MAX_BRAND_WEEKLY_AI_CALLS}
                    value={value}
                    aria-label={t('settings.ai.brandBudget.limit')}
                    onChange={(e) => setDraft((d) => ({ ...d, [r.brand_id]: e.target.value }))}
                    data-testid="ai-budget-input"
                  />
                  <Button
                    disabled={busy === r.brand_id || !Number.isFinite(Number(value))}
                    onClick={() => save(r.brand_id, Number(value))}
                    data-testid="ai-budget-save"
                  >
                    {t('settings.ai.brandBudget.save')}
                  </Button>
                  {!r.is_default ? (
                    <Button
                      disabled={busy === r.brand_id}
                      onClick={() => save(r.brand_id, null)}
                      data-testid="ai-budget-reset"
                    >
                      {t('settings.ai.brandBudget.reset').replace(
                        '{n}',
                        String(DEFAULT_BRAND_WEEKLY_AI_CALLS),
                      )}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
