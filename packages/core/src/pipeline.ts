import { Hypothesis, Segment, SessionContext, TextStage, Word } from './contracts.js';
import { StabilityEngine } from './stability.js';
import { repairWord } from './matcher.js';
import { applyPunctuationAndRules, PunctuationConfig, PunctuationContext } from './punctuation.js';

export class TextPipeline implements TextStage {
  private stabilityEngine: StabilityEngine;
  private punctuationConfig: Partial<PunctuationConfig>;
  /** Cross-batch continuity for streaming batches (Phase 3). */
  private punctuationCtx: PunctuationContext = { capitalizeNext: true, lastEndMs: null };

  constructor(punctuationConfig: Partial<PunctuationConfig> = {}) {
    this.stabilityEngine = new StabilityEngine();
    this.punctuationConfig = punctuationConfig;
  }

  /**
   * Set when the latest batch ended with a bare "scratch that" command whose
   * target was already inserted in an earlier batch. The caller must perform
   * the focus-safe physical removal (ScratchThatManager) and must not insert
   * the command words. Reset on every process() call.
   */
  public externalScratchThatRequested = false;

  public process(h: Hypothesis, ctx: SessionContext = { wordList: [] }): Segment[] {
    this.externalScratchThatRequested = false;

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
    //    (with cross-batch context so consecutive batches read as one text).
    const segments = applyPunctuationAndRules(
      repairedWords,
      ctx,
      this.punctuationConfig,
      this.punctuationCtx
    );
    this.externalScratchThatRequested = !!this.punctuationCtx.externalScratchThat;
    this.punctuationCtx.externalScratchThat = false;

    // Repair tier is set directly by repairWord in step 2 and preserved by
    // punctuation via `tier` on the word (see contracts.ts). No re-derivation
    // by text comparison here: punctuation/capitalization changes would
    // otherwise manufacture false 'repaired' markings.

    return segments;
  }

  public reset(): void {
    this.stabilityEngine.reset();
    this.punctuationCtx = { capitalizeNext: true, lastEndMs: null };
    this.externalScratchThatRequested = false;
  }
}
