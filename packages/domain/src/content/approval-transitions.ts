import { DomainError } from '../errors';
import type { ApprovalState, ContentStatus } from './states';

export type ContentApprovalCommand =
  'request_approval' | 'approve' | 'request_changes' | 'reject' | 'reset' | 'reopen';

type Next = { approvalState: ApprovalState; status: ContentStatus; deltaApproved?: number };

/**
 * Pure transition for content approval.
 * `approverRequired` / `approverApproved` are used for multi-approver flows.
 */
export function applyContentApprovalTransition(input: {
  command: ContentApprovalCommand;
  approvalState: ApprovalState;
  status: ContentStatus;
  approverApproved: number;
  approverRequired: number;
}): Next {
  const { command, approvalState, approverApproved, approverRequired } = input;

  switch (command) {
    case 'request_approval': {
      if (
        approvalState !== 'NOT_REQUESTED' &&
        approvalState !== 'CHANGES_REQUESTED' &&
        approvalState !== 'REJECTED'
      ) {
        throw new Error(`Cannot request approval from ${approvalState}`);
      }
      return {
        approvalState: 'PENDING',
        status: 'IN_REVIEW',
        deltaApproved: -approverApproved, // reset counter via absolute set in service
      };
    }
    case 'approve': {
      if (approvalState !== 'PENDING' && approvalState !== 'PARTIALLY_APPROVED') {
        throw new Error(`Cannot approve from ${approvalState}`);
      }
      const nextCount = approverApproved + 1;
      if (nextCount < approverRequired) {
        return {
          approvalState: 'PARTIALLY_APPROVED',
          status: 'IN_REVIEW',
          deltaApproved: 1,
        };
      }
      return {
        approvalState: 'APPROVED',
        status: 'APPROVED',
        deltaApproved: 1,
      };
    }
    case 'request_changes': {
      // Allowed after APPROVED too: it is one of the two explicit unlock paths (DEC-025).
      if (
        approvalState !== 'PENDING' &&
        approvalState !== 'PARTIALLY_APPROVED' &&
        approvalState !== 'APPROVED'
      ) {
        throw new Error(`Cannot request changes from ${approvalState}`);
      }
      return {
        approvalState: 'CHANGES_REQUESTED',
        status: 'DRAFT',
        deltaApproved: -approverApproved,
      };
    }
    case 'reject': {
      if (approvalState !== 'PENDING' && approvalState !== 'PARTIALLY_APPROVED') {
        throw new Error(`Cannot reject from ${approvalState}`);
      }
      return { approvalState: 'REJECTED', status: 'DRAFT', deltaApproved: -approverApproved };
    }
    case 'reopen': {
      if (approvalState !== 'APPROVED') {
        throw new Error(`Cannot reopen from ${approvalState}`);
      }
      return { approvalState: 'NOT_REQUESTED', status: 'DRAFT', deltaApproved: -approverApproved };
    }
    case 'reset': {
      return { approvalState: 'NOT_REQUESTED', status: 'DRAFT', deltaApproved: -approverApproved };
    }
    default:
      throw new Error(`Unknown command: ${command as string}`);
  }
}

export const CHANGES_REASON_MAX = 1000;

/**
 * Validate the mandatory reason for request-changes (OMA-009). Accepts a plain
 * string or a locale pair; either locale alone is enough. Returns the trimmed
 * reason text (en preferred) for the decision/event history record.
 */
export function parseChangesRequestedReason(raw: unknown): string {
  const text =
    typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object'
        ? typeof (raw as { en?: unknown }).en === 'string' && (raw as { en: string }).en.trim()
          ? (raw as { en: string }).en
          : typeof (raw as { ar?: unknown }).ar === 'string'
            ? (raw as { ar: string }).ar
            : ''
        : '';
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > CHANGES_REASON_MAX) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'A reason (1-1000 characters) is required to request changes',
      400,
      'error.changes_reason_required',
    );
  }
  return trimmed;
}

export function nextApproverCount(
  current: number,
  delta: number | undefined,
  required: number,
): number {
  if (delta == null) return current;
  if (delta < 0) return 0; // reset
  return Math.min(required, current + delta);
}
