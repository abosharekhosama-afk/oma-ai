/**
 * Weekly topic / audience-question / complaint clustering of listening mentions.
 *
 * Keyword + bigram grouping over Arabic-normalized tokens (no AI needed): each mention is put in
 * one partition (complaint > question > topic), features are unigrams and adjacent-word bigrams,
 * and mentions are greedily claimed by the most frequent feature. Each cluster carries counts,
 * sentiment mix, example mentions and its trend against the previous week's mentions.
 * Pure, bounded, deterministic.
 */
import { hasComplaintTerm } from './sentiment';
import {
  normalizeWord,
  questionSentences,
  stemWord,
  stripArabicMarks,
  tokenizeText,
  type Token,
} from './text';

export const CLUSTER_KINDS = ['TOPIC', 'QUESTION', 'COMPLAINT'] as const;
export type ClusterKind = (typeof CLUSTER_KINDS)[number];
export type ClusterTrend = 'new' | 'up' | 'down' | 'flat';

export const CLUSTER_LIMITS: Record<ClusterKind, number> = { TOPIC: 8, QUESTION: 6, COMPLAINT: 6 };
export const CLUSTER_MIN_MENTIONS = 2;
/** A cluster counts as "rising" with at least this many mentions. */
export const RISING_MIN_MENTIONS = 3;
const EXAMPLES_PER_CLUSTER = 3;
const EXAMPLE_CHARS = 160;
const LABEL_CHARS = 140;
const MAX_HITS = 2000;

export type ClusterHit = {
  id: string;
  content: string;
  sentiment?: string | null;
  platform?: string | null;
  likeCount?: number | null;
  commentCount?: number | null;
  shareCount?: number | null;
  capturedAt?: Date | string | null;
};

export type ClusterExample = {
  id: string;
  text: string;
  sentiment: string | null;
  platform: string | null;
};

export type TopicCluster = {
  /** Stable within a kind, e.g. "TOPIC:توصيل". */
  key: string;
  kind: ClusterKind;
  label: string;
  /** Stemmed terms for matching products/categories (key terms first). */
  terms: string[];
  mentions: number;
  sentiment: { positive: number; neutral: number; negative: number };
  engagement: number;
  examples: ClusterExample[];
  prevMentions: number;
  trend: ClusterTrend;
  /** Percent change vs the previous week; null when there was nothing before. */
  trendPct: number | null;
};

const STOP_AR =
  'من في على الي الى عن مع هذا هذه هذي ذلك تلك هاد هادا هاي هادي كان كانت يكون تكون ان انا انت انتم انتي هو هي نحن هم ما لا لم لن قد كل بعد قبل عند حتي اذا او ثم لكن ولكن بس شو ايش ليش كيف وين فين هل كم متي لماذا ماذا ايه اي مين وش ليه ازاي امتي كانو كنت كنا كذا هيك هيكي دي ده دا ديه اللي الي اللذي التي الذي هنا هناك جدا كتير كثير وايد حيل اوي قوي مره شي شيء حاجه يعني عشان علشان لانه لان بعدين طيب والله يا يلا ياريت اريد بدي ابي ابغي نبي ممكن لو لي لك له لها لهم لنا الا غير اكثر اقل فقط ايضا ايضا كمان برضو برضه كلها كله جميع بين خلال حول ضد مثل عليه عليها عليهم فيه فيها فيهم منه منها منهم به بها بهم عنه عنها ولا ولم ولن وما وهو وهي وان وكل قال قالت يقول اقول بقي بقى'.split(
    ' ',
  );
const STOP_EN =
  "the and for with you your this that are was were has have had not but can could will would should may might all any from they them their there here what when where why how who which whom its it's our out about into over than then too very just also only more most some such does did doing done get got getting got been being being his her she him he we us me my mine yours ours one two more much many each every both other another still even ever never always often really thanks thank please hello hi hey dear lol ok okay yes yeah yep nope like need want would anyone anything something someone been make made".split(
    ' ',
  );
