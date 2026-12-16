import { Word, Hypothesis } from './contracts.js';

export class StabilityEngine {
  private previousWords: Word[] = [];
  private stableLength = 0;

  /**
   * Phase 3 stable-word rule (two consecutive updates agree).
   *
   * A word at index i becomes releasable only when BOTH of the last two
   * updates agree on its text (and approximate position), i.e. the leading
   * run shared by the previous and current hypotheses. The already-released
   * prefix (`stableLength`) is never re-examined or released again. The final
   * (endpoint) update releases the rest. A flickering word that never repeats
   * identically across two consecutive updates is therefore never released
   * mid-utterance; it is released verbatim by the final update.
   *
   * Note on the LAST word of a non-final update: it is part of the shared run
   * only if the previous update also ended at that same word. For Whisper
   * snapshot partials the last word is additionally held back at the source
   * (WhisperRecognizer drops the trailing word of every partial), so a word
   * that is still being spoken is never considered for release prematurely.
   */
  public process(hypothesis: Hypothesis): Word[] {
    const currentWords = hypothesis.words;
    const newlyStable: Word[] = [];

    if (hypothesis.endpoint) {
      if (currentWords.length > this.stableLength) {
        for (let i = this.stableLength; i < currentWords.length; i++) {
          newlyStable.push(currentWords[i]);
        }
      }
      this.previousWords = [];
      this.stableLength = 0;
      return newlyStable;
    }

    // Length of the leading run on which the previous and current updates
    // agree (text; positions within tolerance — see wordsAgree).
    let matchCount = 0;
    const minLen = Math.min(this.previousWords.length, currentWords.length);
    for (let i = 0; i < minLen; i++) {
      if (wordsAgree(this.previousWords[i], currentWords[i])) {
        matchCount++;
      } else {
        break;
      }
    }

    if (matchCount > this.stableLength) {
      for (let i = this.stableLength; i < matchCount; i++) {
        newlyStable.push(currentWords[i]);
      }
      this.stableLength = matchCount;
    }

    this.previousWords = [...currentWords];
    return newlyStable;
  }

  public reset(): void {
    this.previousWords = [];
    this.stableLength = 0;
  }

  /** Number of already-released words (diagnostics/tests). */
  public getStableLength(): number {
    return this.stableLength;
  }
}

function wordsAgree(a: Word, b: Word): boolean {
  if (a.text !== b.text) return false;
  // Approximate position tolerance: ASR re-decodes can shift boundaries by a
  // few tens of ms without changing the word. A large shift means this is a
  // different occurrence — do not count it as agreement.
  const TOLERANCE_MS = 150;
  if (Math.abs(a.startMs - b.startMs) > TOLERANCE_MS) return false;
  if (Math.abs(a.endMs - b.endMs) > TOLERANCE_MS) return false;
  return true;
}
