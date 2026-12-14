import { describe, expect, it } from 'vitest';
import {
  buildApprovalEligibilityInput,
  evaluateApprovalEligibility,
  type ApprovalInsightRow,
} from './approval-eligibility';

describe('approval-eligibility', () => {
  const base = {
    profileStatus: 'NEEDS_REVIEW',
    scanStatus: 'PARTIAL' as const,
    requiredFieldsPresent: ['brand.name', 'brand.source_url'],
    requiredFieldsMissing: [],
    claimsWithoutEvidence: [],
    unresolvedAiInferred: [],
    acknowledgeIncomplete: true,
    confirmSummary: true,
    isPartialScan: true,
  };

  it('approves when eligible', () => {
    const r = evaluateApprovalEligibility(base);
    expect(r.approvable).toBe(true);
  });

  it('blocks partial without ack', () => {
    const r = evaluateApprovalEligibility({ ...base, acknowledgeIncomplete: false });
    expect(r.approvable).toBe(false);
    expect(r.blockingReasons).toContain('PARTIAL_ACK_REQUIRED');
  });

  it('blocks cancelled scan', () => {
    const r = evaluateApprovalEligibility({ ...base, scanStatus: 'CANCELLED' });
    expect(r.blockingReasons).toContain('SCAN_CANCELLED');
  });

  it('reports which fields block approval', () => {
    const r = evaluateApprovalEligibility({
      ...base,
      requiredFieldsMissing: ['brand.name'],
      unresolvedAiInferred: ['brand.tone', 'brand.tone'],
    });
    expect(r.blockingDetails).toContainEqual({
      code: 'REQUIRED_FIELDS_MISSING',
      fieldKeys: ['brand.name'],
    });
    expect(r.blockingDetails).toContainEqual({
      code: 'UNRESOLVED_AI_INFERRED',
      fieldKeys: ['brand.tone'],
    });
  });
});

describe('buildApprovalEligibilityInput (OMA-003)', () => {
  const row = (patch: Partial<ApprovalInsightRow>): ApprovalInsightRow => ({
    fieldKey: 'brand.name',
    reviewStatus: 'PENDING',
    infoState: 'OBSERVED',
    textValue: 'Darna Coffee',
    evidenceId: 'ev-1',
    ...patch,
  });
  const evaluate = (insights: ApprovalInsightRow[]) =>
    evaluateApprovalEligibility(
      buildApprovalEligibilityInput({
        profileStatus: 'NEEDS_REVIEW',
        scanStatus: 'PARTIAL',
        insights,
        acknowledgeIncomplete: true,
        confirmSummary: true,
      }),
    );
  const sourceUrl = row({ fieldKey: 'brand.source_url', textValue: 'https://example.com' });

  it('an empty duplicate row does not poison a filled required field', () => {
    const r = evaluate([row({}), row({ textValue: null, evidenceId: null }), sourceUrl]);
    expect(r.approvable).toBe(true);
  });

  it('a rejected duplicate does not poison an accepted required field', () => {
    const r = evaluate([
      row({ reviewStatus: 'ACCEPTED' }),
      row({ reviewStatus: 'REJECTED' }),
      sourceUrl,
    ]);
    expect(r.approvable).toBe(true);
  });

  it('a required field with no satisfying row is missing, by name', () => {
    const r = evaluate([row({ textValue: '  ' }), sourceUrl]);
    expect(r.approvable).toBe(false);
    expect(r.blockingDetails).toContainEqual({
      code: 'REQUIRED_FIELDS_MISSING',
      fieldKeys: ['brand.name'],
    });
  });

  it('a required field absent entirely is missing (not silently approvable)', () => {
    const r = evaluate([sourceUrl]);
    expect(r.blockingReasons).toContain('REQUIRED_FIELDS_MISSING');
  });

  it('human confirmation substitutes for scan evidence on a required field', () => {
    const r = evaluate([
      row({ infoState: 'USER_CONFIRMED', reviewStatus: 'ACCEPTED', evidenceId: null }),
      sourceUrl,
    ]);
    expect(r.approvable).toBe(true);
  });

  it('an unconfirmed required claim without evidence still blocks, by name', () => {
    const r = evaluate([row({ evidenceId: null }), sourceUrl]);
    expect(r.blockingDetails).toContainEqual({
      code: 'CLAIMS_WITHOUT_EVIDENCE',
      fieldKeys: ['brand.name'],
    });
  });

  it('pending AI-inferred rows block until decided, deduped by field', () => {
    const ai = row({
      fieldKey: 'brand.tone',
      infoState: 'AI_INFERRED',
      textValue: 'warm',
      evidenceId: null,
    });
    const r = evaluate([row({}), sourceUrl, ai, { ...ai }]);
    expect(r.blockingDetails).toContainEqual({
      code: 'UNRESOLVED_AI_INFERRED',
      fieldKeys: ['brand.tone'],
    });
  });
});