const GENERIC =
  'منتج منتجات شركه شركة متجر موقع محل خدمه خدمة product products company store shop brand thing things today time people item items'.split(
    ' ',
  );
const STOP = new Set([...STOP_AR, ...STOP_EN, ...GENERIC].map((w) => stemWord(w)));
const STOP_NORM = new Set([...STOP_AR, ...STOP_EN, ...GENERIC].map((w) => normalizeWord(w)));

const num = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
const engagementOf = (h: ClusterHit) =>
  num(h.likeCount) + 2 * num(h.commentCount) + 3 * num(h.shareCount);
const clip = (text: string, max: number) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
};
const time = (h: ClusterHit) => {
  const d = h.capturedAt ? new Date(h.capturedAt).getTime() : 0;
  return Number.isFinite(d) ? d : 0;
};

type Doc = {
  hit: ClusterHit;
  kind: ClusterKind;
  /** feature key → surface form */
  feats: Map<string, string>;
  question: string | null;
};

function usable(t: Token, exclude: ReadonlySet<string>): boolean {
  if (t.stem.length < 3) return false;
  if (/^\d+$/.test(t.norm)) return false;
  if (STOP.has(t.stem) || STOP_NORM.has(t.norm)) return false;
  if (exclude.has(t.stem) || exclude.has(t.norm)) return false;
  return true;
}

function featuresOf(text: string, exclude: ReadonlySet<string>): Map<string, string> {
  const feats = new Map<string, string>();
  for (const sentence of tokenizeText(text)) {
    const toks = sentence.tokens;
    for (let i = 0; i < toks.length; i++) {
      const a = toks[i]!;
      if (!usable(a, exclude)) continue;
      const surfaceA = stripArabicMarks(a.raw).toLowerCase();
      if (!feats.has(a.stem)) feats.set(a.stem, surfaceA);
      const b = toks[i + 1];
      if (b && sentence.clause[i + 1] === sentence.clause[i] && usable(b, exclude)) {
        const key = a.stem + ' ' + b.stem;
        if (!feats.has(key)) feats.set(key, surfaceA + ' ' + stripArabicMarks(b.raw).toLowerCase());
      }
    }
  }
  return feats;
}

function partitionOf(hit: ClusterHit): { kind: ClusterKind; questions: string[] } {
  const sentiment = String(hit.sentiment ?? '').toUpperCase();
  const questions = questionSentences(hit.content);
  const complaint =
    sentiment === 'NEGATIVE' || (sentiment !== 'POSITIVE' && hasComplaintTerm(hit.content));
  if (complaint) return { kind: 'COMPLAINT', questions };
  if (questions.length) return { kind: 'QUESTION', questions };
  return { kind: 'TOPIC', questions };
}

function buildDocs(hits: readonly ClusterHit[], exclude: ReadonlySet<string>): Doc[] {
  const docs: Doc[] = [];
  for (const hit of hits.slice(0, MAX_HITS)) {
    if (!hit.content?.trim()) continue;
    const { kind, questions } = partitionOf(hit);
    const source = kind === 'QUESTION' ? questions.join(' ') : hit.content;
    const feats = featuresOf(source, exclude);
    if (!feats.size) continue;
    docs.push({ hit, kind, feats, question: kind === 'QUESTION' ? (questions[0] ?? null) : null });
  }
  return docs;
}

function excludeSet(terms: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const term of terms ?? []) {
    for (const s of tokenizeText(term)) {
      for (const t of s.tokens) {
        out.add(t.stem);
        out.add(t.norm);
      }
    }
  }
  return out;
}

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return (
    [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? ''
  );
}

export type ClusterOptions = {
  /** Brand names / rule keywords: present in nearly every mention, so not topics. */
  excludeTerms?: readonly string[];
  minMentions?: number;
  limits?: Partial<Record<ClusterKind, number>>;
};

/**
 * Clusters the week's mentions and compares each cluster with the previous week's mentions.
 * Kinds are clustered separately; each is capped (topics 8, questions 6, complaints 6).
 */
