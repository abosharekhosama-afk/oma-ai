import { FALLBACK_SCHEDULE_TZ, isValidIanaTimezone } from '@oma/domain/browser';

export type BrandTimezoneRow = { id: string; timezone?: string | null };

/**
 * Timezone for scheduling surfaces, in precedence order:
 * 1. the selected brand's timezone (ContentPreferences.defaultTimezone),
 * 2. an existing post's own timezone, when the caller passes one,
 * 3. the user/workspace setting timezone(s) in `fallbackTimezone`,
 * 4. FALLBACK_SCHEDULE_TZ.
 *
 * With no brand selected and several brands, an arbitrary first brand must
 * not lend its timezone to the page; only a single-brand workspace implies
 * that brand. A selected brand missing from the list (or without a valid
 * timezone) likewise falls through to the user/workspace setting.
 */
export function brandScheduleTimezone(
  brandId: string | null | undefined,
  brands: BrandTimezoneRow[],
  contentTimezone?: string | null,
  fallbackTimezone?: string | readonly (string | null | undefined)[] | null,
): string {
  if (brandId) {
    const hit = brands.find((b) => b.id === brandId);
    if (isValidIanaTimezone(hit?.timezone)) return hit!.timezone!.trim();
  } else if (brands.length === 1 && isValidIanaTimezone(brands[0]?.timezone)) {
    return brands[0]!.timezone!.trim();
  }
  if (isValidIanaTimezone(contentTimezone)) return contentTimezone.trim();
  const fallbacks = Array.isArray(fallbackTimezone) ? fallbackTimezone : [fallbackTimezone];
  for (const fallback of fallbacks) {
    if (isValidIanaTimezone(fallback)) return fallback.trim();
  }
  return FALLBACK_SCHEDULE_TZ;
}
