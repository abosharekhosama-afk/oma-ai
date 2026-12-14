/**
 * Phase 1 (close the loop) — strategy evidence pack.
 *
 * A compact, fixed-size summary of what the brand has MEASURED over the last 30–90 days:
 * best / worst formats, platforms, pillars and products by D7 normalized score, best posting
 * times, follower growth, and social listening (top topics, questions, sentiment). It is fed to
 * the strategy, plan and monthly-review prompts. Every list is capped and the serialized text is
 * hard-limited so the prompt stays bounded; with no data the pack is null and prompts are
 * unchanged.
 */
import { groupScores, type ScoredPost, type ScoreGroupBy } from '../analytics/normalized-score';
import { competitorEvidenceText, type EvidenceCompetitors } from '../listening/competitors';
import type { EvidenceTrend } from '../listening/trends';
import { evidenceHooksText, type EvidenceHooks } from '../analytics/hook-stats';
import { contentGapsText } from './content-gaps';

export const EVIDENCE_PACK_VERSION = 1;
export const EVIDENCE_PACK_DEFAULT_DAYS = 60;
export const EVIDENCE_PACK_MIN_DAYS = 30;
export const EVIDENCE_PACK_MAX_DAYS = 90;
/** Hard cap on the serialized pack (≈ 600 tokens). */
export const EVIDENCE_PACK_MAX_CHARS = 2400;
const TOP_N = 3;
const BOTTOM_N = 2;
const TIMES_N = 5;
const TOPICS_N = 6;
const QUESTIONS_N = 3;
const COMPLAINTS_N = 3;
const QUESTION_CHARS = 140;
const AUDIENCE_N = 6;
/** A group needs this many scored posts to be listed. */
const GROUP_MIN_POSTS = 2;

export function clampEvidenceDays(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return EVIDENCE_PACK_DEFAULT_DAYS;
  return Math.min(EVIDENCE_PACK_MAX_DAYS, Math.max(EVIDENCE_PACK_MIN_DAYS, Math.round(n)));
}

export type EvidenceGroup = {
  key: string;
  label: string;
  posts: number;
  score: number;
  vs_typical_pct: number;
};

export type EvidenceBestTime = { network: string; weekday: string; time: string };

export type EvidenceClusterTrend = 'new' | 'up' | 'down' | 'flat';

/** Minimal shape of a weekly listening cluster (see listening/topics) used by the pack. */
export type EvidenceCluster = {
  kind: 'TOPIC' | 'QUESTION' | 'COMPLAINT';
  label: string;
  mentions: number;
  trend: EvidenceClusterTrend;
};

export type ListeningSummary = {
  mentions: number;
  sentiment: { positive_pct: number; neutral_pct: number; negative_pct: number } | null;
  top_topics: Array<{ topic: string; mentions: number; trend?: EvidenceClusterTrend }>;
  top_questions: string[];
  /** Weekly clusters only: what people complain about, most mentioned first. */
  top_complaints?: Array<{ topic: string; mentions: number; trend?: EvidenceClusterTrend }>;
  /** Where topics/questions/complaints came from: weekly clusters, or raw keyword counts. */
  source?: 'clusters' | 'keywords';
};

const TREND_MARK: Record<EvidenceClusterTrend, string> = {
  new: ' (new)',
  up: ' ↑',
  down: ' ↓',
  flat: '',
};

export type AudienceSummary = {
  network: string;
  followers: number | null;
  growth: number | null;
  growth_pct: number | null;
  profile_views: number | null;
  reach: number | null;
};

export type StrategyEvidencePack = {
  version: number;
  window_days: number;
  generated_at: string;
  posts_scored: number;
  score_note: string;
  formats: { top: EvidenceGroup[]; bottom: EvidenceGroup[] };
  platforms: { top: EvidenceGroup[]; bottom: EvidenceGroup[] };
  pillars: { top: EvidenceGroup[]; bottom: EvidenceGroup[] };
  products: { top: EvidenceGroup[]; bottom: EvidenceGroup[] };
  best_times: EvidenceBestTime[];
  audience: AudienceSummary[];
  listening: ListeningSummary | null;
  /** Share of voice + competitor content (only present when competitor data exists). */
  competitors?: EvidenceCompetitors;
  /** Rising Google Trends terms for the brand's categories/keywords (only when available). */
  trends?: EvidenceTrend[];
  /** Best hook / CTA types by D7 score per platform (only when a winner exists). */
  hooks?: EvidenceHooks;
  /** Phase 4: audience demand with little or no brand content (only when gaps exist). */
  content_gaps?: EvidenceContentGap[];
};

