/**
 * Content phase 3 — hook and CTA tagging (pure, deterministic, Arabic + English).
 *
 * Every post gets an opening *hook type* (how the first line grabs attention) and a *CTA type*
 * (what the post asks the reader to do). Rules score the text; when nothing matches clearly the
 * hook is OTHER with low confidence, which is the only case a background job may send to AI.
 *
 * No IO. Matching runs on normalized text (diacritics/tatweel removed, alef/yaa/taa-marbuta
 * folded, Arabic-Indic digits → ASCII) so spelling variants hit the same rule.
 */
import { normalizeWord } from '../listening/text';

export const HOOK_TYPES = [
  'QUESTION',
  'STATISTIC',
  'BOLD_CLAIM',
  'PROBLEM',
  'STORY',
  'OFFER',
  'HOW_TO',
  'SOCIAL_PROOF',
  'ANNOUNCEMENT',
  'OTHER',
] as const;
export type HookType = (typeof HOOK_TYPES)[number];

export const CTA_TYPES = ['BUY', 'DM', 'COMMENT', 'SAVE_SHARE', 'LINK', 'NONE'] as const;
export type CtaType = (typeof CTA_TYPES)[number];

export type TagSource = 'RULE' | 'AI' | 'MANUAL';

export function isHookType(v: unknown): v is HookType {
  return typeof v === 'string' && (HOOK_TYPES as readonly string[]).includes(v);
}
export function isCtaType(v: unknown): v is CtaType {
  return typeof v === 'string' && (CTA_TYPES as readonly string[]).includes(v);
}

export const HOOK_LABELS: Record<HookType, { en: string; ar: string }> = {
  QUESTION: { en: 'Question', ar: 'سؤال' },
  STATISTIC: { en: 'Statistic / number', ar: 'رقم / إحصائية' },
  BOLD_CLAIM: { en: 'Bold claim', ar: 'ادّعاء جريء' },
  PROBLEM: { en: 'Problem / pain', ar: 'مشكلة / ألم' },
  STORY: { en: 'Story', ar: 'قصة' },
  OFFER: { en: 'Offer / discount', ar: 'عرض / خصم' },
  HOW_TO: { en: 'How-to', ar: 'كيف / خطوات' },
  SOCIAL_PROOF: { en: 'Social proof', ar: 'إثبات اجتماعي' },
  ANNOUNCEMENT: { en: 'Announcement', ar: 'إعلان / جديد' },
  OTHER: { en: 'Other', ar: 'أخرى' },
};

export const CTA_LABELS: Record<CtaType, { en: string; ar: string }> = {
  BUY: { en: 'Buy / shop', ar: 'شراء / تسوّق' },
  DM: { en: 'DM / message', ar: 'رسالة خاصة' },
  COMMENT: { en: 'Comment', ar: 'تعليق' },
  SAVE_SHARE: { en: 'Save / share', ar: 'حفظ / مشاركة' },
  LINK: { en: 'Link / visit', ar: 'رابط / زيارة' },
  NONE: { en: 'No CTA', ar: 'بدون دعوة' },
};

/** Short imperative for prompts ("use a question hook"). */
export const HOOK_PROMPT_PHRASE: Record<HookType, string> = {
  QUESTION: 'a question hook',
  STATISTIC: 'a statistic / number hook',
  BOLD_CLAIM: 'a bold-claim hook',
  PROBLEM: 'a problem / pain-point hook',
  STORY: 'a short-story hook',
  OFFER: 'an offer / discount hook',
  HOW_TO: 'a how-to hook',
  SOCIAL_PROOF: 'a social-proof hook',
  ANNOUNCEMENT: 'an announcement hook',
  OTHER: 'a plain opening',
};
export const CTA_PROMPT_PHRASE: Record<CtaType, string> = {
  BUY: 'a buy / shop call to action',
  DM: 'a direct-message call to action',
  COMMENT: 'a comment call to action',
  SAVE_SHARE: 'a save / share call to action',
  LINK: 'a link / visit call to action',
  NONE: 'no call to action',
};

