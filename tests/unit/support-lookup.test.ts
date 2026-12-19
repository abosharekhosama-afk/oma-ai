import { describe, expect, it } from 'vitest';
import { SupportService } from '../../apps/api/src/platform/support.service';

describe('SupportService.lookup validation', () => {
  const svc = new SupportService(
    { write: async () => ({}) } as never,
    { createSessionForUser: async () => ({}) } as never,
  );

  it('rejects overly short queries', async () => {
    await expect(svc.lookup({ q: 'a' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('SupportService.lookup tenant-scoped members', () => {
  it('allows empty query when listing a tenant members (validation passes to DB layer)', async () => {
    const svc = new SupportService(
      { write: async () => ({}) } as never,
      { createSessionForUser: async () => ({}) } as never,
    );
    // No DB in unit env: must fail past validation, not with VALIDATION_FAILED.
    await expect(svc.lookup({ q: '', type: 'user', tenant_id: 't1' })).rejects.not.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
