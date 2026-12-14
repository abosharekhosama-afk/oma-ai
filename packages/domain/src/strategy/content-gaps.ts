import { isRisingCluster, textStems, type ClusterLike } from '../listening/topics';
import { isRisingTrend, type TrendLike } from '../listening/trends';

/**
 * Phase 4: content gaps = topics with real audience demand (weekly listening clusters, audience
 * questions, rising Google Trends terms) that the brand's own recent + planned content barely
 * covers. Coverage is a stem match (Arabic-normalized) against post titles, captions and the
 * target keyword; it is a heuristic, shown with its numbers, never a guess presented as fact.
 */

export const CONTENT_GAP_LIMITS = {
  /** Clusters need this many mentions to count as demand. */
  minMentions: 3,
  /** Covered = this many matching posts (published in the window or planned ahead). */
  coveredPosts: 2,
  maxItems: 20,
  /** Look-back for published posts and look-ahead for planned ones, days. */
  windowDays: 60,
  aheadDays: 30,
} as const;

export type ContentGapKind = 'question' | 'topic' | 'trend';
export type ContentGapStatus = 'gap' | 'thin' | 'covered';

export type ContentGapDoc = {
  id: string;
  text: string;
  /** published = live in the window; planned = drafted/scheduled ahead. */
  state: 'published' | 'planned';
};

export type ContentGapItem = {
  /** Stable key (cluster key or trend term) used by "make content for this". */
  key: string;
  kind: ContentGapKind;
  topic: string;
  /** Example audience wording (questions) or rising related queries (trends). */
  examples: string[];
  mentions: number | null;
  trend: 'new' | 'up' | 'down' | 'flat' | null;
  change_pct: number | null;
  rising: boolean;
  demand_score: number;
  published_posts: number;
  planned_posts: number;
  status: ContentGapStatus;
  /** Ids of up to 3 matching posts (for "see what we already have"). */
  matching_content_ids: string[];
};

type ClusterInput = ClusterLike & { key?: string; examples?: Array<{ text?: string | null }> };

function overlapNeeded(terms: number): number {
  return Math.min(2, Math.max(1, terms));
}

function slug(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 60);
}

export function computeContentGaps(input: {
  clusters?: ReadonlyArray<ClusterInput> | null;
  trends?: ReadonlyArray<TrendLike> | null;
  docs: ReadonlyArray<ContentGapDoc>;
  minMentions?: number;
  maxItems?: number;
  includeCovered?: boolean;
}): ContentGapItem[] {
  const minMentions = input.minMentions ?? CONTENT_GAP_LIMITS.minMentions;
  const docs = input.docs.map((d) => ({ ...d, stems: textStems(d.text) }));
  const coverage = (terms: string[]) => {
    const need = overlapNeeded(terms.length);
    const hits = docs.filter((d) => terms.filter((t) => d.stems.has(t)).length >= need);
    return {
      published: hits.filter((d) => d.state === 'published').length,
      planned: hits.filter((d) => d.state === 'planned').length,
      ids: hits.slice(0, 3).map((d) => d.id),
    };
  };
  const status = (n: number): ContentGapStatus =>
    n === 0 ? 'gap' : n < CONTENT_GAP_LIMITS.coveredPosts ? 'thin' : 'covered';
  const out: ContentGapItem[] = [];
  const seen = new Set<string>();
  for (const c of input.clusters ?? []) {
    if (c.kind === 'COMPLAINT' || c.mentions < minMentions) continue;
    const terms = c.terms.slice(0, 6);
    if (!terms.length) continue;
    const key = 'cluster:' + (c.key ?? slug(c.label));
    if (seen.has(key)) continue;
    seen.add(key);
    const cov = coverage(terms);
    const rising = isRisingCluster(c);
    const question = c.kind === 'QUESTION';
    out.push({
      key,
      kind: question ? 'question' : 'topic',
      topic: c.label,
      examples: (c.examples ?? [])
        .map((e) => String(e?.text ?? '').trim())
        .filter(Boolean)
        .slice(0, 2)
        .map((t) => (t.length > 140 ? t.slice(0, 139) + '…' : t)),
      mentions: c.mentions,
      trend: c.trend ?? null,
      change_pct: c.trendPct ?? null,
      rising,
      demand_score: Math.round(c.mentions * (rising ? 1.5 : 1) * (question ? 1.3 : 1)),
      published_posts: cov.published,
      planned_posts: cov.planned,
      status: status(cov.published + cov.planned),
      matching_content_ids: cov.ids,
    });
  }
  for (const t of input.trends ?? []) {
    const rising = isRisingTrend(t);
    if (!rising) continue;
    const terms = [...textStems(t.term)].slice(0, 4);
    if (!terms.length) continue;
    const key = 'trend:' + slug(t.term);
    if (seen.has(key)) continue;
    seen.add(key);
    const cov = coverage(terms);
    out.push({
      key,
      kind: 'trend',
      topic: t.term,
      examples: (t.rising ?? []).slice(0, 2).map((q) => q.query),
      mentions: null,
      trend: 'up',
      change_pct: t.changePct,
      rising: true,
      // Interest is 0–100; scaled so a strongly rising term competes with a busy cluster.
      demand_score: Math.round((t.recent / 5) * (1 + Math.max(0, t.changePct ?? 0) / 100)),
      published_posts: cov.published,
      planned_posts: cov.planned,
      status: status(cov.published + cov.planned),
      matching_content_ids: cov.ids,
    });
  }
  const rank: Record<ContentGapStatus, number> = { gap: 0, thin: 1, covered: 2 };
  return out
    .filter((g) => input.includeCovered || g.status !== 'covered')
    .sort(
      (a, b) =>
        rank[a.status] - rank[b.status] ||
        b.demand_score - a.demand_score ||
        a.key.localeCompare(b.key),
    )
    .slice(0, input.maxItems ?? CONTENT_GAP_LIMITS.maxItems);
}

/** Bounded prompt line for the evidence pack. */
export function contentGapsText(
  gaps: ReadonlyArray<Pick<ContentGapItem, 'topic' | 'kind' | 'status' | 'mentions'>>,
): string | null {
  const open = gaps.filter((g) => g.status !== 'covered').slice(0, 5);
  if (!open.length) return null;
  return (
    'Content gaps (audience demand with little or no content from the brand): ' +
    open
      .map(
        (g) =>
          (g.kind === 'question' ? 'Q: ' : '') +
          g.topic +
          (g.mentions != null ? ' (' + g.mentions + ' mentions' : ' (trend') +
          (g.status === 'gap' ? ', no posts)' : ', 1 post)'),
      )
      .join('; ')
  );
}
