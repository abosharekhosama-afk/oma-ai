import type { ExtractedProduct, ProductAttribute } from './product-values';

/**
 * Content loop phase 2: trend signals for weekly product picks.
 *  - Store merchandising signals (bestseller / trending / featured … tags, collections, badges)
 *    are preserved in the product's attributesJson under the "trend_signals" label at scan time.
 *  - Market topics come from recent high-engagement competitor and social-listening posts.
 * Both are deterministic (no AI calls).
 */

export const STORE_TREND_ATTRIBUTE_LABEL = 'trend_signals';

export type StoreTrendSignal =
  'bestseller' | 'trending' | 'featured' | 'popular' | 'top_rated' | 'hot';

const AR_DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

/** Lowercase, Arabic diacritics/alef/ta-marbuta folded, separators collapsed. */
export function foldTrendText(text: string): string {
  return text
    .toLowerCase()
    .replace(AR_DIACRITICS, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[_\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Patterns run on folded text segments (one tag / badge / collection name each). */
const SEGMENT_PATTERNS: Array<[StoreTrendSignal, RegExp]> = [
  ['bestseller', /\b(best ?sell(?:er|ers|ing)|top ?sell(?:er|ers|ing))\b/],
  ['bestseller', /(الاكثر|الاعلي) ?مبيع/],
  ['trending', /\btrending( now)?\b/],
  ['trending', /^trend(s|y)?$/],
  ['trending', /(ترند|تريند|رائج)/],
  ['featured', /\b(featured|staff picks?|editor'?s? picks?)\b/],
  ['featured', /(^|\s)(مميز|مميزه|مختارات|اختيارنا)(\s|$)/],
  ['popular', /\b(most )?popular\b/],
  ['popular', /(الاكثر طلبا|الاكثر شهره|الاكثر رواجا)/],
  ['top_rated', /\b(top ?rated|highest rated|best rated)\b/],
  ['top_rated', /الاعلي تقييما/],
  ['hot', /^(hot|hot (sale|item|pick|deal|seller)s?|hot now)$/],
];

function segments(text: string): string[] {
  return text
    .split(/[·,|/;\n]+/)
    .map((s) => foldTrendText(s))
    .filter(Boolean);
}

/** Canonical merchandising signals found in tags / collections / badges / labels. */
export function detectStoreTrendSignals(
  texts: ReadonlyArray<string | null | undefined>,
): StoreTrendSignal[] {
  const found = new Set<StoreTrendSignal>();
  for (const text of texts) {
    if (!text) continue;
    for (const segment of segments(text)) {
      if (segment.length > 60) continue;
      for (const [signal, re] of SEGMENT_PATTERNS) if (re.test(segment)) found.add(signal);
    }
  }
  return [...found];
}

/** Attributes plus a "trend_signals" attribute when tags/collections/badges carry one. */
export function withStoreTrendAttribute(
  attributes: ReadonlyArray<ProductAttribute>,
  extraTexts: ReadonlyArray<string | null | undefined> = [],
): ProductAttribute[] {
  const rest = attributes.filter((a) => a.label !== STORE_TREND_ATTRIBUTE_LABEL);
  const signals = detectStoreTrendSignals([...rest.map((a) => a.value), ...extraTexts]);
  if (!signals.length) return [...rest];
  return [...rest, { label: STORE_TREND_ATTRIBUTE_LABEL, value: signals.join(' · ') }];
}

/** attributesJson for a scanned product (store trend signals preserved, null when empty). */
export function productAttributesJson(product: ExtractedProduct): string | null {
  const attrs = withStoreTrendAttribute(
    product.attributes ?? [],
    product.merchandisingLabels ?? [],
  );
  return attrs.length ? JSON.stringify(attrs.slice(0, 21)) : null;
}

function parseAttributeList(raw: unknown): ProductAttribute[] {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((a) => {
      const r = (a ?? {}) as Record<string, unknown>;
      return { label: String(r.label ?? '').trim(), value: String(r.value ?? '').trim() };
    })
    .filter((a) => a.label && a.value);
}

/**
 * Store trend signals of a stored product: the saved "trend_signals" attribute, or (for scans
 * made before it existed) a detection over its tags/collections/labels.
 */
export function storeTrendSignalsFromAttributes(raw: unknown): StoreTrendSignal[] {
  const attrs = parseAttributeList(raw);
  const saved = attrs.find((a) => a.label === STORE_TREND_ATTRIBUTE_LABEL);
  if (saved) return detectStoreTrendSignals([saved.value.replace(/_/g, ' ')]);
  return detectStoreTrendSignals(attrs.map((a) => a.value));
}

/* ------------------------------ Market (competitor + listening) topics ------------------- */

export type TrendSourceItem = {
  text: string | null | undefined;
  /** likes + comments + shares (+ views/10). */
  engagement: number;
  /** Keywords the listening rule matched (strong topic hints). */
  keywords?: ReadonlyArray<string>;
};

const STOPWORDS = new Set([
  // English
  'the',
  'and',
  'for',
  'you',
  'your',
  'with',
  'this',
  'that',
  'from',
  'are',
  'our',
  'was',
  'have',
  'has',
  'not',
  'but',
  'all',
  'can',
  'get',
  'new',
  'now',
  'out',
  'just',
  'more',
  'what',
  'who',
  'how',
  'why',
  'when',
  'will',
  'one',
  'its',
  'it’s',
  'about',
  'they',
  'them',
  'their',
  'there',
  'here',
  'than',
  'then',
  'into',
  'like',
  'love',
  'shop',
  'link',
  'bio',
  'today',
  'free',
  'best',
  'http',
  'https',
  'www',
  'com',
  'amp',
  'via',
  'day',
  'days',
  'time',
  'see',
  'off',
  'sale',
  // Arabic (folded)
  'من',
  'في',
  'على',
  'الى',
  'عن',
  'مع',
  'هذا',
  'هذه',
  'ذلك',
  'التي',
  'الذي',
  'كان',
  'كل',
  'او',
  'ما',
  'لا',
  'لم',
  'لن',
  'هل',
  'قد',
  'ان',
  'انا',
  'نحن',
  'هو',
  'هي',
  'انت',
  'انتم',
  'عند',
  'بعد',
  'قبل',
  'حتي',
  'لكن',
  'ايضا',
  'جدا',
  'شي',
  'اللي',
  'يا',
  'الان',
  'اليوم',
  'رابط',
  'البايو',
  'متجر',
  'عرض',
  'عروض',
  'جديد',
  'افضل',
  'خصم',
]);

function topicTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const folded = foldTrendText(text.replace(/https?:\/\/\S+/g, ' '));
  const tokens = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(tokens)].filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/**
 * Trending topic tokens from recent competitor / listening posts: weighted by engagement,
 * a token must appear in at least two posts (or be a matched listening keyword).
 */
export function extractTrendTopics(
  items: ReadonlyArray<TrendSourceItem>,
  options: { max?: number; exclude?: ReadonlyArray<string> } = {},
): string[] {
  const max = options.max ?? 40;
  const exclude = new Set((options.exclude ?? []).flatMap((e) => topicTokens(e)));
  const score = new Map<string, number>();
  const docs = new Map<string, number>();
  const keywordTokens = new Set<string>();
  for (const item of items) {
    const weight = 1 + Math.log10(1 + Math.max(0, item.engagement || 0));
    for (const token of topicTokens(item.text)) {
      if (exclude.has(token)) continue;
      score.set(token, (score.get(token) ?? 0) + weight);
      docs.set(token, (docs.get(token) ?? 0) + 1);
    }
    for (const kw of item.keywords ?? []) {
      for (const token of topicTokens(kw)) {
        if (exclude.has(token)) continue;
        keywordTokens.add(token);
        score.set(token, (score.get(token) ?? 0) + weight);
      }
    }
  }
  return [...score.entries()]
    .filter(([token]) => (docs.get(token) ?? 0) >= 2 || keywordTokens.has(token))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([token]) => token);
}

/**
 * Drops topics that match too many catalog products (e.g. the brand name or a generic category
 * word present everywhere), so market_trend still discriminates between products.
 */
export function discriminativeTrendTopics(
  topics: ReadonlyArray<string>,
  products: ReadonlyArray<{ name: string; category?: string | null }>,
  maxShare = 0.4,
): string[] {
  if (!topics.length) return [];
  if (products.length < 5) return [...topics];
  const productTokens = products.map(
    (p) => new Set([...topicTokens(p.name), ...topicTokens(p.category)]),
  );
  return topics.filter((topic) => {
    const t = foldTrendText(topic);
    const hits = productTokens.filter((set) => set.has(t)).length;
    return hits / products.length <= maxShare;
  });
}

/** Topic tokens of a product (name/category strong, description weak). */
export function productTrendTokens(input: {
  name: string;
  category?: string | null;
  description?: string | null;
}): { strong: Set<string>; weak: Set<string> } {
  return {
    strong: new Set([...topicTokens(input.name), ...topicTokens(input.category)]),
    weak: new Set(topicTokens(input.description)),
  };
}
