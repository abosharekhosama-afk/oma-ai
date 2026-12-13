/**
 * Lexicon sentiment for listening mentions and inbox messages.
 *
 * Arabic (MSA + Levantine / Gulf / Egyptian) and English, with negation ("مش حلو", "not good",
 * "ما عجبني"), intensifiers/diminishers, emojis, simple sarcasm cues and Arabic normalization.
 * Returns a signed score (−1…1), a confidence (0…1) and the signals behind it; low-confidence
 * results are the ones worth sending to an AI classifier (needsAiSentiment).
 * Pure, deterministic, no IO.
 */
import {
  BOOSTERS,
  COMPLAINT_TERMS,
  CONTRAST,
  DIMINISHERS,
  EMOJI_WEIGHTS,
  FIXED_PHRASES,
  NEGATORS,
  POLAR_GROUPS,
  SARCASM_EMOJI,
  SARCASM_PHRASES,
} from './sentiment-lexicon';
import { arabicStems, hasArabic, normalizeWord, squeezeArabic, tokenizeText } from './text';

export type SentimentLabel = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';

export type SentimentResult = {
  label: SentimentLabel;
  /** −1 (very negative) … +1 (very positive). */
  score: number;
  /** 0…1: how much to trust the label. */
  confidence: number;
  /** Short explanations, e.g. "neg:حلو", "emoji:😍", "sarcasm". */
  signals: string[];
  flags: { negated: boolean; mixed: boolean; sarcasm: boolean; question: boolean; empty: boolean };
};

/** Labels below this confidence are sent to the AI classifier (when configured). */
export const SENTIMENT_AI_MIN_CONFIDENCE = 0.5;
const LABEL_THRESHOLD = 0.2;
const SCORE_K = 2.5;
const NEGATION_SCOPE = 3;

const normPhrase = (p: string) => p.split(/\s+/).map(normalizeWord).filter(Boolean).join(' ');

type Compiled = {
  polar: Map<string, number>;
  /** Phrases (≥ 2 words) by first word → [{words, weight, fixed}]. */
  phrases: Map<string, Array<{ words: string[]; weight: number; fixed: boolean }>>;
  negators: Set<string>;
  contrast: Set<string>;
  boosters: Set<string>;
  diminishers: Set<string>;
  sarcasm: string[];
  complaint: Set<string>;
};

function compile(): Compiled {
  const polar = new Map<string, number>();
  const phrases: Compiled['phrases'] = new Map();
  const fixedSet = new Set(FIXED_PHRASES.map(normPhrase));
  for (const group of POLAR_GROUPS) {
    for (const entry of group.words) {
      const phrase = normPhrase(entry);
      if (!phrase) continue;
      const words = phrase.split(' ');
      if (words.length === 1) {
        if (!polar.has(phrase)) polar.set(phrase, group.weight);
      } else {
        const list = phrases.get(words[0]!) ?? [];
        if (!list.some((p) => p.words.join(' ') === phrase)) {
          list.push({ words, weight: group.weight, fixed: fixedSet.has(phrase) });
          phrases.set(words[0]!, list);
        }
      }
    }
  }
  for (const list of phrases.values()) list.sort((a, b) => b.words.length - a.words.length);
  const single = (arr: string[]) =>
    new Set(arr.map(normPhrase).filter((x) => x && !x.includes(' ')));
  return {
    polar,
    phrases,
    negators: single(NEGATORS),
    contrast: single(CONTRAST),
    boosters: single(BOOSTERS),
    diminishers: single(DIMINISHERS),
    sarcasm: SARCASM_PHRASES.map(normPhrase).filter((p) => p && p !== '/s'),
    complaint: new Set(COMPLAINT_TERMS.map(normPhrase).filter(Boolean)),
  };
}

let compiled: Compiled | null = null;
const lex = () => (compiled ??= compile());

