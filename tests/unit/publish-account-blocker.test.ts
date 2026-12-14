import { describe, expect, it } from 'vitest';
import {
  approvalDisplay,
  publishAccountBlocker,
  publishBlockerMessageKey,
} from '../../apps/web/src/lib/content-workflow-ui';

/**
 * OMA-002 live follow-up: the calendar card menu enabled "publish now" for
 * an approved post with no connected account and only toasted the generic
 * schedule-blocked message, while the post panel gated it. Both entry
 * points now share publishAccountBlocker over schedule readiness.
 */
describe('publish account blocker (OMA-002)', () => {
  it('finds the no-connected-account blocker among other blockers', () => {
    const readiness = {
      blockers: [{ code: 'MEDIA_REQUIRED' }, { code: 'NO_CONNECTED_ACCOUNT' }],
    };
    expect(publishAccountBlocker(readiness)?.code).toBe('NO_CONNECTED_ACCOUNT');
    expect(publishBlockerMessageKey('NO_CONNECTED_ACCOUNT')).toBe('approvalFlow.check.no_account');
  });

  it('covers disconnected and channel-not-connected accounts', () => {
    expect(publishAccountBlocker({ blockers: [{ code: 'ACCOUNT_NOT_CONNECTED' }] })?.code).toBe(
      'ACCOUNT_NOT_CONNECTED',
    );
    expect(publishBlockerMessageKey('ACCOUNT_NOT_CONNECTED')).toBe(
      'approvalFlow.check.account_disconnected',
    );
    expect(publishAccountBlocker({ blockers: [{ code: 'CHANNEL_NOT_CONNECTED' }] })?.code).toBe(
      'CHANNEL_NOT_CONNECTED',
    );
    expect(publishBlockerMessageKey('CHANNEL_NOT_CONNECTED')).toBe(
      'approvalFlow.check.channel_not_connected',
    );
  });

  it('ready or missing readiness does not block publish', () => {
    expect(publishAccountBlocker({ blockers: [] })).toBeNull();
    expect(publishAccountBlocker({ blockers: [{ code: 'APPROVAL_REQUIRED' }] })).toBeNull();
    expect(publishAccountBlocker(null)).toBeNull();
    expect(publishAccountBlocker(undefined)).toBeNull();
    expect(publishAccountBlocker({})).toBeNull();
  });
});

describe('approval display (post panel contradiction)', () => {
  it('approved post with no loaded approver names reads approved, not not-approved', () => {
    expect(approvalDisplay({ approvalState: 'APPROVED' }, [])).toBe('approved');
  });
  it('approved post with names reads approved-by', () => {
    expect(approvalDisplay({ approvalState: 'APPROVED' }, ['Osama'])).toBe('approved-by');
  });
  it('unapproved post reads not-approved even if stale names exist', () => {
    expect(approvalDisplay({ approvalState: 'NOT_REQUESTED' }, ['Osama'])).toBe('not-approved');
    expect(approvalDisplay({ approvalState: 'PENDING' }, [])).toBe('not-approved');
  });
});
