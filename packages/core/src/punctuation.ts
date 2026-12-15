import { Word, Segment, SessionContext } from './contracts.js';

export interface PunctuationConfig {
  mediumPauseMs: number;
  longPauseMs: number;
}

const DEFAULT_CONFIG: PunctuationConfig = {
  mediumPauseMs: 400,
  longPauseMs: 1000,
};

export function applyPunctuationAndRules(
  words: Word[],
  ctx: SessionContext,
  config: Partial<PunctuationConfig> = {}
): Segment[] {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const segments: Segment[] = [];

  if (!words || words.length === 0) {
    return segments;
  }

  let capitalizeNext = true; // Start of sentence capitalized

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    let text = word.text;

    // Check for spell mode or scratch that if needed
    if (text.toLowerCase() === 'scratch' && i + 1 < words.length && words[i + 1].text.toLowerCase() === 'that') {
      // Scratch that command: remove last segment if exists
      if (segments.length > 0) {
        segments.pop();
      }
      i++; // skip 'that'
      continue;
    }

    // Capitalization
    if (capitalizeNext && text.length > 0) {
      text = text.charAt(0).toUpperCase() + text.slice(1);
      capitalizeNext = false;
    }

    // Determine tier: matcher-assigned tier (word-list repair) wins; else
    // low ASR confidence is 'unsure'; else 'sure'.
    const tier = word.tier ?? (word.conf !== undefined && word.conf < 0.6 ? 'unsure' : 'sure');

    let appendedText = text;

    // Check pause between this word and the next word
    if (i + 1 < words.length) {
      const currentEnd = word.endMs;
      const nextStart = words[i + 1].startMs;
      const pauseDuration = nextStart - currentEnd;

      if (pauseDuration >= cfg.longPauseMs) {
        appendedText += '.';
        capitalizeNext = true;
      } else if (pauseDuration >= cfg.mediumPauseMs) {
        appendedText += ',';
      }
    } else {
      // Last word in hypothesis/stream segment gets a period if it's an endpoint or long pause
      // For general stream words without endpoint, we can leave trailing punctuation or let endpoint handle it.
    }

    segments.push({
      text: appendedText,
      tier,
      raw: word.raw ?? word.text,
    });
  }

  return segments;
}
