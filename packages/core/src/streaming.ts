import { Hypothesis, Segment, SessionContext, TargetWindow } from './contracts.js';
import { TextPipeline } from './pipeline.js';
import { ScratchThatManager } from './scratch.js';

export interface StreamingBatchResult {
  segmentsToInsert: Segment[];
  shouldInsert: boolean;
  /** True when this update ended with "scratch that" targeting an already-inserted word. */
  scratchThatRequested: boolean;
  /** Inserted text removed locally from the not-yet-inserted tail by "scratch that" (for audit). */
  locallyScratchedText?: string;
}

/**
 * Phase 3 incremental insertion manager.
 *
 * Responsibilities:
 * - Run hypotheses through the TextPipeline (two-update stable-word rule).
 * - Batch newly stable words at a measured minimum interval
 *   (default 250 ms, plan: "batches of newly stable words at a measured
 *   minimum interval"); always flush immediately on endpoint.
 * - Track every batch that is handed out for insertion so "scratch that" can
 *   physically remove only text THIS session inserted, and only while focus
 *   is unchanged (delegated to ScratchThatManager + Injector.removeText).
 *
 * This class performs no insertion itself (that is the platform injector's
 * job in main, which re-checks focus before every batch). It only decides
 * WHAT should be inserted and records what WAS inserted.
 */
export class StreamingInsertionManager {
  private pipeline: TextPipeline;
  private scratch: ScratchThatManager;
  private lastInsertionTime: number | null = null;
  private minIntervalMs: number;
  private accumulatedSegments: Segment[] = [];
  /** Per-batch inserted strings, in order (mirrors ScratchThatManager records). */
  private batchTexts: string[] = [];

  constructor(
    pipeline: TextPipeline,
    minIntervalMs = 250,
    scratch?: ScratchThatManager,
  ) {
    this.pipeline = pipeline;
    this.minIntervalMs = minIntervalMs;
    this.scratch = scratch ?? new ScratchThatManager();
  }

  public processHypothesis(
    h: Hypothesis,
    ctx: SessionContext,
    nowMs: number = Date.now()
  ): StreamingBatchResult {
    if (this.lastInsertionTime === null) this.lastInsertionTime = nowMs;
    const segments = this.pipeline.process(h, ctx);
    const scratchThatRequested = !!this.pipeline.externalScratchThatRequested;

    if (segments.length === 0 && !scratchThatRequested) {
      return { segmentsToInsert: [], shouldInsert: false, scratchThatRequested: false };
    }

    // In-batch "scratch that" already removed its target segment inside
    // punctuation; cross-batch scratch is reported to the caller, never
    // inserted as words.
    this.accumulatedSegments.push(...segments);

    if (h.endpoint) {
      this.lastInsertionTime = nowMs;
      const toInsert = [...this.accumulatedSegments];
      this.accumulatedSegments = [];
      return {
        segmentsToInsert: toInsert,
        shouldInsert: toInsert.length > 0,
        scratchThatRequested,
      };
    }

    const elapsed = nowMs - (this.lastInsertionTime ?? nowMs);
    if (elapsed >= this.minIntervalMs) {
      this.lastInsertionTime = nowMs;
      const toInsert = [...this.accumulatedSegments];
      this.accumulatedSegments = [];
      return {
        segmentsToInsert: toInsert,
        shouldInsert: toInsert.length > 0,
        scratchThatRequested,
      };
    }

    return { segmentsToInsert: [], shouldInsert: false, scratchThatRequested };
  }

  /**
   * Record a batch that main actually inserted (returned 'pasted'/'typed').
   * Recording happens AFTER successful insertion so scratch can only ever
   * target text that truly reached the target window.
   */
  public recordInsertedBatch(segments: Segment[], target: TargetWindow): void {
    const text = segments.map((s) => s.text).join(' ');
    if (!text.trim()) return;
    this.batchTexts.push(text);
    this.scratch.recordInsertion(text, target);
  }

  /**
   * Focus-safe "scratch that": only removes the last batch THIS session
   * inserted, and only when the focused window is unchanged. Delegates the
   * physical deletion to the injector (removeText) which re-checks focus.
   * Refuses with a reason otherwise — never deletes anything on refusal.
   */
  public async executeScratchThat(
    injector: {
      captureTarget(): TargetWindow;
      removeText?(text: string, target: TargetWindow): Promise<boolean>;
    },
    currentWindow?: TargetWindow
  ): Promise<{ success: boolean; removedText?: string; reason?: string }> {
    const current = currentWindow ?? injector.captureTarget();
    return this.scratch.executeScratchThat(injector as any, current);
  }

  /** Last inserted batch text (diagnostics/tests). */
  public getLastInsertedBatch(): string | null {
    return this.batchTexts.length ? this.batchTexts[this.batchTexts.length - 1] : null;
  }

  public getInsertedBatchCount(): number {
    return this.batchTexts.length;
  }

  public reset(): void {
    this.pipeline.reset();
    this.scratch.reset();
    this.lastInsertionTime = null;
    this.accumulatedSegments = [];
    this.batchTexts = [];
  }
}
