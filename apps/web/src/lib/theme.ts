/**
 * Theme preference (OMA-026): light / dark / system.
 *
 * Persisted in localStorage AND the `oma_theme` cookie (same pattern as
 * `oma_locale`) so the server can render `data-theme` on <html> without a
 * flash; a beforeInteractive script resolves `system` via matchMedia.
 * The resolved theme lives in `data-theme="light|dark"`; the preference in
 * `data-theme-preference="light|dark|system"`.
 */
export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'oma.theme';
export const THEME_COOKIE = 'oma_theme';

export function parseThemePreference(v: unknown): ThemePreference {
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
}

export function resolveTheme(pref: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemDark ? 'dark' : 'light';
  return pref;
}

function readCookieTheme(): ThemePreference | null {
  try {
    const raw = document.cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${THEME_COOKIE}=`));
    if (!raw) return null;
    return parseThemePreference(decodeURIComponent(raw.slice(THEME_COOKIE.length + 1)));
  } catch {
    return null;
  }
}

export function getThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored) return parseThemePreference(stored);
  } catch {
    /* storage unavailable */
  }
  return readCookieTheme() ?? 'system';
}

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const systemDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = resolveTheme(pref, systemDark);
  const root = document.documentElement;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-preference', pref);
  root.style.colorScheme = resolved;
  return resolved;
}

export function setThemePreference(pref: ThemePreference): ResolvedTheme {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    /* storage unavailable */
  }
  try {
    document.cookie = `${THEME_COOKIE}=${pref}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    /* cookies unavailable */
  }
  return applyTheme(pref);
}

/** Keep `system` in sync with OS changes; returns an unsubscribe function. */
export function watchSystemTheme(getPref: () => ThemePreference): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (getPref() === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