/* ───────────────────────────── pattern helpers ───────────────────────────── */

const norm = (s: string) => normalizeWord(s).replace(/٪/g, '%');
const NOT_LETTER_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_LETTER_AFTER = '(?![\\p{L}\\p{N}])';

/** Arabic stem(s) with optional one-letter / "ال" prefixes and common suffixes. */
function ar(...stems: string[]): RegExp {
  const body = stems.map((s) => norm(s)).join('|');
  return new RegExp(
    NOT_LETTER_BEFORE +
      '(?:[وفبلك]?ال|[وفبلك])?(?:' +
      body +
      ')(?:ه|ها|هم|هن|كم|ك|نا|ات|ين|ون|ان)?' +
      NOT_LETTER_AFTER,
    'u',
  );
}
/** Exact Arabic phrases (already spaced), prefix tolerant on the first word only. */
function arPhrase(...phrases: string[]): RegExp {
  const body = phrases.map((s) => norm(s)).join('|');
  return new RegExp(NOT_LETTER_BEFORE + '(?:[وفبلك])?(?:' + body + ')' + NOT_LETTER_AFTER, 'u');
}
function en(...words: string[]): RegExp {
  return new RegExp(NOT_LETTER_BEFORE + '(?:' + words.join('|') + ')' + NOT_LETTER_AFTER, 'iu');
}

type Rule = { re: RegExp; w: number };
const R = (re: RegExp, w = 1): Rule => ({ re, w });

/* ───────────────────────────── hook rules ───────────────────────────── */

