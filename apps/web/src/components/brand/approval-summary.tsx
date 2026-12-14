'use client';
import { Button, CheckboxField, TextArea } from '@oma/ui/controls';

import { useId, useState } from 'react';
import type { ProfileDetail } from '../../lib/brand-types';
import { useT } from '../../lib/use-locale';
import { fieldLabel } from './profile-sections';

type ApprovalSummaryProps = {
  profile: ProfileDetail;
  scanStatus?: string | null;
  disabled?: boolean;
  onApprove: (payload: {
    acknowledge_incomplete: boolean;
    confirm_summary: boolean;
    reason?: string;
  }) => Promise<void>;
  onReject: (reason?: string) => Promise<void>;
};

export function ApprovalSummary({
  profile,
  scanStatus,
  disabled,
  onApprove,
  onReject,
}: ApprovalSummaryProps) {
  const t = useT();
  const confirmId = useId();
  const ackId = useId();
  const [confirmSummary, setConfirmSummary] = useState(false);
  const [ackIncomplete, setAckIncomplete] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const isPartial = scanStatus === 'PARTIAL';
  const coverage = profile.coverage_snapshot ?? {};
  const serverBlocking = profile.eligibility.blocking_reasons.filter(
    (reason) => reason !== 'PARTIAL_ACK_REQUIRED' && reason !== 'CONFIRM_SUMMARY_REQUIRED',
  );
  const approveBlocked =
    serverBlocking.length > 0 || !confirmSummary || (isPartial && !ackIncomplete);

  async function handleApprove() {
    setBusy(true);
    try {
      await onApprove({
        acknowledge_incomplete: ackIncomplete,
        confirm_summary: confirmSummary,
        reason: reason || undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    setBusy(true);
    try {
      await onReject(reason || undefined);
    } finally {
      setBusy(false);
    }
  }

  if (profile.status !== 'NEEDS_REVIEW') return null;

  return (
    <section className="oma-panel oma-approval-summary" aria-labelledby="approval-summary-title">
      <h2 id="approval-summary-title">{t('brand.approval.title')}</h2>

      {isPartial ? (
        <div className="oma-banner oma-banner-warning" role="alert">
          <strong>{t('brand.approval.partialTitle')}</strong>
          <p>{t('brand.approval.partialBody')}</p>
          <ul>
            {(coverage.failed_pages as { url: string; reason: string }[] | undefined)?.map((p) => (
              <li key={p.url}>
                {p.url} — {p.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {serverBlocking.length > 0 ? (
        <div role="alert">
          <p>{t('brand.approval.blocking')}</p>
          <ul>
            {serverBlocking.map((r) => {
              const fields =
                profile.eligibility.blocking_details?.find((d) => d.code === r)?.field_keys ?? [];
              return (
                <li key={r}>
                  {t(`brand.blocking.${r}`)}
                  {fields.length ? (
                    <>
                      {' — '}
                      {fields.map((f) => fieldLabel(t, f)).join('، ')}
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <label htmlFor={confirmId}>
        <CheckboxField
          id={confirmId}
          checked={confirmSummary}
          onChange={(e) => setConfirmSummary(e.target.checked)}
        />{' '}
        {t('brand.approval.confirmSummary')}
      </label>

      {isPartial ? (
        <label htmlFor={ackId}>
          <CheckboxField
            id={ackId}
            checked={ackIncomplete}
            onChange={(e) => setAckIncomplete(e.target.checked)}
          />{' '}
          {t('brand.approval.ackIncomplete')}
        </label>
      ) : null}

      <label>
        {t('brand.approval.reason')}
        <TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>

      <div className="oma-approval-actions">
        <Button
          type="primary"
          disabled={disabled || busy || approveBlocked}
          onClick={() => void handleApprove()}
        >
          {t('brand.approval.approve')}
        </Button>
        <Button type="default" disabled={disabled || busy} onClick={() => void handleReject()}>
          {t('brand.approval.rejectVersion')}
        </Button>
      </div>
    </section>
  );
}
