'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  adsActionsFor,
  isAdsAccountNotConnected,
  transitionAdsCampaign,
  type AdsCampaign,
  type AdsMode,
  type AdsTransitionAction,
} from '../../lib/ads-api';
import { useT } from '../../lib/use-locale';
import { useToast } from '../ui/toast';

const STATUS_TONE: Record<AdsCampaign['status'], string> = {
  draft: 'neutral',
  pending_approval: 'warning',
  paused: 'neutral',
  active: 'success',
  completed: 'info',
  failed: 'danger',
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
      {campaign.mode === 'demo' ? (
        <span className="oma-ads__badge" data-tone="demo">
          {t('ads.mode.demo')}
        </span>
      ) : campaign.mode === 'live' ? (
        <span className="oma-ads__badge" data-tone="success">
          {t('ads.mode.live')}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Lifecycle buttons for one campaign. On the honest 409
 * (no connected ad account) it reports through onBlocked so the page can
 * show the connect-account state instead of a generic error.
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

  async function run(action: AdsTransitionAction, mode?: AdsMode) {
    const key = `${action}:${mode ?? ''}`;
    setBusy(key);
    try {
      const res = await transitionAdsCampaign(campaign.id, action, mode);
      toast.push(
        t(action === 'duplicate' ? 'ads.toast.duplicated' : 'ads.toast.transition'),
        'success',
      );
      onChanged(res.data);
    } catch (err) {
      if (isAdsAccountNotConnected(err)) {
        onBlocked(campaign);
      } else {
        toast.push(
          err instanceof Error && err.message ? err.message : t('ads.toast.failed'),
          'danger',
        );
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <span className="oma-ads__row-actions">
      {adsActionsFor(campaign).map((item) => {
        const key = `${item.action}:${item.mode ?? ''}`;
        return (
          <button
            key={key}
            type="button"
            className="oma-ads__btn"
            data-primary={item.primary ? 'true' : 'false'}
            disabled={busy !== null}
            onClick={() => void run(item.action, item.mode)}
          >
            {t(item.labelKey)}
          </button>
        );
      })}
      {showDetailsLink ? (
        <Link className="oma-ads__btn" href={`/app/ads/${campaign.id}`}>
          {t('ads.action.viewDetails')}
        </Link>
      ) : null}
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
      toast.push(
        err instanceof Error && err.message ? err.message : t('ads.toast.failed'),
        'danger',
      );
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
        <Link className="oma-ads__btn" data-primary="true" href="/app/brands">
          {t('ads.action.connectAccount')}
        </Link>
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