const HOOK_RULES: Record<Exclude<HookType, 'OTHER'>, Rule[]> = {
  OFFER: [
    R(
      en(
        '\\d+\\s?%\\s?off',
        'save\\s+\\d+\\s?%',
        'sale',
        'discount',
        'coupon',
        'promo(?:\\s+code)?',
        'bogo',
        'free\\s+shipping',
        'deal(?:s)?',
        'limited[- ]time',
        'flash\\s+sale',
        'buy\\s+\\d+\\s+get\\s+\\d+',
      ),
      2,
    ),
    R(
      ar(
        'خصم',
        'خصومات',
        'تخفيض',
        'تخفيضات',
        'عرض',
        'عروض',
        'اوفر',
        'كوبون',
        'كود',
        'تنزيلات',
        'سيل',
        'وفر',
        'بلاش',
      ),
      2,
    ),
    R(
      arPhrase(
        'توصيل مجاني',
        'شحن مجاني',
        'اشتري \\d+ و?احصل',
        'لفترة محدودة',
        'لمدة محدودة',
        'بس اليوم',
        'فقط اليوم',
      ),
      2,
    ),
    R(/\d+\s?%\s?(?:off|خصم)|(?:خصم|off)\s?\d+\s?%/iu, 2),
  ],
  HOW_TO: [
    R(
      en(
        'how\\s+to',
        'step[- ]by[- ]step',
        'guide',
        'tutorial',
        'tips?',
        'ways?\\s+to',
        'steps?\\s+to',
        'checklist',
        'learn\\s+how',
      ),
      2,
    ),
    R(/^\s*\d+\s+(?:tips|ways|steps|things|reasons|mistakes|ideas)\b/iu, 2),
    R(ar('طريقه', 'طرق', 'خطوات', 'دليل', 'نصايح', 'نصائح', 'نصيحه', 'ازاي'), 2),
    R(/(?<![\p{L}\p{N}])كيف\s+(?:ت|ن|ي|ا)[\p{L}]+/u, 2),
    R(/(?<![\p{L}\p{N}])كيف\s+(?:اختار|اختاري|تختار|تختاري|تستخدم|تستخدمي)/u, 2),
  ],
  PROBLEM: [
    R(
      en(
        'tired\\s+of',
        'sick\\s+of',
        'struggling',
        'struggle',
        'frustrat\\w*',
        'problem',
        'pain\\s+point',
        'stop\\s+\\w+ing',
        'mistakes?',
        'hate\\s+it\\s+when',
        'ever\\s+felt',
        'worried',
        'suffer\\w*',
        "can'?t\\s+\\w+",
        'no\\s+more',
      ),
      2,
    ),
    R(
      ar(
        'مشكله',
        'مشاكل',
        'تعاني',
        'تعبت',
        'زهقت',
        'اخطاء',
        'خطا',
        'قلق',
        'معاناه',
        'يزعج',
        'ازعاج',
        'ضجرت',
        'مللت',
      ),
      2,
    ),
    R(arPhrase('هل تعاني', 'مش قادر', 'لا تقع', 'لا تدع', 'كفايه', 'بدون'), 1),
  ],
  STORY: [
    R(
      en(
        'once\\s+upon',
        'i\\s+remember',
        'story',
        'years?\\s+ago',
        'last\\s+(?:year|week|summer|winter)',
        'yesterday',
        'when\\s+i\\s+\\w+',
        'when\\s+we\\s+\\w+',
        'it\\s+all\\s+started',
        'we\\s+started',
        'my\\s+first',
      ),
      2,
    ),
    R(ar('قصه', 'حكايه', 'ذكريات', 'اتذكر', 'تذكر'), 2),
    R(
      arPhrase(
        'ذات يوم',
        'في يوم',
        'قبل سنوات',
        'قبل سنه',
        'امس',
        'عندما بدانا',
        'بدات القصه',
        'كنت',
        'كنا',
        'اول مره',
      ),
      2,
    ),
  ],
  SOCIAL_PROOF: [
    R(
      en(
        'customers?',
        'reviews?',
        'rated',
        'loved\\s+by',
        'trusted\\s+by',
        'best[- ]?sell\\w*',
        '5[- ]?stars?',
        'testimonials?',
        'join\\s+\\d[\\d,.k+]*',
        'thousands\\s+of',
        'bestseller',
        'top[- ]rated',
        'everyone(?:\\s+is)?\\s+talking',
        'sold\\s+out',
      ),
      2,
    ),
    R(
      ar(
        'عملاء',
        'عميل',
        'عملايه',
        'تقييم',
        'تقييمات',
        'اراء',
        'اراء',
        'اكثر مبيعا',
        'الاكثر مبيعا',
        'موثوق',
        'يثقون',
        'يحبون',
        'آلاف',
        'الاف',
        'مليون',
        'نفدت',
      ),
      2,
    ),
    R(/[⭐★]{1,}|5\/5/u, 2),
    R(arPhrase('اكثر مبيعا', 'الاكثر طلبا', 'الاكثر مبيعا'), 2),
  ],
  ANNOUNCEMENT: [
    R(
      en(
        'introducing',
        'new\\s+arrival',
        'new(?:\\s+in)?',
        'now\\s+available',
        'just\\s+dropped',
        'launch\\w*',
        'finally',
        'meet\\s+the',
        'coming\\s+soon',
        'available\\s+now',
        'out\\s+now',
        'drop(?:ping)?',
      ),
      2,
    ),
    R(
      ar(
        'جديد',
        'جديده',
        'وصل',
        'وصلت',
        'اطلاق',
        'نعلن',
        'نطلق',
        'قريبا',
        'حصريا',
        'حصري',
        'اخيرا',
      ),
      2,
    ),
    R(arPhrase('متوفر الان', 'متاح الان', 'تعرفوا على', 'نقدم لكم', 'يسعدنا ان نعلن'), 2),
  ],
  BOLD_CLAIM: [
    R(
      en(
        'best',
        '#1',
        'number\\s+one',
        'never',
        'always',
        'only',
        'secret',
        'nobody',
        'no\\s+one',
        'everything\\s+you',
        'game[- ]?changer',
        'revolution\\w*',
        'guarantee\\w*',
        'ultimate',
        'perfect',
        'unbeatable',
        'forget\\s+everything',
        'the\\s+truth',
        'myth',
        'wrong',
      ),
      1,
    ),
    R(
      ar(
        'افضل',
        'اقوي',
        'اقوى',
        'الاقوي',
        'سر',
        'اسرار',
        'الوحيد',
        'ثوره',
        'مضمون',
        'ضمان',
        'مستحيل',
        'خرافه',
        'حقيقه',
        'ابدا',
        'دائما',
        'لن',
      ),
      1,
    ),
    R(arPhrase('لا احد', 'ما في احسن', 'انسي كل', 'انس كل', 'اول مره في'), 1),
  ],
  STATISTIC: [
    R(/\d+(?:[.,]\d+)?\s?%/u, 2),
    R(/(?<![\p{L}\p{N}])\d+\s+(?:out\s+of|of\s+every|in\s+\d+)\s+\d*/iu, 2),
    R(arPhrase('من كل \\d+', '\\d+ من \\d+'), 2),
    R(/(?<![\p{L}\p{N}.,])\d{1,3}(?:[,.]\d{3})+(?![\p{L}\p{N}])/u, 1),
    R(/(?<![\p{L}\p{N}])\d{3,}\+?(?![\p{L}\p{N}])/u, 1),
    R(
      en(
        'studies\\s+show',
        'research\\s+shows',
        'according\\s+to',
        'survey',
        'statistics?',
        'on\\s+average',
      ),
      2,
    ),
    R(ar('دراسه', 'دراسات', 'احصائيه', 'احصائيات', 'استطلاع', 'بحسب', 'وفقا ل', 'حسب'), 2),
  ],
  QUESTION: [
    R(/[?؟]/u, 3),
    R(
      en(
        'what',
        'why',
        'when',
        'where',
        'who',
        'which',
        'do\\s+you',
        'did\\s+you',
        'have\\s+you',
        'are\\s+you',
        'is\\s+it',
        'can\\s+you',
        'would\\s+you',
        'ever\\s+wondered',
        'want\\s+to',
        'ready\\s+to',
      ),
      1,
    ),
    R(
      ar(
        'هل',
        'ماذا',
        'لماذا',
        'ليش',
        'لشو',
        'متي',
        'اين',
        'وين',
        'فين',
        'كم',
        'ايش',
        'شو',
        'شنو',
        'اتساءل',
      ),
      1,
    ),
  ],
};

