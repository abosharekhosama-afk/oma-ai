/**
 * Human-readable evidence labels for adaptive/timing surfaces.
 * Raw snake_case/camelCase server keys must never reach the UI
 * (live defect 2026-12-22). Mirrors @oma/domain evidenceLabel; kept in
 * the web bundle so client components do not import the server domain.
 */
const LABELS: Record<string, { en: string; ar: string }> = {
  mean_reward: { en: 'Mean reward', ar: 'المكافأة المتوسطة' },
  real_samples: { en: 'Real posts', ar: 'منشورات حقيقية' },
  confidence: { en: 'Confidence', ar: 'الثقة' },
  current_format_share: { en: 'Current format share', ar: 'حصة الصيغة الحالية' },
  total_reach: { en: 'Total reach', ar: 'إجمالي الوصول' },
  planned_posts: { en: 'Planned posts', ar: 'منشورات مخططة' },
  published_posts: { en: 'Published posts', ar: 'منشورات منشورة' },
  planned_reach: { en: 'Planned reach', ar: 'الوصول المخطط' },
  actual_reach: { en: 'Actual reach', ar: 'الوصول الفعلي' },
  ad_spend: { en: 'Ad spend', ar: 'الصرف الإعلاني' },
  ad_conversions: { en: 'Ad conversions', ar: 'التحويلات الإعلانية' },
  simulated: { en: 'Simulated data', ar: 'بيانات محاكاة' },
  demo: { en: 'Simulated data', ar: 'بيانات محاكاة' },
  platform: { en: 'Platform data', ar: 'بيانات المنصة' },
  organic: { en: 'Organic performance', ar: 'الأداء العضوي' },
  listening: { en: 'Social listening', ar: 'الاستماع الاجتماعي' },
};

export function evidenceLabel(key: string, locale: 'ar' | 'en'): string {
  const known = LABELS[key];
  if (known) return known[locale];
  const words = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return key;
  return locale === 'ar' ? words : words[0]!.toUpperCase() + words.slice(1);
}

/** Localise a server source label that may be a raw code. */
export function sourceLabel(raw: string | null, locale: 'ar' | 'en'): string | null {
  if (!raw) return null;
  if (/^[a-z0-9]+([_-][a-z0-9]+)*$/i.test(raw.trim())) {
    return evidenceLabel(raw.trim(), locale);
  }
  return raw;
}
