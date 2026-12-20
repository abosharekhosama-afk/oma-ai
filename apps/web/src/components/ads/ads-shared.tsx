'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button, DateField, Field, Input } from '@oma/ui/controls';
import {
  adsActionsFor,
  adsErrorMessage,
  isAdsAccountNotConnected,
  manageAdsCampaign,
  syncAdsCampaignNow,
  transitionAdsCampaign,
  updateAdsCampaign,
  type AdsCampaign,
  type AdsMode,
  type AdsTransitionAction,
} from '../../lib/ads-api';
import { useT } from '../../lib/use-locale';
import { Dialog } from '../ui/dialog';
import { useToast } from '../ui/toast';

const STATUS_TONE: Record<AdsCampaign['status'], string> = {
  draft: 'neutral',
  pending_approval: 'warning',
  paused: 'neutral',
  active: 'success',
  completed: 'info',
  failed: 'danger',
  archived: 'neutral',
};

export function AdsBadges({ campaign }: { campaign: AdsCampaign }) {
  const t = useT();
  return (
    <span className="oma-ads__badges">
      <span className="oma-ads__badge" data-tone="info">
        {t(`ads.platform.${campaign.platform}`)}
      </span>
      <span className="oma-ads__badge" data-tone={STATUS_TONE[campaign.status]}>
        {t(`ads.status.${campaign.status}`)}
      </span>
      <span
        className="oma-ads__badge"
        data-tone={campaign.origin === 'platform' ? 'warning' : 'neutral'}
      >
        {t(`ads.origin.${campaign.origin ?? 'oma'}`)}
      </span>
      {campaign.mode === 'demo' ? (
        <span className="oma-ads__badge" data-tone="demo">
          {t('ads.mode.demo')}
        </span>
      ) : campaign.mode === 'live' ? (
        <span className="oma-ads__badge" data-tone="success">
          {t('ads.mode.live')}
        </span>
      ) : null}
      {campaign.destination_type === 'whatsapp' ? (
        <span className="oma-ads__badge" data-tone="success">
          {t('ads.destination.whatsapp')}
        </span>
      ) : null}
      {campaign.external_status ? (
        <span className="oma-ads__badge" data-tone="neutral" dir="ltr">
          {t('ads.externalStatus')}: {campaign.external_status}
        </span>
      ) : null}
    </span>
  );
}

type ConfirmState = {
  title: string;
  body: string;
  run: () => Promise<void>;
};

/**
 * Lifecycle + manage buttons for one campaign. On-provider campaigns route
 * pause/resume/archive/budget/end-date through the manage endpoint (provider
 * first); local campaigns use transitions/PATCH. Spend-affecting actions ask
 * for confirmation. On the honest account-not-connected refusal it reports
 * through onBlocked so the page can show the connect-account state.
 */