/** Tie-break order (more specific hooks first). */
const HOOK_PRIORITY: Array<Exclude<HookType, 'OTHER'>> = [
  'OFFER',
  'HOW_TO',
  'PROBLEM',
  'SOCIAL_PROOF',
  'STORY',
  'ANNOUNCEMENT',
  'STATISTIC',
  'BOLD_CLAIM',
  'QUESTION',
];

export type HookConfidence = 'high' | 'medium' | 'low';

export type HookResult = {
  type: HookType;
  confidence: HookConfidence;
  /** The opening line the decision was made on. */
  hook: string;
  scores: Partial<Record<HookType, number>>;
};

const clean = (t: string) =>
  t
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The opening hook: first non-empty line, first sentence of it (max ~140 chars). */
export function openingHook(caption: string, max = 140): string {
  const firstLine = String(caption ?? '')
    .split(/\r?\n/)
    .map((l) => clean(l))
    .find((l) => l && !/^[#@\p{Extended_Pictographic}\s]+$/u.test(l));
  const line = firstLine ?? '';
  const sentence = line.match(/^.+?[.!?؟](?=\s|$)/u)?.[0] ?? line;
  return sentence.length > max ? sentence.slice(0, max).trimEnd() : sentence;
}

function scoreHook(text: string, hook: Exclude<HookType, 'OTHER'>): number {
  let s = 0;
  for (const rule of HOOK_RULES[hook]) if (rule.re.test(text)) s += rule.w;
  return s;
}

/** Classifies the opening hook of one caption. Empty text → OTHER / low. */
export function classifyHook(caption: string | null | undefined): HookResult {
  const hook = openingHook(String(caption ?? ''));
  if (!hook) return { type: 'OTHER', confidence: 'low', hook: '', scores: {} };
  const text = norm(hook);
  const scores: Partial<Record<HookType, number>> = {};
  for (const type of HOOK_PRIORITY) {
    const s = scoreHook(text, type);
    if (s > 0) scores[type] = s;
  }
  // "How to ...?" and "Do you struggle ...?" are a how-to / problem, not a plain question:
  // a question mark alone (weight 3) must not beat a clear specific hook (weight 2) unless the
  // sentence has no specific hook at all.
  if (scores.QUESTION && Object.keys(scores).length > 1) {
    const specific = Object.entries(scores).filter(([k]) => k !== 'QUESTION');
    const best = Math.max(...specific.map(([, v]) => v as number));
    if (best >= 2) scores.QUESTION = Math.min(scores.QUESTION, best - 0.5);
  }
  let best: HookType = 'OTHER';
  let bestScore = 0;
  for (const type of HOOK_PRIORITY) {
    const s = scores[type] ?? 0;
    if (s > bestScore) {
      best = type;
      bestScore = s;
    }
  }
  if (bestScore <= 0) return { type: 'OTHER', confidence: 'low', hook, scores };
  // Lone weak signals (an isolated "best", a bare 3-digit number) are not trusted.
  const confidence: HookConfidence = bestScore >= 3 ? 'high' : bestScore >= 2 ? 'medium' : 'low';
  return { type: best, confidence, hook, scores };
}

/* ───────────────────────────── CTA rules ───────────────────────────── */

const CTA_RULES: Record<Exclude<CtaType, 'NONE'>, Rule[]> = {
  BUY: [
    R(
      en(
        'shop\\s+(?:now|today|online|the|our|here)',
        'buy\\s+(?:now|today|yours|it|one|here)',
        'order\\s+(?:now|yours|today|online|here)',
        'add\\s+to\\s+cart',
        'get\\s+yours',
        'grab\\s+(?:yours|it|one)',
        'book(?:\\s+now|\\s+your)?',
        'checkout',
        'purchase',
        'pre[- ]?order',
        'claim\\s+(?:yours|your|the)',
      ),
      2,
    ),
    R(
      ar(
        'تسوق',
        'تسوقي',
        'اشتري',
        'اشتر',
        'اطلب',
        'اطلبي',
        'اطلبها',
        'احجز',
        'احجزي',
        'احجزها',
        'اشتريها',
        'خذها',
        'اغتنم',
        'سارع',
      ),
      2,
    ),
    R(
      arPhrase(
        'اطلبها الان',
        'اطلب الان',
        'اشتري الان',
        'تسوق الان',
        'احجز الان',
        'احصل عليها',
        'احصل على',
      ),
      2,
    ),
  ],
  DM: [
    R(
      en(
        'dm\\s+us',
        'dm\\s+me',
        'dm',
        'message\\s+us',
        'send\\s+us\\s+a\\s+message',
        'inbox\\s+us',
        'whats\\s?app',
        'contact\\s+us',
        'text\\s+us',
        'call\\s+us',
        'reach\\s+out',
        'chat\\s+with\\s+us',
      ),
      2,
    ),
    R(
      ar(
        'راسلنا',
        'راسلني',
        'راسل',
        'واتساب',
        'واتس',
        'رساله خاصه',
        'تواصل',
        'تواصلوا',
        'اتصل',
        'اتصلوا',
        'كلمنا',
        'كلمونا',
      ),
      3,
    ),
    R(arPhrase('رساله خاصه', 'ارسل لنا', 'ارسلوا لنا', 'عالخاص', 'على الخاص', 'في الخاص'), 3),
  ],
  COMMENT: [
    R(
      en(
        'comment',
        'tell\\s+us',
        'let\\s+us\\s+know',
        'let\\s+me\\s+know',
        'what\\s+do\\s+you\\s+think',
        'drop\\s+a',
        'tag\\s+(?:a|your|someone|us)',
        'share\\s+your\\s+(?:thoughts|story|favou?rite)',
        'vote',
        'reply',
        'which\\s+one',
      ),
      2,
    ),
    R(
      ar(
        'علق',
        'علقوا',
        'تعليق',
        'التعليقات',
        'شاركنا رايك',
        'اخبرنا',
        'قولوا لنا',
        'قل لنا',
        'منشن',
        'اكتب',
        'اكتبوا',
        'صوت',
        'صوتوا',
        'رايك',
      ),
      2,
    ),
    R(arPhrase('شاركنا رايك', 'في التعليقات', 'اكتب لنا', 'اخبرنا في', 'اي واحد'), 2),
  ],
  SAVE_SHARE: [
    R(
      en(
        'save\\s+(?:this|it|for\\s+later)',
        'bookmark',
        'share(?:\\s+this|\\s+with|\\s+it)?',
        'send\\s+(?:this\\s+)?to\\s+a\\s+friend',
        'repost',
        'forward',
      ),
      2,
    ),
    R(
      ar(
        'احفظ',
        'احفظها',
        'احفظي',
        'شارك',
        'شاركها',
        'شاركوا',
        'ارسلها',
        'ارسله',
        'انشر',
        'انشروا',
        'ريبوست',
      ),
      2,
    ),
    R(arPhrase('احفظ المنشور', 'احفظ البوست', 'ارسلها لصديق', 'ارسلها لصديقك', 'شاركها مع'), 2),
  ],
  LINK: [
    R(/https?:\/\/\S+|www\.\S+/iu, 2),
    R(
      en(
        'link\\s+in\\s+(?:bio|profile|comments?)',
        'learn\\s+more',
        'read\\s+more',
        'visit',
        'discover',
        'explore',
        'check\\s+out',
        'see\\s+more',
        'swipe\\s+up',
        'sign\\s+up',
        'register',
        'subscribe',
        'website',
        'click',
      ),
      2,
    ),
    R(
      ar(
        'الرابط',
        'رابط',
        'زوروا',
        'زر',
        'زورو',
        'اكتشف',
        'اكتشفي',
        'تعرف',
        'تعرفوا',
        'اقرا',
        'اقرأ',
        'سجل',
        'سجلي',
        'اشترك',
        'الموقع',
        'موقعنا',
        'اضغط',
        'انقر',
      ),
      2,
    ),
    R(
      arPhrase(
        'الرابط في البايو',
        'رابط في البايو',
        'في البايو',
        'اقرا المزيد',
        'اعرف المزيد',
        'تعرف على المزيد',
      ),
      2,
    ),
  ],
};

const CTA_PRIORITY: Array<Exclude<CtaType, 'NONE'>> = [
  'BUY',
  'DM',
  'LINK',
  'COMMENT',
  'SAVE_SHARE',
];

export type CtaResult = {
  type: CtaType;
  confidence: HookConfidence;
  scores: Partial<Record<CtaType, number>>;
};

/** Classifies the call to action of a caption (the closing part counts most). */
export function classifyCta(caption: string | null | undefined): CtaResult {
  const raw = String(caption ?? '');
  const lines = raw
    .split(/\r?\n/)
    .map((l) => clean(l))
    .filter((l) => l && !/^(?:[#@][\p{L}\p{N}_]+\s*)+$/u.test(l));
  if (!lines.length) return { type: 'NONE', confidence: 'high', scores: {} };
  // Last third of the lines (at least the last two) is "the ending"; the rest counts half.
  const endStart = Math.max(0, lines.length - Math.max(2, Math.ceil(lines.length / 3)));
  const scores: Partial<Record<CtaType, number>> = {};
  lines.forEach((line, idx) => {
    const text = norm(line);
    const factor = idx >= endStart ? 1 : 0.5;
    for (const type of CTA_PRIORITY) {
      let s = 0;
      for (const rule of CTA_RULES[type]) if (rule.re.test(text)) s += rule.w;
      if (s > 0) scores[type] = (scores[type] ?? 0) + s * factor;
    }
  });
  let best: CtaType = 'NONE';
  let bestScore = 0;
  for (const type of CTA_PRIORITY) {
    const s = scores[type] ?? 0;
    if (s > bestScore) {
      best = type;
      bestScore = s;
    }
  }
  // A single half-weight mention in the middle of a long caption is not a call to action.
  if (bestScore < 2) return { type: 'NONE', confidence: bestScore > 0 ? 'low' : 'high', scores };
  return { type: best, confidence: bestScore >= 3 ? 'high' : 'medium', scores };
}

/* ───────────────────────────── whole post ───────────────────────────── */

export type PostTags = {
  hookType: HookType;
  ctaType: CtaType;
  /** True when the hook could not be decided by rules (the only case AI may be asked). */
  unclear: boolean;
  hook: string;
  /** Which caption language the tags came from. */
  language: 'ar' | 'en' | null;
};

/**
 * Tags a post from its Arabic and English captions. The caption with the clearer hook wins
 * (Arabic first on ties); empty captions give OTHER / NONE and count as unclear.
 */
export function tagPostText(input: {
  captionAr?: string | null;
  captionEn?: string | null;
}): PostTags {
  const candidates = (
    [
      ['ar', input.captionAr],
      ['en', input.captionEn],
    ] as const
  )
    .filter(([, c]) => typeof c === 'string' && c.trim().length > 0)
    .map(([language, caption]) => ({
      language,
      hook: classifyHook(caption),
      cta: classifyCta(caption),
    }));
  if (!candidates.length) {
    return { hookType: 'OTHER', ctaType: 'NONE', unclear: true, hook: '', language: null };
  }
  const rank = (c: (typeof candidates)[number]) =>
    c.hook.type === 'OTHER'
      ? -1
      : c.hook.confidence === 'high'
        ? 3
        : c.hook.confidence === 'medium'
          ? 2
          : 1;
  const best = [...candidates].sort((a, b) => rank(b) - rank(a))[0]!;
  const ctaBest = [...candidates].sort(
    (a, b) => (b.cta.type === 'NONE' ? 0 : 1) - (a.cta.type === 'NONE' ? 0 : 1),
  )[0]!;
  return {
    hookType: best.hook.type,
    ctaType: ctaBest.cta.type,
    unclear: best.hook.type === 'OTHER',
    hook: best.hook.hook,
    language: best.language,
  };
}

/* ─────────────────────── AI answer parsing (unclear cases) ─────────────────────── */

/** Parses the optional AI answer for an unclear hook; anything unexpected → null. */
export function parseAiHookAnswer(raw: unknown): { hookType: HookType; ctaType?: CtaType } | null {
  const o = raw as {
    hook_type?: unknown;
    hookType?: unknown;
    cta_type?: unknown;
    ctaType?: unknown;
  };
  const hook = String(o?.hook_type ?? o?.hookType ?? '')
    .trim()
    .toUpperCase();
  if (!isHookType(hook)) return null;
  const cta = String(o?.cta_type ?? o?.ctaType ?? '')
    .trim()
    .toUpperCase();
  return { hookType: hook, ...(isCtaType(cta) ? { ctaType: cta } : {}) };
}
