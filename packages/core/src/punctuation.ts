import { Word, Segment, SessionContext } from './contracts.js';

export interface PunctuationConfig {
  mediumPauseMs: number;
  longPauseMs: number;
}

const DEFAULT_CONFIG: PunctuationConfig = {
  mediumPauseMs: 400,
  longPauseMs: 1000,
};

/**
 * Streaming context for applyPunctuationAndRules. In Phase 3 the pipeline is
 * called once per released batch of stable words; without cross-batch state
 * every batch would re-capitalize its first word. Threading this context
 * through keeps capitalization continuous across batches while the default
 * (no ctx) preserves the whole-utterance behavior.
 */
export interface PunctuationContext {
  /** Capitalize the next emitted word (start of utterance / after a full stop). */
  capitalizeNext?: boolean;
  /** End time (ms) of the last word emitted by previous batches. */
  lastEndMs?: number | null;
  /**
   * Set to true when this batch ENDS with a bare "scratch that" command whose
   * target was already inserted in an earlier batch (or earlier in this
   * session). The caller (StreamingInsertionManager / main) must then perform
   * the focus-safe physical removal via ScratchThatManager and must not
   * insert the command words. In-batch scratches (target in the same batch)
   * are handled internally below and do not set this flag.
   */
  externalScratchThat?: boolean;
}

export function applyPunctuationAndRules(
  words: Word[],
  ctx: SessionContext,
  config: Partial<PunctuationConfig> = {},
  streamCtx?: PunctuationContext
): Segment[] {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const segments: Segment[] = [];

  if (!words || words.length === 0) {
    return segments;
  }

  let capitalizeNext = streamCtx?.capitalizeNext ?? true;
  const prevEndMs = streamCtx?.lastEndMs ?? null;

  const appendSegment = (text: string, tier: Segment['tier'], raw: string) => {
    segments.push({ text, tier, raw });
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    let text = word.text;

    // "scratch that" command. If the target word is in THIS batch, pop it
    // locally. If this batch ends with the command (target already inserted
    // in an earlier batch), flag it for the caller instead of inserting the
    // command words themselves.
    if (text.toLowerCase() === 'scratch' && i + 1 < words.length && words[i + 1].text.toLowerCase() === 'that') {
      if (segments.length > 0) {
        segments.pop();
      } else if (streamCtx) {
        streamCtx.externalScratchThat = true;
      }
      i++; // skip 'that'
      continue;
    }

    // Pause BEFORE this word (within-batch gap to the previous word in this
    // batch, or cross-batch gap to the previous batch's last word):
    // - within batch: mark the previous segment's punctuation (that segment
    //   has not been inserted yet) and set capitalization for this word.
    // - cross-batch: the previous word is already inserted and is never
    //   rewritten; the gap only decides this word's capitalization.
    if (i === 0 && prevEndMs !== null) {
      const gap = word.startMs - prevEndMs;
      if (gap >= cfg.longPauseMs) {
        capitalizeNext = true;
      }
    } else if (i > 0 && segments.length > 0) {
      const gap = word.startMs - words[i - 1].endMs;
      const prev = segments[segments.length - 1];
      if (gap >= cfg.longPauseMs) {
        if (!/[.!?]$/.test(prev.text)) prev.text += '.';
        capitalizeNext = true;
      } else if (gap >= cfg.mediumPauseMs) {
        if (!/[.!?,;:]$/.test(prev.text)) prev.text += ',';
      }
    }

    // Capitalization (after pause-before evaluation).
    if (capitalizeNext && text.length > 0) {
      text = text.charAt(0).toUpperCase() + text.slice(1);
      capitalizeNext = false;
    }

    // Determine tier: matcher-assigned tier (word-list repair) wins; else
    // low ASR confidence is 'unsure'; else 'sure'.
    const tier = word.tier ?? (word.conf !== undefined && word.conf < 0.6 ? 'unsure' : 'sure');

    appendSegment(text, tier, word.raw ?? word.text);
  }

  // Write back cross-batch context for the next batch.
  if (streamCtx) {
    streamCtx.capitalizeNext = capitalizeNext;
    streamCtx.lastEndMs = words[words.length - 1].endMs;
  }

  return segments;
}