export function clusterListeningHits(
  current: readonly ClusterHit[],
  previous: readonly ClusterHit[] = [],
  options: ClusterOptions = {},
): TopicCluster[] {
  const exclude = excludeSet(options.excludeTerms);
  const minMentions = Math.max(2, options.minMentions ?? CLUSTER_MIN_MENTIONS);
  const docs = buildDocs(current, exclude);
  const prevDocs = buildDocs(previous, exclude);
  const out: TopicCluster[] = [];
  for (const kind of CLUSTER_KINDS) {
    const limit = options.limits?.[kind] ?? CLUSTER_LIMITS[kind];
    const part = docs.filter((d) => d.kind === kind);
    if (part.length < minMentions) continue;
    const df = new Map<string, number>();
    for (const d of part) for (const k of d.feats.keys()) df.set(k, (df.get(k) ?? 0) + 1);
    const tooGeneric = part.length >= 10 ? part.length * 0.6 : Infinity;
    const ranked = [...df.entries()]
      .filter(([, n]) => n >= minMentions && n <= tooGeneric)
      .sort((a, b) => {
        const bigram = (k: string) => (k.includes(' ') ? 1 : 0);
        return (
          b[1] - a[1] ||
          bigram(b[0]) - bigram(a[0]) ||
          b[0].length - a[0].length ||
          a[0].localeCompare(b[0])
        );
      });
    const claimed = new Set<Doc>();
    const clusters: Array<{ feature: string; docs: Doc[] }> = [];
    for (const [feature] of ranked) {
      if (clusters.length >= limit) break;
      const members = part.filter((d) => !claimed.has(d) && d.feats.has(feature));
      if (members.length < minMentions) continue;
      for (const d of members) claimed.add(d);
      clusters.push({ feature, docs: members });
    }
    const prevPart = prevDocs.filter((d) => d.kind === kind);
    for (const { feature, docs: members } of clusters) {
      const surface = mostCommon(members.map((d) => d.feats.get(feature) ?? ''));
      const coCounts = new Map<string, number>();
      for (const d of members) {
        for (const k of d.feats.keys()) {
          if (k === feature || k.includes(' ') || feature.split(' ').includes(k)) continue;
          coCounts.set(k, (coCounts.get(k) ?? 0) + 1);
        }
      }
      const co = [...coCounts.entries()]
        .filter(([, n]) => n >= Math.max(2, members.length * 0.5))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([k]) => k);
      const terms = [...new Set([...feature.split(' '), ...co])];
      const byEngagement = [...members].sort(
        (a, b) =>
          engagementOf(b.hit) - engagementOf(a.hit) ||
          time(b.hit) - time(a.hit) ||
          a.hit.id.localeCompare(b.hit.id),
      );
      const sentiment = { positive: 0, neutral: 0, negative: 0 };
      for (const d of members) {
        const s = String(d.hit.sentiment ?? '').toUpperCase();
        if (s === 'POSITIVE') sentiment.positive++;
        else if (s === 'NEGATIVE') sentiment.negative++;
        else sentiment.neutral++;
      }
      const label =
        kind === 'QUESTION'
          ? clip(
              byEngagement.find((d) => d.question && d.feats.has(feature))?.question ?? surface,
              LABEL_CHARS,
            )
          : surface;
      const prevMentions = prevPart.filter((d) => d.feats.has(feature)).length;
      const mentions = members.length;
      let trend: ClusterTrend = 'flat';
      let trendPct: number | null = null;
      if (prevMentions === 0) trend = 'new';
      else {
        trendPct = Math.round(((mentions - prevMentions) / prevMentions) * 100);
        if (trendPct >= 25 && mentions - prevMentions >= 2) trend = 'up';
        else if (trendPct <= -25 && mentions - prevMentions <= -2) trend = 'down';
      }
      out.push({
        key: (kind + ':' + feature.replace(/\s+/g, '+')).slice(0, 80),
        kind,
        label,
        terms,
        mentions,
        sentiment,
        engagement: members.reduce((n, d) => n + engagementOf(d.hit), 0),
        examples: byEngagement.slice(0, EXAMPLES_PER_CLUSTER).map((d) => ({
          id: d.hit.id,
          text: clip(d.question ?? d.hit.content, EXAMPLE_CHARS),
          sentiment: d.hit.sentiment ? String(d.hit.sentiment) : null,
          platform: d.hit.platform ?? null,
        })),
        prevMentions,
        trend,
        trendPct,
      });
    }
  }
  const order: Record<ClusterKind, number> = { TOPIC: 0, QUESTION: 1, COMPLAINT: 2 };
  return out.sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      b.mentions - a.mentions ||
      b.engagement - a.engagement ||
      a.key.localeCompare(b.key),
  );
}

