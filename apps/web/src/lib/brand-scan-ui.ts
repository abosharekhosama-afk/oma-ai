import type { DiscoveredPage, InsightItem, ScanDetail } from './brand-types';

export type GroupedInsight = {
  primary: InsightItem;
  duplicates: InsightItem[];
};

export function groupInsightsByFieldAndValue(insights: InsightItem[]): GroupedInsight[] {
  const order: string[] = [];
  const groups = new Map<string, InsightItem[]>();
  for (const insight of insights) {
    const text = (insight.text_value ?? '').trim();
    const key = `${insight.field_key}\0${text}`;
    if (!groups.has(key)) {
      order.push(key);
      groups.set(key, []);
    }
    groups.get(key)!.push(insight);
  }
  return order.map((key) => {
    const list = groups.get(key)!;
    return { primary: list[0]!, duplicates: list.slice(1) };
  });
}

/** Many routes return the same shell title — typical JavaScript SPA. */
export function likelySpaShell(pages: Pick<DiscoveredPage, 'title'>[]): boolean {
  if (pages.length < 4) return false;
  const titles = pages.map((p) => (p.title ?? '').trim()).filter(Boolean);
  if (titles.length < 4) return false;
  return new Set(titles).size <= 2;
}

export function scanTerminal(scan: Pick<ScanDetail, 'status'>): boolean {
  return ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(scan.status);
}

export function crawlPhaseComplete(scan: Pick<ScanDetail, 'status' | 'progress_percent'>): boolean {
  return scanTerminal(scan) || scan.progress_percent >= 100;
}

/** Normalize a website typed at brand creation; null when blank/not a plausible host. */
export function normalizeWebsiteInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname.includes('.')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Where brand creation lands when a website was typed: the connect step with the URL
 * prefilled, so the user reviews it and gives the authorization attestation there.
 * (Posting it straight from creation always failed: no attestation/version, and the
 * error was swallowed, so the URL silently vanished.)
 */
export function brandConnectPrefillPath(brandId: string, website: string): string {
  const url = normalizeWebsiteInput(website);
  return url
    ? `/app/brands/${brandId}/connect?url=${encodeURIComponent(url)}`
    : `/app/brands/${brandId}`;
}
