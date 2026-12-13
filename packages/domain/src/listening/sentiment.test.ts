import { describe, expect, it } from 'vitest';
import { analyzeSentiment, needsAiSentiment } from './sentiment';

const label = (t: string) => analyzeSentiment(t).label;

describe('analyzeSentiment: English', () => {
  it('classifies plain polarity', () => {
    expect(label('This is excellent, I love it')).toBe('POSITIVE');
    expect(label('Terrible service, worst experience')).toBe('NEGATIVE');
    expect(label('Opening hours are 9 to 5 on weekdays')).toBe('NEUTRAL');
  });
  it('handles negation', () => {
    expect(label('not good at all')).toBe('NEGATIVE');
    expect(label("this isn't great")).toBe('NEGATIVE');
    expect(label('not bad')).toBe('POSITIVE');
    expect(label('never disappointed me')).not.toBe('NEGATIVE');
  });
  it('scales with intensifiers', () => {
    const plain = analyzeSentiment('good');
    const boosted = analyzeSentiment('really very good');
    const soft = analyzeSentiment('a bit good');
    expect(boosted.score).toBeGreaterThan(plain.score);
    expect(soft.score).toBeLessThan(plain.score);
  });
  it('contrast clauses: negation stops at "but"', () => {
    expect(label('not cheap but really good quality')).toBe('POSITIVE');
  });
});

describe('analyzeSentiment: Arabic', () => {
  it('MSA', () => {
    expect(label('منتج رائع وخدمة ممتازة')).toBe('POSITIVE');
    expect(label('تجربة سيئة وتأخير في التوصيل')).toBe('NEGATIVE');
  });
  it('dialect negation: Egyptian, Levantine, Gulf', () => {
    expect(label('مش حلو')).toBe('NEGATIVE');
    expect(label('مش وحش')).toBe('POSITIVE');
    expect(label('ما عجبني')).toBe('NEGATIVE');
    expect(label('ماعجبني ابدا')).toBe('NEGATIVE');
    expect(label('معجبنيش خالص')).toBe('NEGATIVE');
    expect(label('مب زين')).toBe('NEGATIVE');
    expect(label('مو حلو')).toBe('NEGATIVE');
  });
  it('dialect praise', () => {
    expect(label('كتير منيح يعطيك العافية')).toBe('POSITIVE');
    expect(label('وايد حلو ما قصرتوا')).toBe('POSITIVE');
    expect(label('جامد جدا تسلم ايدك')).toBe('POSITIVE');
  });
  it('normalizes alef, ya, ta marbuta, diacritics and elongation', () => {
    expect(label('رااائــــع')).toBe('POSITIVE');
    expect(label('أحلى مُنتَج')).toBe('POSITIVE');
    expect(label('خدمه سيئه')).toBe('NEGATIVE');
    expect(label('حلوووو')).toBe('POSITIVE');
  });
  it('definite article and plurals', () => {
    expect(label('الخدمة الممتازة')).toBe('POSITIVE');
  });
  it('Arabic intensifier', () => {
    expect(analyzeSentiment('حلو جدا').score).toBeGreaterThan(analyzeSentiment('حلو').score);
  });
});

describe('emojis, sarcasm, confidence', () => {
  it('uses emojis', () => {
    expect(label('😍😍')).toBe('POSITIVE');
    expect(label('😡')).toBe('NEGATIVE');
  });
  it('turns praise + sarcasm cue into criticism with low confidence', () => {
    const r = analyzeSentiment('great job 🙄');
    expect(r.label).toBe('NEGATIVE');
    expect(r.flags.sarcasm).toBe(true);
    expect(r.confidence).toBeLessThanOrEqual(0.4);
    expect(needsAiSentiment(r)).toBe(true);
    expect(label('yeah right, amazing service')).toBe('NEGATIVE');
  });
  it('mixed signals are neutral and unsure', () => {
    const r = analyzeSentiment('great food but terrible service');
    expect(r.flags.mixed).toBe(true);
    expect(needsAiSentiment(r)).toBe(true);
  });
  it('clear texts are confident; unrecognised long text is unclear', () => {
    expect(analyzeSentiment('absolutely amazing, highly recommend').confidence).toBeGreaterThan(
      0.7,
    );
    const unclear = analyzeSentiment('the thing arrived and we tried it with the kids yesterday');
    expect(unclear.label).toBe('NEUTRAL');
    expect(needsAiSentiment(unclear)).toBe(true);
    expect(needsAiSentiment(analyzeSentiment('كم السعر؟'))).toBe(false);
  });
  it('empty text is neutral and never sent to AI', () => {
    const r = analyzeSentiment('   ');
    expect(r.label).toBe('NEUTRAL');
    expect(needsAiSentiment(r)).toBe(false);
  });
  it('is deterministic and bounded', () => {
    const a = analyzeSentiment('رائع رائع رائع رائع رائع 😍😍😍');
    expect(a).toEqual(analyzeSentiment('رائع رائع رائع رائع رائع 😍😍😍'));
    expect(a.score).toBeLessThanOrEqual(1);
    expect(a.confidence).toBeLessThanOrEqual(0.97);
  });
});