export function AdsCampaignActions({
  campaign,
  onChanged,
  onBlocked,
  showDetailsLink = false,
}: {
  campaign: AdsCampaign;
  onChanged: (next: AdsCampaign) => void;
  onBlocked: (campaign: AdsCampaign) => void;
  showDetailsLink?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [endDateOpen, setEndDateOpen] = useState(false);
  const [budgetTotal, setBudgetTotal] = useState('');
  const [budgetDaily, setBudgetDaily] = useState('');
  const [endDate, setEndDate] = useState('');

  const external = Boolean(campaign.external_campaign_id);
  const editableLocal = campaign.status === 'draft' || campaign.status === 'paused';
  const canManageMoney =
    campaign.status !== 'archived' &&
    campaign.status !== 'completed' &&
    campaign.status !== 'failed' &&
    (external || editableLocal);

  function fail(err: unknown) {
    if (isAdsAccountNotConnected(err)) {
      onBlocked(campaign);
    } else {
      toast.push(adsErrorMessage(err, t), 'danger');
    }
  }

  async function run(action: AdsTransitionAction, mode?: AdsMode) {
    const key = `${action}:${mode ?? ''}`;
    setBusy(key);
    try {
      // On-provider pause/resume/archive go through manage (provider first).
      if (external && (action === 'pause' || action === 'resume' || action === 'archive')) {
        const res = await manageAdsCampaign(campaign.id, { action });
        toast.push(
          t(
            action === 'pause'
              ? 'ads.toast.paused'
              : action === 'archive'
                ? 'ads.toast.archived'
                : 'ads.toast.liveNow',
          ),
          'success',
        );
        onChanged(res.data);
        return;
      }
      const res = await transitionAdsCampaign(campaign.id, action, mode);
      if (res.provider?.created_paused) {
        // Live activation created the provider objects PAUSED; resume goes live.
        toast.push(t('ads.toast.createdPaused'), 'success');
      } else if (action === 'duplicate') {
        toast.push(t('ads.toast.duplicated'), 'success');
      } else if (action === 'pause') {
        toast.push(t('ads.toast.paused'), 'success');
      } else if (action === 'archive') {
        toast.push(t('ads.toast.archived'), 'success');
      } else if (action === 'resume' && campaign.mode === 'live') {
        toast.push(t('ads.toast.liveNow'), 'success');
      } else {
        toast.push(t('ads.toast.transition'), 'success');
      }
      onChanged(res.data);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  function requestRun(action: AdsTransitionAction, mode?: AdsMode) {
    const confirmFor: Partial<Record<AdsTransitionAction, [string, string]>> = {
      pause: ['ads.confirm.pauseTitle', 'ads.confirm.pauseBody'],
      archive: ['ads.confirm.archiveTitle', 'ads.confirm.archiveBody'],
      duplicate: ['ads.confirm.duplicateTitle', 'ads.confirm.duplicateBody'],
    };
    if (action === 'resume' && campaign.mode === 'live') {
      setConfirm({
        title: t('ads.confirm.resumeLiveTitle'),
        body: t('ads.confirm.resumeLiveBody'),
        run: () => run(action, mode),
      });
      return;
    }
    if (action === 'activate' && mode === 'live') {
      setConfirm({
        title: t('ads.action.activateLive'),
        body: t('ads.live.explanation'),
        run: () => run(action, mode),
      });
      return;
    }
    const keys = confirmFor[action];
    if (keys) {
      setConfirm({ title: t(keys[0]), body: t(keys[1]), run: () => run(action, mode) });
      return;
    }
    void run(action, mode);
  }

  async function syncNow() {
    setBusy('sync-now');
    try {
      const res = await syncAdsCampaignNow(campaign.id);
      toast.push(t('ads.toast.syncNowDone'), 'success');
      onChanged(res.data);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  async function saveBudget() {
    const total = Number(budgetTotal);
    const daily = budgetDaily === '' ? null : Number(budgetDaily);
    if (
      !Number.isFinite(total) ||
      total <= 0 ||
      (daily !== null && (!Number.isFinite(daily) || daily <= 0 || daily > total))
    ) {
      toast.push(t('ads.validation.budgetTotal'), 'danger');
      return;
    }
    setBusy('budget');
    try {
      const res = external
        ? await manageAdsCampaign(campaign.id, {
            action: 'budget',
            budget_total: total,
            budget_daily: daily,
          })
        : await updateAdsCampaign(campaign.id, {
            budget_total: total,
            ...(daily !== null ? { budget_daily: daily } : {}),
          });
      toast.push(t('ads.toast.budgetUpdated'), 'success');
      setBudgetOpen(false);
      onChanged(res.data);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  async function saveEndDate() {
    if (!endDate || endDate < campaign.start_date.slice(0, 10)) {
      toast.push(t('ads.validation.dates'), 'danger');
      return;
    }
    setBusy('end_date');
    try {
      const res = external
        ? await manageAdsCampaign(campaign.id, { action: 'end_date', end_date: endDate })
        : await updateAdsCampaign(campaign.id, { end_date: endDate });
      toast.push(t('ads.toast.endDateUpdated'), 'success');
      setEndDateOpen(false);
      onChanged(res.data);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <span className="oma-ads__row-actions">
      {adsActionsFor(campaign).map((item) => {
        const key = `${item.action}:${item.mode ?? ''}`;
        const label =
          item.action === 'resume' && campaign.mode === 'live'
            ? t('ads.action.resumeLive')
            : t(item.labelKey);
        return (
          <button
            key={key}
            type="button"
            className="oma-ads__btn"
            data-primary={item.primary ? 'true' : 'false'}
            disabled={busy !== null}
            onClick={() => requestRun(item.action, item.mode)}
          >
            {label}
          </button>
        );
      })}
      {external && campaign.status !== 'archived' ? (
        <button
          type="button"
          className="oma-ads__btn"
          disabled={busy !== null}
          onClick={() => void syncNow()}
        >
          {t('ads.action.syncNow')}
        </button>
      ) : null}
      {canManageMoney ? (
        <>
          <button
            type="button"
            className="oma-ads__btn"
            disabled={busy !== null}
            onClick={() => {
              setBudgetTotal(String(campaign.budget_total));
              setBudgetDaily(campaign.budget_daily == null ? '' : String(campaign.budget_daily));
              setBudgetOpen(true);
            }}
          >
            {t('ads.action.editBudget')}
          </button>
          <button
            type="button"
            className="oma-ads__btn"
            disabled={busy !== null}
            onClick={() => {
              setEndDate(campaign.end_date?.slice(0, 10) ?? '');
              setEndDateOpen(true);
            }}
          >
            {t('ads.action.editEndDate')}
          </button>
        </>
      ) : null}
      {showDetailsLink ? (
        <Link className="oma-ads__btn" href={`/app/ads/${campaign.id}`}>
          {t('ads.action.viewDetails')}
        </Link>
      ) : null}

      <Dialog open={confirm !== null} title={confirm?.title} onClose={() => setConfirm(null)}>
        <p>{confirm?.body}</p>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setConfirm(null)}>{t('ads.action.cancel')}</Button>
          <Button
            type="primary"
            loading={busy !== null}
            onClick={() => {
              const pending = confirm;
              setConfirm(null);
              if (pending) void pending.run();
            }}
          >
            {t('ads.action.confirm')}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={budgetOpen}
        title={t('ads.manage.budgetTitle')}
        onClose={() => setBudgetOpen(false)}
      >
        {external ? <p className="oma-ads__sub">{t('ads.manage.providerNote')}</p> : null}
        <div className="oma-ads__form-grid">
          <Field label={t('ads.field.budgetTotal')}>
            <Input
              type="number"
              min={0}
              value={budgetTotal}
              onChange={(e) => setBudgetTotal(e.target.value)}
            />
          </Field>
          <Field label={t('ads.field.budgetDaily')}>
            <Input
              type="number"
              min={0}
              value={budgetDaily}
              onChange={(e) => setBudgetDaily(e.target.value)}
            />
          </Field>
        </div>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setBudgetOpen(false)}>{t('ads.action.cancel')}</Button>
          <Button type="primary" loading={busy === 'budget'} onClick={() => void saveBudget()}>
            {t('ads.action.save')}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={endDateOpen}
        title={t('ads.manage.endDateTitle')}
        onClose={() => setEndDateOpen(false)}
      >
        {external ? <p className="oma-ads__sub">{t('ads.manage.providerNote')}</p> : null}
        <Field label={t('ads.field.endDate')}>
          <DateField value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
        <div className="oma-ads__wizard-actions">
          <Button onClick={() => setEndDateOpen(false)}>{t('ads.action.cancel')}</Button>
          <Button type="primary" loading={busy === 'end_date'} onClick={() => void saveEndDate()}>
            {t('ads.action.save')}
          </Button>
        </div>
      </Dialog>
    </span>
  );
}

/** Blocked-live banner: honest state + connect CTA + demo alternative. */
export function AdsBlockedBanner({
  campaign,
  onDismiss,
  onChanged,
}: {
  campaign: AdsCampaign;
  onDismiss: () => void;
  onChanged: (next: AdsCampaign) => void;
}) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function activateDemo() {
    setBusy(true);
    try {
      const res = await transitionAdsCampaign(campaign.id, 'activate', 'demo');
      toast.push(t('ads.toast.transition'), 'success');
      onChanged(res.data);
      onDismiss();
    } catch (err) {
      toast.push(adsErrorMessage(err, t), 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="oma-ads__banner" data-tone="warning" role="alert">
      <div>
        <h2>{t('ads.blocked.title')}</h2>
        <p>
          {t('errors.ads.account_not_connected')} {t('ads.blocked.body')}
        </p>
      </div>
      <div className="oma-ads__banner-actions">
        <a className="oma-ads__btn" data-primary="true" href="#ads-connections">
          {t('ads.action.connectAccount')}
        </a>
        <button
          type="button"
          className="oma-ads__btn"
          disabled={busy}
          onClick={() => void activateDemo()}
        >
          {t('ads.blocked.demoAlternative')}
        </button>
        <button type="button" className="oma-ads__btn" onClick={onDismiss}>
          {t('ads.action.cancel')}
        </button>
      </div>
    </div>
  );
}
