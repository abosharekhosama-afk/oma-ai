/**
 * Listening text utilities: Arabic-aware normalization, tokenization and a light stemmer.
 *
 * Shared by the sentiment classifier and the weekly topic/question clustering so both see the
 * same tokens. Pure, no IO. Handles Arabic diacritics/tatweel, alef/ya/ta-marbuta/hamza forms,
 * Arabic-Indic digits, letter elongation ("رااائع", "goooood") and basic English contractions.
 */

// Combining marks are exactly what this class is meant to strip.
// eslint-disable-next-line no-misleading-character-class
const AR_MARKS = /[\u064B-\u065F\u0670\u0640\u06D6-\u06ED]/g;
const AR_INDIC_DIGITS: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

/** True when the text contains Arabic-script letters. */
export function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Normalizes ONE word (or phrase without punctuation) for matching: lowercase, NFKC, no
 * diacritics/tatweel, alef forms → ا, ى/ی → ي, ة → ه, ؤ → و, ئ → ي, hamza dropped, Persian/Arabic
 * letter variants folded, digits → ASCII, and elongation collapsed (Arabic 3+ → 1, Latin 3+ → 2).
 */
export function normalizeWord(word: string): string {
  let t = word.normalize('NFKC').toLowerCase();
  t = t.replace(/[’‘´`]/g, "'");
  t = t.replace(AR_MARKS, '');
  t = t.replace(/[٠-٩۰-۹]/g, (d) => AR_INDIC_DIGITS[d] ?? d);
  t = t
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىیې]/g, 'ي')
    .replace(/ئ/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/[ةہۃ]/g, 'ه')
    .replace(/ک/g, 'ك')
    .replace(/ء/g, '');
  t = t.replace(/(\p{L})\1{2,}/gu, (_m, c: string) => (/[a-z]/.test(c) ? c + c : c));
  return t;
}

/** Collapses any doubled Arabic letter (fallback for "حلوو" style elongation). */
export function squeezeArabic(word: string): string {
  return word.replace(/([\u0621-\u064A])\1+/g, '$1');
}

const AR_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال', 'و', 'ب', 'ل', 'ف'] as const;
const AR_SUFFIXES = ['ات', 'ين', 'ون', 'ها', 'هم', 'كم', 'نا', 'ه', 'ي'] as const;

/** Candidate stems of an already-normalized Arabic word (the word itself first). */
export function arabicStems(word: string): string[] {
  const out = [word];
  const seen = new Set(out);
  const push = (w: string) => {
    if (w.length >= 3 && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  };
  for (const p of AR_PREFIXES) {
    const minRest = p.length === 1 ? 4 : 3;
    if (word.startsWith(p) && word.length - p.length >= minRest) {
      const rest = word.slice(p.length);
      push(rest);
      if (rest.startsWith('ال') && rest.length - 2 >= 3) push(rest.slice(2));
    }
  }
  for (const s of AR_SUFFIXES) {
    for (const base of [...out]) {
      if (base.endsWith(s) && base.length - s.length >= 3) push(base.slice(0, -s.length));
    }
  }
  return out;
}

/**
 * Canonical grouping key of a word: normalized, Arabic light-stemmed (prefix ال/و/ب/ل/ف and
 * common suffixes removed when ≥ 3 letters remain), English plural/'s folded.
 */
export function stemWord(word: string): string {
  const w = normalizeWord(word);
  if (hasArabic(w)) {
    const stems = arabicStems(squeezeArabic(w));
    // Shortest stem ≥ 3 letters that still shares the root start: prefer the one after the
    // definite article / conjunction, then suffix-free.
    return stems[stems.length - 1] ?? w;
  }
  let s = w.replace(/'s$/, '');
  if (s.length > 4 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.length > 4 && /(ches|shes|sses|xes)$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}

export type Token = {
  /** As written (letters/digits only, hashtag marker kept). */
  raw: string;
  /** normalizeWord(raw). */
  norm: string;
  /** stemWord(raw). */
  stem: string;
  hashtag: boolean;
};

export type Sentence = {
  tokens: Token[];
  /** Index of the comma/semicolon clause each token belongs to. */
  clause: number[];
  /** True when the sentence ends with ? or ؟. */
  question: boolean;
};

const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
const MENTION_RE = /@[\p{L}\p{N}_.]+/gu;

/** Splits text into sentences of tokens (URLs and @mentions removed, hashtags kept as words). */
export function tokenizeText(text: string): Sentence[] {
  const cleaned = (text || '').replace(URL_RE, ' ').replace(MENTION_RE, ' ');
  const parts = cleaned.split(/(?<=[.!?؟…\n]+)/u);
  const out: Sentence[] = [];
  for (const part of parts) {
    const question = /[?؟]\s*$/.test(part.trim());
    const tokens: Token[] = [];
    const clause: number[] = [];
    let ci = 0;
    const re = /([,،;؛:]+)|(#?[\p{L}\p{N}][\p{L}\p{N}_'’]*)/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part))) {
      if (m[1]) {
        ci += 1;
        continue;
      }
      const raw = m[2]!;
      const hashtag = raw.startsWith('#');
      const body = raw.replace(/^#/, '');
      // Hashtags like #delivery_time become several words.
      for (const piece of body.split('_')) {
        if (!piece) continue;
        const norm = normalizeWord(piece);
        if (!norm) continue;
        tokens.push({ raw: piece, norm, stem: stemWord(piece), hashtag });
        clause.push(ci);
      }
    }
    if (tokens.length || question) out.push({ tokens, clause, question });
  }
  return out;
}

/** Stable sha256-free text key for caching: normalized words joined by one space. */
export function textKey(text: string): string {
  return tokenizeText(text)
    .flatMap((s) => s.tokens.map((t) => t.norm))
    .join(' ');
}

/** Removes Arabic diacritics/tatweel but keeps the letters as written (for display). */
export function stripArabicMarks(text: string): string {
  return text.replace(AR_MARKS, '');
}

const QUESTION_LEAD = new Set(
  [
    'هل',
    'كم',
    'كيف',
    'وين',
    'فين',
    'اين',
    'ليش',
    'لماذا',
    'متي',
    'شو',
    'ايش',
    'ماذا',
    'بكم',
    'بكام',
    'قديش',
    'شنو',
    'شلون',
    'وش',
    'ليه',
    'ازاي',
    'امتي',
    'how',
    'what',
    'where',
    'when',
    'why',
    'which',
    'whats',
    "what's",
    'anyone',
    'does',
    'do',
    'can',
    'could',
    'is',
    'are',
  ].map(normalizeWord),
);
const WH_ONLY = new Set(['how', 'what', 'where', 'when', 'why', 'which', 'whats', "what's"]);

/**
 * Question sentences of a text (original wording, URLs/@mentions removed, ≤ 200 chars). A sentence
 * counts when it ends with ? / ؟, or (without a mark) starts with an Arabic question word or an
 * English wh-word and has at least 3 words.
 */
export function questionSentences(text: string): string[] {
  const cleaned = (text || '').replace(URL_RE, ' ').replace(MENTION_RE, ' ');
  const out: string[] = [];
  for (const part of cleaned.split(/(?<=[.!?؟…\n]+)/u)) {
    const sentence = part.replace(/\s+/g, ' ').trim();
    if (sentence.length < 6) continue;
    const words = sentence.match(/[\p{L}\p{N}][\p{L}\p{N}_'’]*/gu) ?? [];
    if (words.length < 2) continue;
    const marked = /[?؟]\s*$/.test(sentence);
    const lead = normalizeWord(words[0]!);
    const unmarked =
      words.length >= 3 && QUESTION_LEAD.has(lead) && (hasArabic(sentence) || WH_ONLY.has(lead));
    if (marked || unmarked)
      out.push(sentence.length > 200 ? sentence.slice(0, 199) + '…' : sentence);
  }
  return out;
}
