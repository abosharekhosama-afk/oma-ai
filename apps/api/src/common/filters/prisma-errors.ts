/**
 * Classifies database failures that are an operational problem (schema not migrated, database
 * unreachable) rather than a bug in the request, so the API answers 503 with a clear code and a
 * log line that names the cause instead of a bare "Internal server error".
 * Duck-typed on purpose: no Prisma import, so it is trivially unit-testable.
 */
export type DbFailureKind = 'schema_out_of_date' | 'database_unreachable';

const SCHEMA_CODES = new Set(['P2021', 'P2022']); // table / column does not exist
const UNREACHABLE_CODES = new Set(['P1000', 'P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

export function classifyDbFailure(err: unknown): DbFailureKind | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (SCHEMA_CODES.has(code)) return 'schema_out_of_date';
  if (
    /The (table|column) `[^`]*` does not exist in the current database/i.test(message) ||
    /relation "[^"]+" does not exist/i.test(message) ||
    /column "?[\w.]+"? does not exist/i.test(message)
  ) {
    return 'schema_out_of_date';
  }
  if (UNREACHABLE_CODES.has(code)) return 'database_unreachable';
  if (
    name === 'PrismaClientInitializationError' ||
    /Can't reach database server|Timed out fetching a new connection|Server has closed the connection/i.test(
      message,
    )
  ) {
    return 'database_unreachable';
  }
  return null;
}
