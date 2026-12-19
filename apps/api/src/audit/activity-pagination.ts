/**
 * Keyset pagination + server-side category filtering for the activity feed.
 *
 * The feed is ordered by (occurredAt DESC, id DESC). The cursor is an opaque token carrying both
 * values, so pages never skip or repeat rows (the previous `id < cursor` comparison did not match
 * the `occurredAt` ordering). Legacy cursors (a bare event id) are still accepted.
 */

export const ACTIVITY_DEFAULT_LIMIT = 30;
export const ACTIVITY_MAX_LIMIT = 50;

export type ActivityCategory = 'members' | 'approvals' | 'content' | 'settings' | 'other';

export const ACTIVITY_CATEGORIES: ReadonlySet<string> = new Set<ActivityCategory>([
  'members',
  'approvals',
  'content',
  'settings',
  'other',
]);

/** Substring rules, in priority order. Keep in sync with {@link categoryForAction}. */
const CATEGORY_TERMS: ReadonlyArray<readonly [Exclude<ActivityCategory, 'other'>, string[]]> = [
  ['members', ['membership', 'invite', 'capability']],
  ['approvals', ['approv', 'review']],
  ['content', ['content', 'post', 'campaign', 'publish']],
  ['settings', ['setting', 'preference', 'tenant']],
];

export function categoryForAction(action: string | null | undefined): ActivityCategory {
  // Legacy audit rows can carry a null/empty action; never let one row 500 the feed.
  const a = (action ?? '').toLowerCase();
  for (const [category, terms] of CATEGORY_TERMS) {
    if (terms.some((term) => a.includes(term))) return category;
  }
  return 'other';
}

export function clampActivityLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return ACTIVITY_DEFAULT_LIMIT;
  return Math.min(n, ACTIVITY_MAX_LIMIT);
}

const matchesAny = (terms: string[]) => ({
  OR: terms.map((term) => ({ action: { contains: term, mode: 'insensitive' as const } })),
});

/** Prisma `where` fragment selecting exactly the rows whose {@link categoryForAction} matches. */
export function categoryWhere(category: string | undefined | null): Record<string, unknown> | null {
  if (!category || !ACTIVITY_CATEGORIES.has(category)) return null;
  const order = CATEGORY_TERMS.map(([name]) => name as string);
  const termsOf = (name: string) => CATEGORY_TERMS.find(([n]) => n === name)![1];
  if (category === 'other') {
    return { NOT: CATEGORY_TERMS.map(([, terms]) => matchesAny(terms)) };
  }
  const idx = order.indexOf(category);
  const earlier = order.slice(0, idx).map((name) => matchesAny(termsOf(name)));
  return {
    AND: [matchesAny(termsOf(category)), ...(earlier.length ? [{ NOT: earlier }] : [])],
  };
}

export type ActivityCursor = { at: Date; id: string };

export function encodeActivityCursor(row: { occurredAt: Date; id: string }): string {
  const ms = row.occurredAt instanceof Date ? row.occurredAt.getTime() : Number.NaN;
  // An invalid/missing timestamp must not throw (or mint an undecodable cursor):
  // fall back to the legacy bare-id cursor, which `page()` resolves by lookup.
  if (!Number.isFinite(ms)) return row.id;
  return Buffer.from(`${ms}.${row.id}`, 'utf8').toString('base64url');
}

/** Returns null for a missing cursor, `{ legacyId }` for a bare id, or the decoded keyset. */
export function decodeActivityCursor(
  cursor: string | null | undefined,
): ActivityCursor | { legacyId: string } | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const dot = raw.indexOf('.');
    if (dot > 0) {
      const ms = Number(raw.slice(0, dot));
      const id = raw.slice(dot + 1);
      if (Number.isFinite(ms) && id && /^\d+$/.test(raw.slice(0, dot))) {
        return { at: new Date(ms), id };
      }
    }
  } catch {
    /* fall through to legacy */
  }
  return { legacyId: cursor };
}

export function keysetWhere(cursor: ActivityCursor): Record<string, unknown> {
  return {
    OR: [{ occurredAt: { lt: cursor.at } }, { occurredAt: cursor.at, id: { lt: cursor.id } }],
  };
}
