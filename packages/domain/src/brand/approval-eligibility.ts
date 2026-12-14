import type { ScanAttemptStatus } from './states';
import { isRequiredForApproval, REQUIRED_APPROVAL_FIELDS } from './discovery-tiers';

export type ApprovalEligibilityInput = {
  profileStatus: string;
  scanStatus: ScanAttemptStatus;
  requiredFieldsPresent: string[];
  requiredFieldsMissing: string[];
  claimsWithoutEvidence: string[];
  unresolvedAiInferred: string[];
  acknowledgeIncomplete: boolean;
  confirmSummary: boolean;
  isPartialScan: boolean;
};

export type ApprovalBlockingDetail = {
  code: string;
  /** Field keys responsible for this blocker (empty for state/ack blockers). */
  fieldKeys: string[];
};

export type ApprovalEligibilityResult = {
  approvable: boolean;
  blockingReasons: string[];
  blockingDetails: ApprovalBlockingDetail[];
};

/** Minimal insight row shape the eligibility builder aggregates over. */
export type ApprovalInsightRow = {
  fieldKey: string;
  reviewStatus: string;
  infoState: string;
  textValue: string | null;
  evidenceId: string | null;
};

const HUMAN_CONFIRMED_STATES = new Set(['USER_CONFIRMED', 'USER_CORRECTED']);

/**
 * Build eligibility input from insight rows, aggregated **per required field**
 * (OMA-003). Extraction writes one row per field per crawled page, so
 * duplicates — including empty or rejected ones — are the norm: a required
 * field is satisfied when *any* non-rejected row carries a value, and a
 * human-confirmed/corrected row substitutes for scan evidence. GET and POST
 * must both use this builder so they can never disagree.
 */
export function buildApprovalEligibilityInput(input: {
  profileStatus: string;
  scanStatus: ScanAttemptStatus;
  insights: ApprovalInsightRow[];
  acknowledgeIncomplete: boolean;
  confirmSummary: boolean;
}): ApprovalEligibilityInput {
  const requiredFieldsPresent: string[] = [];
  const requiredFieldsMissing: string[] = [];
  const claimsWithoutEvidence: string[] = [];

  for (const fieldKey of REQUIRED_APPROVAL_FIELDS) {
    const satisfying = input.insights.filter(
      (i) =>
        i.fieldKey === fieldKey && i.reviewStatus !== 'REJECTED' && Boolean(i.textValue?.trim()),
    );
    if (!satisfying.length) {
      requiredFieldsMissing.push(fieldKey);
      continue;
    }
    requiredFieldsPresent.push(fieldKey);
    const hasEvidence = satisfying.some((i) => Boolean(i.evidenceId));
    const humanConfirmed = satisfying.some((i) => HUMAN_CONFIRMED_STATES.has(i.infoState));
    if (!hasEvidence && !humanConfirmed) claimsWithoutEvidence.push(fieldKey);
  }

  const unresolvedAiInferred = [
    ...new Set(
      input.insights
        .filter((i) => i.infoState === 'AI_INFERRED' && i.reviewStatus === 'PENDING')
        .map((i) => i.fieldKey),
    ),
  ];

  return {
    profileStatus: input.profileStatus,
    scanStatus: input.scanStatus,
    requiredFieldsPresent,
    requiredFieldsMissing,
    claimsWithoutEvidence,
    unresolvedAiInferred,
    acknowledgeIncomplete: input.acknowledgeIncomplete,
    confirmSummary: input.confirmSummary,
    isPartialScan: input.scanStatus === 'PARTIAL',
  };
}

export function evaluateApprovalEligibility(
  input: ApprovalEligibilityInput,
): ApprovalEligibilityResult {
  const blockingDetails: ApprovalBlockingDetail[] = [];
  const block = (code: string, fieldKeys: string[] = []) =>
    blockingDetails.push({ code, fieldKeys: [...new Set(fieldKeys)] });

  if (input.profileStatus !== 'NEEDS_REVIEW') {
    block('PROFILE_NOT_NEEDS_REVIEW');
  }
  if (input.scanStatus === 'CANCELLED') {
    block('SCAN_CANCELLED');
  }
  if (input.scanStatus === 'FAILED' && input.requiredFieldsMissing.length > 0) {
    block('SCAN_FAILED_INSUFFICIENT', input.requiredFieldsMissing);
  }
  const missingRequired = input.requiredFieldsMissing.filter((f) => isRequiredForApproval(f));
  if (missingRequired.length > 0) {
    block('REQUIRED_FIELDS_MISSING', missingRequired);
  }
  if (input.claimsWithoutEvidence.length > 0) {
    block('CLAIMS_WITHOUT_EVIDENCE', input.claimsWithoutEvidence);
  }
  if (input.unresolvedAiInferred.length > 0) {
    block('UNRESOLVED_AI_INFERRED', input.unresolvedAiInferred);
  }
  if (input.isPartialScan && !input.acknowledgeIncomplete) {
    block('PARTIAL_ACK_REQUIRED');
  }
  if (!input.confirmSummary) {
    block('CONFIRM_SUMMARY_REQUIRED');
  }

  return {
    approvable: blockingDetails.length === 0,
    blockingReasons: blockingDetails.map((d) => d.code),
    blockingDetails,
  };
}
