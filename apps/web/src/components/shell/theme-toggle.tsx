'use client';

import { useEffect, useState } from 'react';
import { useT } from '../../lib/use-locale';
import {
  getThemePreference,
  setThemePreference,
  watchSystemTheme,
  type ThemePreference,
} from '../../lib/theme';

const OPTIONS: Array<{ id: ThemePreference; labelKey: string; fallback: string }> = [
  { id: 'light', labelKey: 'theme.light', fallback: 'Light' },
  { id: 'dark', labelKey: 'theme.dark', fallback: 'Dark' },
  { id: 'system', labelKey: 'theme.system', fallback: 'System' },
];

/** Light / dark / system selector for the account menu (OMA-026). RTL-safe:
 *  logical layout only, no directional positioning. */
export function ThemeToggle() {
  const t = useT();
  const [pref, setPref] = useState<ThemePreference>('system');

  useEffect(() => {
    setPref(getThemePreference());
  }, []);

  useEffect(() => watchSystemTheme(() => pref), [pref]);

  function choose(next: ThemePreference) {
    setPref(next);
    setThemePreference(next);
  }

  return (
    <div className="oma-theme-toggle" data-testid="theme-toggle">
      <span className="oma-theme-toggle__label" id="theme-toggle-label">
        {t('theme.label') || 'Appearance'}
      </span>
      <div
        className="oma-theme-toggle__group"
        role="radiogroup"
        aria-labelledby="theme-toggle-label"
      >
        {OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={pref === opt.id}
            data-active={pref === opt.id ? 'true' : 'false'}
            data-testid={`theme-option-${opt.id}`}
            className="oma-theme-toggle__option"
            onClick={() => choose(opt.id)}
          >
            {t(opt.labelKey) || opt.fallback}
          </button>
        ))}
      </div>
    </div>
  );
}
