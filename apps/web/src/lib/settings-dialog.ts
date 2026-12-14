/** Open the Settings card from anywhere (the shell listens for this event). */
export const OPEN_SETTINGS_EVENT = 'oma:open-settings';

export function openSettings(section?: string) {
  if (typeof window === 'undefined') return;
  // Removed tabs (owner order, 2026-12-14): AI usage and Integrations no
  // longer exist in workspace settings. Social account connection lives in
  // brand settings, so old "connect account" entries land on Brands; AI
  // usage deep links land on the Workspace section instead of a dead tab.
  if (section === 'integrations') {
    window.location.assign('/app/brands');
    return;
  }
  const mapped = section === 'ai' ? 'workspace' : section;
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section: mapped } }));
}