/** Looks a normalized word up, trying Arabic stems and de-elongated forms. */
function polarOf(word: string, c: Compiled): { weight: number; via: string } | null {
  const direct = c.polar.get(word);
  if (direct !== undefined) return { weight: direct, via: word };
  if (hasArabic(word)) {
    for (const cand of [
      squeezeArabic(word),
      ...arabicStems(word),
      ...arabicStems(squeezeArabic(word)),
    ]) {
      const w = c.polar.get(cand);
      if (w !== undefined) return { weight: w, via: cand };
    }
  } else if (word.endsWith("n't")) {
    return null;
  }
  return null;
}

/** Arabic attached negation: ماعجبني, معجبنيش, ماحبيتها → [negated, base word]. */
function attachedNegation(word: string, c: Compiled): { base: string; weight: number } | null {
  if (!hasArabic(word) || word.length < 5) return null;
  const candidates: string[] = [];
  if (word.startsWith('ما')) candidates.push(word.slice(2));
  if (word.startsWith('م') && word.endsWith('ش') && word.length >= 6)
    candidates.push(word.slice(1, -1));
  if (word.startsWith('ما') && word.endsWith('ش') && word.length >= 7)
    candidates.push(word.slice(2, -1));
  for (const base of candidates) {
    const hit = polarOf(base, c);
    if (hit) return { base, weight: hit.weight };
  }
  return null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

function emojiSignals(text: string): { total: number; items: string[]; sarcasm: boolean } {
  let total = 0;
  const items: string[] = [];
  const stripped = text.replace(/\uFE0F/g, '');
  for (const ch of stripped) {
    const w = EMOJI_WEIGHTS[ch];
    if (w !== undefined) {
      total += w;
      items.push(ch);
    }
  }
  return { total, items, sarcasm: SARCASM_EMOJI.some((e) => stripped.includes(e)) };
}

/** Full analysis of one mention. */
export function analyzeSentiment(text: string): SentimentResult {
  const raw = (text || '').trim();
  const empty: SentimentResult = {
    label: 'NEUTRAL',
    score: 0,
    confidence: 0.9,
    signals: [],
    flags: { negated: false, mixed: false, sarcasm: false, question: false, empty: true },
  };
  if (!raw) return empty;
  const c = lex();
  const sentences = tokenizeText(raw);
  const signals: string[] = [];
  let pos = 0;
  let neg = 0;
  let negatedAny = false;
  let tokenCount = 0;
  const question = sentences.some((s) => s.question);

  for (const sentence of sentences) {
    const toks = sentence.tokens;
    tokenCount += toks.length;
    let negationLeft = 0;
    let negationClause = -1;
    let seenContrast = false;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!;
      const clause = sentence.clause[i]!;
      if (negationLeft > 0 && clause !== negationClause) negationLeft = 0;
      if (c.contrast.has(t.norm)) {
        negationLeft = 0;
        seenContrast = true;
        continue;
      }
      const contrastFactor = seenContrast ? 1.25 : 1;
      // booster/diminisher adjacent to this token (before or after)
      const factorAround = (idx: number) => {
        let f = 1;
        for (const j of [idx - 1, idx + 1]) {
          const n = toks[j];
          if (!n) continue;
          if (c.boosters.has(n.norm)) f = Math.max(f, 1.5);
          else if (c.diminishers.has(n.norm)) f = Math.min(f, 0.6);
        }
        return f;
      };
      const apply = (
        weight: number,
        label: string,
        span: number,
        fixed: boolean,
        factorAt: number,
      ) => {
        let v = weight * factorAround(factorAt) * contrastFactor;
        const negated = negationLeft > 0 && !fixed;
        if (negated) {
          v = v > 0 ? -0.8 * v : -0.4 * v;
          negatedAny = true;
        }
        if (v > 0) pos += v;
        else neg += -v;
        signals.push((negated ? 'not:' : v > 0 ? 'pos:' : 'neg:') + label);
        if (negationLeft > 0) negationLeft = Math.max(0, negationLeft - span);
      };

      // Phrases first (longest match).
      const candidates = c.phrases.get(t.norm);
      let consumed = 0;
      if (candidates) {
        for (const p of candidates) {
          if (p.words.every((w, k) => toks[i + k]?.norm === w)) {
            apply(p.weight, p.words.join(' '), p.words.length, p.fixed, i);
            consumed = p.words.length;
            break;
          }
        }
      }
      if (consumed) {
        i += consumed - 1;
        continue;
      }
      if (c.negators.has(t.norm)) {
        negationLeft = NEGATION_SCOPE;
        negationClause = clause;
        continue;
      }
      if (c.boosters.has(t.norm) || c.diminishers.has(t.norm)) {
        if (negationLeft > 0) negationLeft -= 1;
        continue;
      }
      const hit = polarOf(t.norm, c);
      if (hit) {
        apply(hit.weight, hit.via, 1, false, i);
        continue;
      }
      const att = attachedNegation(t.norm, c);
      if (att) {
        const save = negationLeft;
        negationLeft = 1;
        negationClause = clause;
        apply(att.weight, t.norm, 1, false, i);
        negationLeft = save;
        continue;
      }
      if (negationLeft > 0) negationLeft -= 1;
    }
  }

  const emoji = emojiSignals(raw);
  if (emoji.total > 0) pos += emoji.total;
  else if (emoji.total < 0) neg += -emoji.total;
  for (const e of emoji.items.slice(0, 5)) signals.push('emoji:' + e);

  const normalizedFull = sentences.flatMap((s) => s.tokens.map((t) => t.norm)).join(' ');
  const sarcasticText =
    /(^|\s)\/s(\s|$)/.test(raw) || c.sarcasm.some((p) => normalizedFull.includes(p));
  const sarcasm = sarcasticText || emoji.sarcasm;

  let net = pos - neg;
  if (sarcasm) {
    signals.push('sarcasm');
    // Praise + a sarcasm cue reads as criticism; with nothing else it is a mild negative.
    net = pos > 0 ? -0.6 * pos - neg : net - 1;
  }
  const score = round2(clamp(net / (Math.abs(net) + SCORE_K), -1, 1));
  const mass = pos + neg;
  const conflict = mass > 0 ? Math.min(pos, neg) / Math.max(pos, neg, 0.001) : 0;
  const mixed = pos > 0 && neg > 0 && conflict >= 0.4;

  let label: SentimentLabel =
    score >= LABEL_THRESHOLD ? 'POSITIVE' : score <= -LABEL_THRESHOLD ? 'NEGATIVE' : 'NEUTRAL';
  if (mixed && Math.abs(score) < 0.35) label = 'NEUTRAL';

  let confidence: number;
  if (mass === 0 && !sarcasm) {
    // Nothing recognised: short texts, questions and link-only posts are plausibly neutral;
    // a longer unrecognised text is genuinely unclear.
    confidence = question || tokenCount < 3 ? 0.62 : 0.45;
  } else {
    confidence = 0.45 + 0.55 * Math.abs(score);
    if (mixed) confidence *= 1 - 0.6 * conflict;
    if (negatedAny) confidence *= 0.9;
    if (sarcasm) confidence = Math.min(confidence, 0.4);
    if (label === 'NEUTRAL') confidence = Math.min(confidence, 0.5);
    if (tokenCount > 40 && Math.abs(score) < 0.5) confidence *= 0.8;
  }
  return {
    label,
    score,
    confidence: round2(clamp(confidence, 0.05, 0.97)),
    signals: signals.slice(0, 12),
    flags: { negated: negatedAny, mixed, sarcasm, question, empty: false },
  };
}

/** Just the label (drop-in for the old regex classifiers). */
export function classifySentimentText(text: string): SentimentLabel {
  return analyzeSentiment(text).label;
}

/** True when the lexicon result is too unsure to trust (candidate for the AI classifier). */
export function needsAiSentiment(
  result: Pick<SentimentResult, 'confidence' | 'flags'>,
  minConfidence: number = SENTIMENT_AI_MIN_CONFIDENCE,
): boolean {
  return !result.flags.empty && result.confidence < minConfidence;
}

/** Whether the text carries a complaint marker (used by topic clustering). */
export function hasComplaintTerm(text: string): boolean {
  const c = lex();
  const words = tokenizeText(text).flatMap((s) => s.tokens.map((t) => t.norm));
  const joined = ' ' + words.join(' ') + ' ';
  for (const term of c.complaint) if (joined.includes(' ' + term + ' ')) return true;
  return false;
}
