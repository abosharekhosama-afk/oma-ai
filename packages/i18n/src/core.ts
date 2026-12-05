export type Locale = 'en' | 'ar';

export type Catalog = Record<string, string>;

export function resolveLocale(input?: string | null): Locale {
  if (!input) return 'en';
  return input.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export function resolveDir(locale: Locale): 'ltr' | 'rtl' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}
