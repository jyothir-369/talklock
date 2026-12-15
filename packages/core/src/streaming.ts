import { Hypothesis, Segment, SessionContext } from './contracts.js';
import { TextPipeline } from './pipeline.js';

export class StreamingInsertionManager {
  private pipeline: TextPipeline;
  private lastInsertionTime: number = 0;
  private minIntervalMs: number = 250;
  private accumulatedSegments: Segment[] = [];

  constructor(pipeline: TextPipeline, minIntervalMs: number = 250) {
    this.pipeline = pipeline;
    this.minIntervalMs = minIntervalMs;
  }

  public processHypothesis(h: Hypothesis, ctx: SessionContext): { segmentsToInsert: Segment[]; shouldInsert: boolean } {
    const segments = this.pipeline.process(h, ctx);
    if (segments.length === 0) {
      return { segmentsToInsert: [], shouldInsert: false };
    }

    this.accumulatedSegments.push(...segments);
    const now = Date.now();
    const elapsed = now - this.lastInsertionTime;

    if (h.endpoint || elapsed >= this.minIntervalMs) {
      this.lastInsertionTime = now;
      const toInsert = [...this.accumulatedSegments];
      this.accumulatedSegments = [];
      return { segmentsToInsert: toInsert, shouldInsert: toInsert.length > 0 };
    }

    return { segmentsToInsert: [], shouldInsert: false };
  }

  public reset(): void {
    this.pipeline.reset();
    this.lastInsertionTime = 0;
    this.accumulatedSegments = [];
  }
}
