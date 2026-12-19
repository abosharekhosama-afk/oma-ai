import type { ContentViewMode } from './stage3-content';

const CONTENT_VIEW_KEY = 'oma-demo-content-view';
const CAMPAIGN_LAYOUT_KEY = 'oma-demo-campaign-layout-v2';
const CAMPAIGN_LAYOUT_KEY_LEGACY = 'oma-demo-campaign-layout';

export const CONTENT_VIEW_MODES: ContentViewMode[] = ['calendar', 'feed', 'grid', 'list'];

export function isContentViewMode(value: string | null | undefined): value is ContentViewMode {
  return typeof value === 'string' && (CONTENT_VIEW_MODES as string[]).includes(value);
}

export function hasContentViewPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.sessionStorage.getItem(CONTENT_VIEW_KEY));
  } catch {
    return false;
  }
}

export function readContentViewPref(): ContentViewMode {
  if (typeof window === 'undefined') return 'calendar';
  try {
    const raw = window.sessionStorage.getItem(CONTENT_VIEW_KEY);
    if (raw && isContentViewMode(raw)) return raw;
  } catch {
    /* private mode */
  }
  return 'calendar';
}

export function writeContentViewPref(view: ContentViewMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(CONTENT_VIEW_KEY, view);
  } catch {
    /* private mode */
  }
}

export type CampaignLayout = 'list' | 'cards' | 'table';

export function readCampaignLayoutPref(): CampaignLayout {
  if (typeof window === 'undefined') return 'cards';
  try {
    const raw = window.sessionStorage.getItem(CAMPAIGN_LAYOUT_KEY);
    if (raw === 'list' || raw === 'cards' || raw === 'table') return raw;
    // Legacy values: 'portfolio' was the card grid and 'list' was the grouped
    // table, so map them onto the layout the user actually last saw.
    const legacy = window.sessionStorage.getItem(CAMPAIGN_LAYOUT_KEY_LEGACY);
    if (legacy === 'portfolio') return 'cards';
    if (legacy === 'list' || legacy === 'table') return 'table';
  } catch {
    /* private mode */
  }
  return 'cards';
}

export function writeCampaignLayoutPref(layout: CampaignLayout): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(CAMPAIGN_LAYOUT_KEY, layout);
  } catch {
    /* private mode */
  }
}
