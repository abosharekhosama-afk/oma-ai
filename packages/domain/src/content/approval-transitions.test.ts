import { describe, expect, it } from 'vitest';
import {
  applyContentApprovalTransition,
  parseChangesRequestedReason,
} from './approval-transitions';

describe('request-changes reason (OMA-009)', () => {
  it('requires a non-empty reason', () => {
    expect(() => parseChangesRequestedReason(undefined)).toThrow();
    expect(() => parseChangesRequestedReason('')).toThrow();
    expect(() => parseChangesRequestedReason('   ')).toThrow();
    expect(() => parseChangesRequestedReason({ en: '', ar: '  ' })).toThrow();
    expect(() => parseChangesRequestedReason('x'.repeat(1001))).toThrow();
  });

  it('accepts a plain string or either locale of a pair', () => {
    expect(parseChangesRequestedReason('  Fix the price ')).toBe('Fix the price');
    expect(parseChangesRequestedReason({ en: 'Fix the price', ar: 'صحح السعر' })).toBe(
      'Fix the price',
    );
    expect(parseChangesRequestedReason({ ar: 'صحح السعر' })).toBe('صحح السعر');
  });
});

describe('reject → edit → resubmit → approve cycle (OMA-009)', () => {
  it('returns to draft, resubmits, then approves in one round history', () => {
    const pending = applyContentApprovalTransition({
      command: 'request_approval',
      approvalState: 'NOT_REQUESTED',
      status: 'DRAFT',
      approverApproved: 0,
      approverRequired: 1,
    });
    expect(pending).toMatchObject({ approvalState: 'PENDING', status: 'IN_REVIEW' });

    const returned = applyContentApprovalTransition({
      command: 'request_changes',
      approvalState: pending.approvalState,
      status: pending.status,
      approverApproved: 0,
      approverRequired: 1,
    });
    expect(returned).toMatchObject({ approvalState: 'CHANGES_REQUESTED', status: 'DRAFT' });

    const resubmitted = applyContentApprovalTransition({
      command: 'request_approval',
      approvalState: returned.approvalState,
      status: returned.status,
      approverApproved: 0,
      approverRequired: 1,
    });
    expect(resubmitted).toMatchObject({ approvalState: 'PENDING', status: 'IN_REVIEW' });

    const approved = applyContentApprovalTransition({
      command: 'approve',
      approvalState: resubmitted.approvalState,
      status: resubmitted.status,
      approverApproved: 0,
      approverRequired: 1,
    });
    expect(approved).toMatchObject({ approvalState: 'APPROVED', status: 'APPROVED' });
  });

  it('cannot request changes before approval is requested', () => {
    expect(() =>
      applyContentApprovalTransition({
        command: 'request_changes',
        approvalState: 'NOT_REQUESTED',
        status: 'DRAFT',
        approverApproved: 0,
        approverRequired: 1,
      }),
    ).toThrow();
  });
});
