import { describe, expect, it, vi } from 'vitest';
import { DomainError, shouldGrandfatherTenant, NEW_TENANT_GRACE_MS } from '@oma/domain';
import { classifyDbFailure } from '../../apps/api/src/common/filters/prisma-errors';
import { DomainExceptionFilter } from '../../apps/api/src/common/filters/domain-exception.filter';

describe('classifyDbFailure', () => {
  it('flags a missing column or table (unapplied migration) as schema_out_of_date', () => {
    expect(classifyDbFailure({ code: 'P2022', message: 'x' })).toBe('schema_out_of_date');
    expect(classifyDbFailure({ code: 'P2021', message: 'x' })).toBe('schema_out_of_date');
    const col = new Error(
      'The column `ContentItem.brandProductId` does not exist in the current database.',
    );
    expect(classifyDbFailure(col)).toBe('schema_out_of_date');
    expect(classifyDbFailure(new Error('relation "BrandProduct" does not exist'))).toBe(
      'schema_out_of_date',
    );
    expect(classifyDbFailure(new Error('column "planSlotKey" does not exist'))).toBe(
      'schema_out_of_date',
    );
  });

  it('flags an unreachable database', () => {
    expect(classifyDbFailure({ code: 'P1001', message: 'x' })).toBe('database_unreachable');
    expect(classifyDbFailure({ code: 'P2024', message: 'x' })).toBe('database_unreachable');
    const init = new Error("Can't reach database server at db:5432");
    init.name = 'PrismaClientInitializationError';
    expect(classifyDbFailure(init)).toBe('database_unreachable');
  });

  it('ignores ordinary errors', () => {
    expect(classifyDbFailure(new Error('boom'))).toBeNull();
    expect(classifyDbFailure({ code: 'P2002', message: 'Unique constraint failed' })).toBeNull();
    expect(classifyDbFailure(null)).toBeNull();
    expect(classifyDbFailure('str')).toBeNull();
  });
});

describe('shouldGrandfatherTenant', () => {
  const now = new Date('2026-12-13T12:00:00Z');
  it('never grandfathers a brand-new workspace', () => {
    expect(shouldGrandfatherTenant(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(shouldGrandfatherTenant(new Date(now.getTime() - NEW_TENANT_GRACE_MS + 1000), now)).toBe(
      false,
    );
  });
  it('grandfathers old workspaces that predate billing rows', () => {
    expect(shouldGrandfatherTenant(new Date(now.getTime() - NEW_TENANT_GRACE_MS - 1000), now)).toBe(
      true,
    );
  });
  it('keeps the old behaviour when the date is unknown', () => {
    expect(shouldGrandfatherTenant(null, now)).toBe(true);
  });
});

describe('DomainExceptionFilter', () => {
  type Body = { error: { code: string; message_key: string } };
  function run(exception: unknown) {
    const out: { status?: number; body?: Body } = {};
    const res = {
      status(n: number) {
        out.status = n;
        return this;
      },
      json(b: Body) {
        out.body = b;
      },
    };
    const req = { header: () => undefined, originalUrl: '/api/v1/billing/subscription?x=1' };
    const host = {
      switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
    } as never;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    new DomainExceptionFilter().catch(exception, host);
    spy.mockRestore();
    return out;
  }

  it('answers 503 (not 500) when a column from an unapplied migration is missing', () => {
    const out = run({ code: 'P2022', message: 'The column x does not exist' });
    expect(out.status).toBe(503);
    expect(out.body?.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(out.body?.error.message_key).toBe('errors.schema_out_of_date');
  });

  it('answers 503 when the database is unreachable', () => {
    const out = run({ code: 'P1001', message: 'unreachable' });
    expect(out.status).toBe(503);
    expect(out.body?.error.message_key).toBe('errors.service_unavailable');
  });

  it('keeps 500 for unknown errors and passes DomainError through', () => {
    expect(run(new Error('boom')).status).toBe(500);
    const out = run(new DomainError('TENANT_REQUIRED', 'x', 409, 'errors.tenant_required'));
    expect(out.status).toBe(409);
  });
});