/* ───────────────────────── matching helpers ───────────────────────── */

export type ClusterLike = Pick<
  TopicCluster,
  'kind' | 'label' | 'terms' | 'mentions' | 'trend' | 'trendPct'
> & {
  key?: string;
};

function stemSet(...texts: Array<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const text of texts) {
    for (const s of tokenizeText(text ?? '')) {
      for (const t of s.tokens) if (t.stem.length >= 3 && !STOP.has(t.stem)) out.add(t.stem);
    }
  }
  return out;
}

/** Arabic/English-normalized stems of free text (same stemming as cluster terms). */
export function textStems(...texts: Array<string | null | undefined>): Set<string> {
  return stemSet(...texts);
}

/** Relevance of a cluster to a product: product-name terms count double, category terms once. */
export function clusterRelevance(
  cluster: Pick<ClusterLike, 'terms'>,
  product: { name?: string | null; category?: string | null },
): number {
  const name = stemSet(product.name);
  const cat = stemSet(product.category);
  let score = 0;
  for (const term of cluster.terms) {
    if (name.has(term)) score += 2;
    else if (cat.has(term)) score += 1;
  }
  return score;
}

export function isRisingCluster(c: Pick<ClusterLike, 'trend' | 'mentions'>): boolean {
  return (c.trend === 'up' || c.trend === 'new') && c.mentions >= RISING_MIN_MENTIONS;
}

/** Most relevant audience question (else topic) cluster for a product; null when none match. */
export function bestClusterForProduct<T extends ClusterLike>(
  clusters: readonly T[],
  product: { name?: string | null; category?: string | null },
): { cluster: T; kind: 'question' | 'topic'; relevance: number } | null {
  let best: { cluster: T; kind: 'question' | 'topic'; relevance: number; rank: number } | null =
    null;
  for (const c of clusters) {
    if (c.kind === 'COMPLAINT') continue;
    const relevance = clusterRelevance(c, product);
    if (relevance <= 0) continue;
    const rank =
      (c.kind === 'QUESTION' ? 1_000_000 : 0) +
      relevance * 10_000 +
      (isRisingCluster(c) ? 1_000 : 0) +
      c.mentions;
    if (!best || rank > best.rank) {
      best = { cluster: c, kind: c.kind === 'QUESTION' ? 'question' : 'topic', relevance, rank };
    }
  }
  return best ? { cluster: best.cluster, kind: best.kind, relevance: best.relevance } : null;
}

/** Rising clusters matching a product/category (for the weekly-pick boost). */
export function risingClustersForProduct<T extends ClusterLike>(
  clusters: readonly T[],
  product: { name?: string | null; category?: string | null },
): T[] {
  return clusters
    .filter((c) => isRisingCluster(c) && clusterRelevance(c, product) > 0)
    .sort(
      (a, b) =>
        clusterRelevance(b, product) - clusterRelevance(a, product) || b.mentions - a.mentions,
    );
}

export const TREND_ARROWS: Record<ClusterTrend, string> = {
  new: '★',
  up: '↑',
  down: '↓',
  flat: '→',
};
