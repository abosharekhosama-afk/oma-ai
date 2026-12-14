import { describe, expect, it } from 'vitest';
import {
  classifyCta,
  classifyHook,
  openingHook,
  parseAiHookAnswer,
  tagPostText,
  type CtaType,
  type HookType,
} from './hook-cta';

const hooks: Array<[string, HookType]> = [
  // English
  ['Struggling with dry skin every winter? Here is what helped.', 'PROBLEM'],
  ['Do you drink enough water?', 'QUESTION'],
  ['Why do cats purr?', 'QUESTION'],
  ['How to pick the right running shoes in 3 steps', 'HOW_TO'],
  ['5 tips to organise your wardrobe', 'HOW_TO'],
  ['70% of people forget their password within a month.', 'STATISTIC'],
  ['9 out of 10 dentists agree', 'STATISTIC'],
  ['Get 30% off everything this weekend only!', 'OFFER'],
  ['Free shipping on all orders today', 'OFFER'],
  ['Loved by 10,000 customers across the Gulf', 'SOCIAL_PROOF'],
  ['Our best-seller is back in stock', 'SOCIAL_PROOF'],
  ['Introducing the new summer collection', 'ANNOUNCEMENT'],
  ['Just dropped: our first handmade candle', 'ANNOUNCEMENT'],
  ['Last year I almost quit. Then something changed.', 'STORY'],
  ['I remember the day we opened our first shop.', 'STORY'],
  ['This is the only moisturiser you will ever need.', 'BOLD_CLAIM'],
  ['Nobody tells you this about coffee.', 'BOLD_CLAIM'],
  // Arabic
  ['هل تعاني من جفاف البشرة في الشتاء؟', 'PROBLEM'],
  ['هل تعلم كم كوب ماء تحتاج يوميا؟', 'QUESTION'],
  ['كيف تختار العطر المناسب لك؟', 'HOW_TO'],
  ['خطوات بسيطة لترتيب المطبخ', 'HOW_TO'],
  ['٧٠٪ من الناس ينسون كلمة المرور', 'STATISTIC'],
  ['خصم 30% على كل المنتجات هذا الأسبوع', 'OFFER'],
  ['عرض خاص: توصيل مجاني لكل الطلبات', 'OFFER'],
  ['أكثر من ١٠٠٠٠ عميل يثقون بنا', 'SOCIAL_PROOF'],
  ['الأكثر مبيعاً عاد من جديد', 'SOCIAL_PROOF'],
  ['وصل الآن: مجموعة الصيف الجديدة', 'ANNOUNCEMENT'],
  ['نعلن عن إطلاق متجرنا الجديد', 'ANNOUNCEMENT'],
  ['قبل سنتين كنت أبدأ مشروعي من غرفتي', 'STORY'],
  ['أفضل قهوة ستتذوقها في حياتك', 'BOLD_CLAIM'],
];

describe('classifyHook', () => {
  it.each(hooks)('%s → %s', (text, expected) => {
    expect(classifyHook(text).type).toBe(expected);
  });
  it('is OTHER / low for plain statements and empty text', () => {
    expect(classifyHook('Good morning from the team.').type).toBe('OTHER');
    expect(classifyHook('Good morning from the team.').confidence).toBe('low');
    expect(classifyHook('صباح الخير من فريقنا').type).toBe('OTHER');
    expect(classifyHook('').type).toBe('OTHER');
    expect(classifyHook(null).type).toBe('OTHER');
  });
  it('uses only the opening line, ignoring hashtag-only and emoji-only lines', () => {
    const text = '🔥🔥\n\nWhy do cats purr?\nBecause they love you. Shop now.';
    expect(classifyHook(text).type).toBe('QUESTION');
    expect(openingHook(text)).toBe('Why do cats purr?');
    // an offer further down does not change the hook
    expect(classifyHook('Why do cats purr?\n50% off today').type).toBe('QUESTION');
  });
  it('spelling variants of Arabic words hit the same rule', () => {
    expect(classifyHook('اشتري الان واحصل علي خصم').type).toBe('OFFER');
    expect(classifyHook('هل تعانى من الصداع؟').type).toBe('PROBLEM');
  });
});

const ctas: Array<[string, CtaType]> = [
  ['Great shoes.\nShop now and get yours today!', 'BUY'],
  ['Handmade candles.\nDM us to order a custom scent.', 'DM'],
  ['Which colour do you prefer?\nTell us in the comments!', 'COMMENT'],
  ['5 tips for a tidy desk.\nSave this post for later.', 'SAVE_SHARE'],
  ['Our new guide is live.\nLink in bio to read more.', 'LINK'],
  ['New menu.\nVisit https://example.com/menu', 'LINK'],
  ['اطلبها الآن قبل نفاد الكمية', 'BUY'],
  ['منتجات طبيعية.\nراسلنا على الواتساب للطلب', 'DM'],
  ['شاركنا رأيك في التعليقات', 'COMMENT'],
  ['احفظ المنشور وشاركه مع صديق', 'SAVE_SHARE'],
  ['الرابط في البايو', 'LINK'],
];
describe('classifyCta', () => {
  it.each(ctas)('%s → %s', (text, expected) => {
    expect(classifyCta(text).type).toBe(expected);
  });
  it('no call to action', () => {
    expect(classifyCta('A calm morning at the studio.').type).toBe('NONE');
    expect(classifyCta('').type).toBe('NONE');
    expect(classifyCta('#coffee #morning').type).toBe('NONE');
  });
  it('the ending counts more than the middle', () => {
    const long =
      'Order notes are open.\nWe love slow mornings.\nOur roastery story.\nThe beans.\nThe farm.\nThanks for being here.';
    expect(classifyCta(long).type).toBe('NONE');
  });
});

describe('tagPostText', () => {
  it('tags a bilingual post and prefers the clearer caption', () => {
    const t = tagPostText({
      captionEn: 'Fresh coffee, every day.',
      captionAr: 'هل تبحث عن أفضل قهوة؟ اطلبها الآن',
    });
    expect(t.hookType).not.toBe('OTHER');
    expect(t.ctaType).toBe('BUY');
    expect(t.unclear).toBe(false);
  });
  it('flags unclear posts for the optional AI step', () => {
    const t = tagPostText({ captionEn: 'Good morning from the team.' });
    expect(t).toMatchObject({ hookType: 'OTHER', ctaType: 'NONE', unclear: true });
    expect(tagPostText({})).toMatchObject({ hookType: 'OTHER', unclear: true, language: null });
  });
});

describe('parseAiHookAnswer', () => {
  it('accepts valid answers only', () => {
    expect(parseAiHookAnswer({ hook_type: 'question', cta_type: 'dm' })).toEqual({
      hookType: 'QUESTION',
      ctaType: 'DM',
    });
    expect(parseAiHookAnswer({ hook_type: 'NOPE' })).toBeNull();
    expect(parseAiHookAnswer(null)).toBeNull();
    expect(parseAiHookAnswer({ hook_type: 'STORY', cta_type: 'x' })).toEqual({ hookType: 'STORY' });
  });
});
