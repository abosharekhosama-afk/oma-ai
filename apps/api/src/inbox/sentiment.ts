import { classifySentimentText, type SentimentLabel } from '@oma/domain';

export type { SentimentLabel };

/**
 * Local sentiment classifier (Arabic MSA + Levantine/Gulf/Egyptian dialects and English, with
 * negation, intensifiers, emojis and simple sarcasm cues). Live AI sentiment for unclear
 * listening mentions runs in the worker (batched, capped per brand per day).
 */
export function classifySentiment(text: string): SentimentLabel {
  return classifySentimentText(text);
}
