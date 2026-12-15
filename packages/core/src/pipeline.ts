import { Hypothesis, Segment, SessionContext, TextStage, Word } from './contracts.js';
import { StabilityEngine } from './stability.js';
import { repairWord } from './matcher.js';
import { applyPunctuationAndRules, PunctuationConfig } from './punctuation.js';

export class TextPipeline implements TextStage {
  private stabilityEngine: StabilityEngine;
  private punctuationConfig: Partial<PunctuationConfig>;

  constructor(punctuationConfig: Partial<PunctuationConfig> = {}) {
    this.stabilityEngine = new StabilityEngine();
    this.punctuationConfig = punctuationConfig;
  }

  public process(h: Hypothesis, ctx: SessionContext = { wordList: [] }): Segment[] {
    // 1. Apply stability rule to get stable words from hypothesis stream
    const stableWords = this.stabilityEngine.process(h);

    if (stableWords.length === 0) {
      return [];
    }

    // 2. Apply personal word list & sound-alike repair (repaired tier)
    const wordList = ctx?.wordList || [];
    const repairedWords: Word[] = stableWords.map((w) => {
      const match = repairWord(w.text, wordList);
      return {
        ...w,
        text: match.text,
        tier: match.tier,
        raw: w.text,
      };
    });

    // 3. Apply punctuation, capitalization, spell mode, and scratch that rules
    const segments = applyPunctuationAndRules(repairedWords, ctx, this.punctuationConfig);

    // Repair tier is set directly by repairWord in step 2 and preserved by
    // punctuation via `tier` on the word (see contracts.ts). No re-derivation
    // by text comparison here: punctuation/capitalization changes would
    // otherwise manufacture false 'repaired' markings.

    return segments;
  }

  public reset(): void {
    this.stabilityEngine.reset();
  }
}
