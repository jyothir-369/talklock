import { Word, Hypothesis } from './contracts.js';

export class StabilityEngine {
  private previousWords: Word[] = [];
  private stableLength: number = 0;

  /**
   * Process a hypothesis update and return newly stabilized words.
   * Stability rule: A word is released only after two consecutive updates agree on its text and approximate position,
   * or when endpoint is true (which releases all remaining words).
   */
  public process(hypothesis: Hypothesis): Word[] {
    const currentWords = hypothesis.words;
    const newlyStable: Word[] = [];

    if (hypothesis.endpoint) {
      // Release everything from stableLength to end
      if (currentWords.length > this.stableLength) {
        for (let i = this.stableLength; i < currentWords.length; i++) {
          newlyStable.push(currentWords[i]);
        }
        this.stableLength = currentWords.length;
      }
      this.previousWords = [];
      this.stableLength = 0;
      return newlyStable;
    }

    // Find how many leading words match between previousWords and currentWords
    let matchCount = 0;
    const minLen = Math.min(this.previousWords.length, currentWords.length);
    for (let i = 0; i < minLen; i++) {
      if (this.previousWords[i].text === currentWords[i].text) {
        matchCount++;
      } else {
        break;
      }
    }

    // Words that are stable in both previous and current are candidates for release
    // To ensure 2 consecutive updates agree, if previousWords had them stable or if they match currentWords,
    // we check against stableLength.
    const candidateStableLength = matchCount;

    if (candidateStableLength > this.stableLength) {
      for (let i = this.stableLength; i < candidateStableLength; i++) {
        newlyStable.push(currentWords[i]);
      }
      this.stableLength = candidateStableLength;
    }

    this.previousWords = [...currentWords];
    return newlyStable;
  }

  public reset(): void {
    this.previousWords = [];
    this.stableLength = 0;
  }
}