export type EvidenceContentGap = {
  topic: string;
  kind: 'question' | 'topic' | 'trend';
  status: 'gap' | 'thin' | 'covered';
  mentions: number | null;
};

type Labels = ReadonlyMap<string, string> | Record<string, string> | undefined;

function lookup(labels: Labels, key: string): string | undefined {
  if (!labels) return undefined;
  if (labels instanceof Map) return labels.get(key);
  return (labels as Record<string, string>)[key];
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function clean(text: string, max: number): string {
  const one = text
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
}

function topBottom(
  posts: readonly ScoredPost[],
  groupBy: ScoreGroupBy,
  labels: Labels,
): { top: EvidenceGroup[]; bottom: EvidenceGroup[] } {
  const groups = groupScores(posts, groupBy)
    .filter((g) => g.posts >= GROUP_MIN_POSTS)
    .map((g) => ({
      key: g.key,
      label: clean(lookup(labels, g.key) ?? g.key, 60),
      posts: g.posts,
      score: g.avgScore,
      vs_typical_pct: g.vsTypicalPct,
    }));
  if (groups.length < 2) return { top: groups.slice(0, 1), bottom: [] };
  // Best = at/above typical (or the single best group when everything is below); weakest =
  // below typical, worst first, never repeating a best group.
  const above = groups.filter((g) => g.vs_typical_pct >= 0);
  const top = (above.length ? above : groups.slice(0, 1)).slice(0, TOP_N);
  const topKeys = new Set(top.map((g) => g.key));
  const bottom = [...groups]
    .reverse()
    .filter((g) => !topKeys.has(g.key) && g.vs_typical_pct < 0)
    .slice(0, BOTTOM_N);
  return { top, bottom };
}

/** Summarizes listening hits: sentiment split, top keywords/hashtags, top questions. */
export function summarizeListening(
  hits: ReadonlyArray<{
    content: string;
    sentiment?: string | null;
    matchedKeywordsJson?: string | null;
    likeCount?: number | null;
    commentCount?: number | null;
    shareCount?: number | null;
  }>,
  clusters?: ReadonlyArray<EvidenceCluster> | null,
): ListeningSummary | null {
  if (!hits.length) return null;
  let pos = 0;
  let neu = 0;
  let neg = 0;
  const topics = new Map<string, number>();
  const questions: Array<{ text: string; weight: number }> = [];
  const seenQ = new Set<string>();
  for (const h of hits) {
    const s = String(h.sentiment ?? '').toUpperCase();
    if (s === 'POSITIVE') pos++;
    else if (s === 'NEGATIVE') neg++;
    else if (s === 'NEUTRAL') neu++;
    const terms = new Set<string>();
    try {
      const kw = JSON.parse(h.matchedKeywordsJson || '[]') as unknown;
      if (Array.isArray(kw)) {
        for (const k of kw)
          if (typeof k === 'string' && k.trim()) terms.add(k.trim().toLowerCase());
      }
    } catch {
      /* ignore malformed */
    }
    for (const tag of h.content.match(/#[\p{L}\p{N}_]{2,40}/gu) ?? []) terms.add(tag.toLowerCase());
    for (const t of terms) topics.set(t, (topics.get(t) ?? 0) + 1);
    for (const sentence of h.content.split(/(?<=[?؟])/)) {
      if (!/[?؟]\s*$/.test(sentence)) continue;
      const text = clean(sentence, QUESTION_CHARS);
      if (text.length < 8) continue;
      const k = text.toLowerCase();
      if (seenQ.has(k)) continue;
      seenQ.add(k);
      questions.push({
        text,
        weight: 1 + (h.likeCount ?? 0) + 2 * (h.commentCount ?? 0) + 2 * (h.shareCount ?? 0),
      });
    }
  }
  const rated = pos + neu + neg;
  const pct = (n: number) => Math.round((n / rated) * 100);
  // Weekly clusters (Arabic-normalized, with trend) replace the keyword-only counts when present.
  const byMentions = (kind: EvidenceCluster['kind']) =>
    (clusters ?? [])
      .filter((c) => c.kind === kind && c.label.trim())
      .sort((a, b) => b.mentions - a.mentions);
  const clusterTopics = byMentions('TOPIC');
  const clusterQuestions = byMentions('QUESTION');
  const clusterComplaints = byMentions('COMPLAINT');
  if (clusterTopics.length || clusterQuestions.length || clusterComplaints.length) {
    return {
      mentions: hits.length,
      sentiment: rated
        ? { positive_pct: pct(pos), neutral_pct: pct(neu), negative_pct: pct(neg) }
        : null,
      top_topics: clusterTopics.slice(0, TOPICS_N).map((c) => ({
        topic: clean(c.label, 40),
        mentions: c.mentions,
        trend: c.trend,
      })),
      top_questions: clusterQuestions
        .slice(0, QUESTIONS_N)
        .map((c) => clean(c.label, QUESTION_CHARS)),
      top_complaints: clusterComplaints.slice(0, COMPLAINTS_N).map((c) => ({
        topic: clean(c.label, 40),
        mentions: c.mentions,
        trend: c.trend,
      })),
      source: 'clusters',
    };
  }
  return {
    mentions: hits.length,
    source: 'keywords',
    sentiment: rated
      ? { positive_pct: pct(pos), neutral_pct: pct(neu), negative_pct: pct(neg) }
      : null,
    top_topics: [...topics.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOPICS_N)
      .map(([topic, mentions]) => ({ topic: clean(topic, 40), mentions })),
    top_questions: questions
      .sort((a, b) => b.weight - a.weight)
      .slice(0, QUESTIONS_N)
      .map((q) => q.text),
  };
}

export type EvidencePackInput = {
  now: Date;
  windowDays: number;
  scored: readonly ScoredPost[];
  productNames?: Labels;
  pillarLabels?: Labels;
  bestTimes?: ReadonlyArray<{
    network: string;
    dayOfWeek: number;
    minuteOfDay: number;
    score?: number | null;
  }>;
  audience?: ReadonlyArray<{
    network: string;
    followers: number | null;
    followersStart: number | null;
    profileViews?: number | null;
    reach?: number | null;
  }>;
  listening?: ListeningSummary | null;
  competitors?: EvidenceCompetitors | null;
  trends?: ReadonlyArray<EvidenceTrend> | null;
  hooks?: EvidenceHooks | null;
  contentGaps?: ReadonlyArray<EvidenceContentGap> | null;
};

/** Builds the pack; null when there is nothing measured at all. */
export function buildStrategyEvidencePack(input: EvidencePackInput): StrategyEvidencePack | null {
  const scored = input.scored.filter((p) => p.score != null);
  const bestTimes = [...(input.bestTimes ?? [])]
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, TIMES_N)
    .map((t) => {
      const m = Math.max(0, Math.min(1439, Math.round(t.minuteOfDay)));
      return {
        network: t.network.toLowerCase(),
        weekday: WEEKDAYS[((t.dayOfWeek % 7) + 7) % 7]!,
        time: String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'),
      };
    });
  const audience = (input.audience ?? []).slice(0, AUDIENCE_N).map((a) => {
    const growth =
      a.followers != null && a.followersStart != null ? a.followers - a.followersStart : null;
    return {
      network: a.network.toLowerCase(),
      followers: a.followers,
      growth,
      growth_pct:
        growth != null && a.followersStart
          ? Math.round((growth / a.followersStart) * 1000) / 10
          : null,
      profile_views: a.profileViews ?? null,
      reach: a.reach ?? null,
    };
  });
  const listening = input.listening && input.listening.mentions > 0 ? input.listening : null;
  const competitors = input.competitors ?? null;
  const trends = (input.trends ?? []).slice(0, 4);
  const hooks = input.hooks ?? null;
  const contentGaps = (input.contentGaps ?? [])
    .filter((g) => g.status !== 'covered')
    .slice(0, 5)
    .map((g) => ({ ...g, topic: clean(g.topic, 60) }));
  if (
    !scored.length &&
    !bestTimes.length &&
    !audience.length &&
    !listening &&
    !competitors &&
    !trends.length &&
    !hooks &&
    !contentGaps.length
  ) {
    return null;
  }
  return {
    version: EVIDENCE_PACK_VERSION,
    window_days: input.windowDays,
    generated_at: input.now.toISOString(),
    posts_scored: scored.length,
    score_note:
      'score = D7 performance normalized by followers and by the platform/format median; 100 = typical post',
    formats: topBottom(scored, 'format', undefined),
    platforms: topBottom(scored, 'platform', undefined),
    pillars: topBottom(scored, 'pillar', input.pillarLabels),
    products: topBottom(scored, 'product', input.productNames),
    best_times: bestTimes,
    audience,
    listening,
    ...(competitors ? { competitors } : {}),
    ...(trends.length ? { trends } : {}),
    ...(hooks ? { hooks } : {}),
    ...(contentGaps.length ? { content_gaps: contentGaps } : {}),
  };
}

function groupLine(
  name: string,
  g: { top: EvidenceGroup[]; bottom: EvidenceGroup[] },
): string | null {
  if (!g.top.length && !g.bottom.length) return null;
  const fmt = (x: EvidenceGroup) => x.label + ' ' + x.score + ' (' + x.posts + ' posts)';
  const parts: string[] = [];
  if (g.top.length) parts.push('best: ' + g.top.map(fmt).join('; '));
  if (g.bottom.length) parts.push('weakest: ' + g.bottom.map(fmt).join('; '));
  return name + ' — ' + parts.join(' | ');
}

/**
 * Bounded plain-text rendering for prompts. Lines are added in priority order and the text is
 * cut at a line boundary under maxChars.
 */
export function evidencePackText(
  pack: StrategyEvidencePack | null | undefined,
  maxChars: number = EVIDENCE_PACK_MAX_CHARS,
): string | null {
  if (!pack) return null;
  const lines: Array<string | null> = [
    'Measured evidence, last ' +
      pack.window_days +
      ' days (' +
      pack.posts_scored +
      ' posts scored; ' +
      pack.score_note +
      ').',
    groupLine('Formats', pack.formats),
    groupLine('Platforms', pack.platforms),
    groupLine('Pillars', pack.pillars),
    groupLine('Products', pack.products),
    pack.best_times.length
      ? 'Best posting times (account timezone): ' +
        pack.best_times.map((t) => t.network + ' ' + t.weekday + ' ' + t.time).join(', ')
      : null,
    pack.audience.length
      ? 'Audience: ' +
        pack.audience
          .map(
            (a) =>
              a.network +
              ' ' +
              (a.followers ?? '?') +
              ' followers' +
              (a.growth_pct != null
                ? ' (' + (a.growth_pct >= 0 ? '+' : '') + a.growth_pct + '%)'
                : ''),
          )
          .join(', ')
      : null,
    pack.listening
      ? 'Listening: ' +
        pack.listening.mentions +
        ' mentions' +
        (pack.listening.sentiment
          ? ', sentiment +' +
            pack.listening.sentiment.positive_pct +
            '% / ~' +
            pack.listening.sentiment.neutral_pct +
            '% / -' +
            pack.listening.sentiment.negative_pct +
            '%'
          : '') +
        (pack.listening.top_topics.length
          ? '; topics: ' +
            pack.listening.top_topics
              .map((t) => t.topic + ' ' + t.mentions + TREND_MARK[t.trend ?? 'flat'])
              .join(', ')
          : '') +
        (pack.listening.top_complaints?.length
          ? '; complaints: ' +
            pack.listening.top_complaints
              .map((t) => t.topic + ' ' + t.mentions + TREND_MARK[t.trend ?? 'flat'])
              .join(', ')
          : '')
      : null,
    pack.listening?.top_questions.length
      ? 'Audience questions: ' + pack.listening.top_questions.map((q) => '"' + q + '"').join(' ')
      : null,
    pack.trends?.length
      ? 'Rising search interest (Google Trends): ' +
        pack.trends
          .map(
            (t) =>
              t.term +
              (t.change_pct != null ? ' +' + t.change_pct + '%' : '') +
              (t.rising_queries.length ? ' (' + t.rising_queries.join(', ') + ')' : ''),
          )
          .join('; ')
      : null,
    competitorEvidenceText(pack.competitors),
    evidenceHooksText(pack.hooks),
    contentGapsText(pack.content_gaps ?? []),
  ];
  let out = '';
  for (const line of lines) {
    if (!line) continue;
    const next = out ? out + '\n' + line : line;
    if (next.length > maxChars) {
      if (!out) return line.slice(0, maxChars);
      break;
    }
    out = next;
  }
  return out || null;
}
