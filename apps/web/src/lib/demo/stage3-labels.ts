/**
 * Label helpers with no `@oma/demo` import. Importing them from `./stage3-content` pulled the
 * whole demo package (~220 KB raw / ~30 KB gzip) into campaigns and every content screen.
 */
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

export function statusLabel(status: string, locale: string): string {
  const ar = locale.toLowerCase().startsWith('ar');
  const map: Record<string, { en: string; ar: string }> = {
    DRAFT: { en: 'Draft', ar: 'مسودة' },
    IN_REVIEW: { en: 'Needs review', ar: 'يحتاج مراجعة' },
    APPROVED: { en: 'Approved', ar: 'معتمد' },
    SCHEDULED: { en: 'Scheduled', ar: 'مجدول' },
    PUBLISHED_DEMO: { en: 'Published (demo)', ar: 'منشور (تجريبي)' },
    CLEAR: { en: 'Clear', ar: 'واضح' },
    NEEDS_ATTENTION: { en: 'Needs attention', ar: 'يحتاج انتباهًا' },
    ACTIVE: { en: 'Active', ar: 'نشط' },
    UPCOMING: { en: 'Upcoming', ar: 'قادم' },
    COMPLETED: { en: 'Completed', ar: 'مكتمل' },
    ARCHIVED: { en: 'Archived', ar: 'مؤرشف' },
    IN_REVIEW_CAMPAIGN: { en: 'In review', ar: 'قيد المراجعة' },
  };
  const row = map[status];
  if (!row) return status;
  return ar ? row.ar : row.en;
}

export function isRawId(value: string | null | undefined): boolean {
  if (!value) return false;
  return ULID_RE.test(value.trim()) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value.trim());
}
