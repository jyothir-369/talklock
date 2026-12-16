import { describe, it, expect, beforeEach } from 'vitest';
import { TextPipeline } from '../pipeline.js';
import { StreamingInsertionManager } from '../streaming.js';
import { ScratchThatManager } from '../scratch.js';
import { LatencyTracker } from '../latency.js';
import { Hypothesis, SessionContext, TargetWindow } from '../contracts.js';

/**
 * Phase 3 live-flow integration tests.
 *
 * Covers, through the REAL core pipeline (no fakes in production code; the
 * injector here is a local test double, as permitted in __tests__):
 * - two-update stable-word release across streamed partial updates
 * - flicker: a word that never stabilizes is held until endpoint
 * - batched interval insertion driven by a real event timestamp
 * - incremental insertion ordering (batches concat to the final text)
 * - focus-safe "scratch that" (local tail + already-inserted batch)
 * - long-pause endpointing decision inputs (hypothesis-gap measurement)
 * - latency t0..t4 reporting (median / slowest 5% / section 6 gate)
 */

const ctx: SessionContext = { wordList: [] };
const target: TargetWindow = { title: 'Notepad', id: 42 };

function hyp(words: Array<[string, number, number]>, endpoint = false): Hypothesis {
  return {
    words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })),
    endpoint,
  };
}

class RecordingInjector {
  inserted: Array<{ text: string; target: TargetWindow }> = [];
  removed: Array<{ text: string; target: TargetWindow }> = [];
  refuseRemove = false;
  removeTextImpl?: (text: string, target: TargetWindow) => Promise<boolean>;

  captureTarget(): TargetWindow {
    return target;
  }
  async insert(text: string, t: TargetWindow): Promise<'pasted'> {
    this.inserted.push({ text, target: t });
    return 'pasted';
  }
  async removeText(text: string, t: TargetWindow): Promise<boolean> {
    if (this.removeTextImpl) return this.removeTextImpl(text, t);
    if (this.refuseRemove) return false;
    this.removed.push({ text, target: t });
    return true;
  }
}

describe('Live flow: streaming partials + stable-word rule', () => {
  let pipeline: TextPipeline;
  let manager: StreamingInsertionManager;

  beforeEach(() => {
    pipeline = new TextPipeline();
    manager = new StreamingInsertionManager(pipeline, 250, new ScratchThatManager());
  });

  it('releases a word only after two consecutive updates agree', () => {
    const a = hyp([['hello', 0, 200]]);
    const b = hyp([['hello', 0, 200], ['world', 250, 450]]);
    const c = hyp([['hello', 0, 200], ['world', 250, 450], ['again', 500, 700]]);

    const r1 = manager.processHypothesis(a, ctx, 1000);
    expect(r1.segmentsToInsert).toHaveLength(0); // first sighting: held

    const r2 = manager.processHypothesis(b, ctx, 1300);
    expect(r2.shouldInsert).toBe(true); // 'hello' agreed twice -> released
    expect(r2.segmentsToInsert.map((s) => s.text)).toEqual(['Hello']);

    const r3 = manager.processHypothesis(c, ctx, 1600);
    expect(r3.segmentsToInsert.map((s) => s.text)).toEqual(['world']);
  });

  it('holds a flickering word until it stabilizes; endpoint releases the rest', () => {
    const u1 = hyp([['type', 0, 200], ['script', 250, 450]]);
    const u2 = hyp([['type', 0, 200], ['skript', 250, 450]]); // flicker on word 2
    const u3 = hyp([['type', 0, 200], ['skript', 250, 450], ['now', 500, 700]]);

    manager.processHypothesis(u1, ctx, 1000);
    const r2 = manager.processHypothesis(u2, ctx, 2000);
    // Only 'type' agreed across u1/u2; 'skript' is held.
    expect(r2.segmentsToInsert.map((s) => s.text)).toEqual(['Type']);

    const r3 = manager.processHypothesis(u3, ctx, 3000);
    expect(r3.segmentsToInsert.map((s) => s.text)).toEqual(['skript']);

    const fin = manager.processHypothesis(hyp([['type', 0, 200], ['skript', 250, 450], ['now', 500, 700]], true), ctx, 4000);
    expect(fin.segmentsToInsert.map((s) => s.text)).toEqual(['now']);
  });

  it('does not re-release already-stable words on later updates', () => {
    manager.processHypothesis(hyp([['one', 0, 200]]), ctx, 1000);
    const r = manager.processHypothesis(hyp([['one', 0, 200], ['two', 250, 450]]), ctx, 2000);
    expect(r.segmentsToInsert.map((s) => s.text)).toEqual(['One']);
    const r2 = manager.processHypothesis(hyp([['one', 0, 200], ['two', 250, 450], ['three', 500, 700]]), ctx, 3000);
    expect(r2.segmentsToInsert.map((s) => s.text)).toEqual(['two']);
  });

  it('batches at the measured minimum interval, flushing immediately on endpoint', () => {
    const m = new StreamingInsertionManager(new TextPipeline(), 250, new ScratchThatManager());
    m.processHypothesis(hyp([['alpha', 0, 200]]), ctx, 1000);
    // Stable at 1100 (100 ms < 250 ms interval) -> held for batching.
    const held = m.processHypothesis(hyp([['alpha', 0, 200], ['beta', 250, 450]]), ctx, 1100);
    expect(held.shouldInsert).toBe(false);
    // Endpoint flushes immediately regardless of the interval.
    const fin = m.processHypothesis(hyp([['alpha', 0, 200], ['beta', 250, 450]], true), ctx, 1200);
    expect(fin.shouldInsert).toBe(true);
    expect(fin.segmentsToInsert.map((s) => s.text)).toEqual(['Alpha', 'beta']);
  });

  it('incremental batches concatenate (with spaces) to the final text, in order', () => {
    const injector = new RecordingInjector();
    const inserted: string[] = [];
    const feed = async (h: Hypothesis, t: number) => {
      const r = manager.processHypothesis(h, ctx, t);
      if (r.shouldInsert) {
        await injector.insert(r.segmentsToInsert.map((s) => s.text).join(' '), target);
        inserted.push(r.segmentsToInsert.map((s) => s.text).join(' '));
        manager.recordInsertedBatch(r.segmentsToInsert, target);
      }
      return r;
    };

    return (async () => {
      await feed(hyp([['the', 0, 150]]), 1000);
      await feed(hyp([['the', 0, 150], ['quick', 200, 400]]), 1300);
      await feed(hyp([['the', 0, 150], ['quick', 200, 400], ['brown', 450, 650]]), 1600);
      await feed(hyp([['the', 0, 150], ['quick', 200, 400], ['brown', 450, 650], ['fox', 700, 900]], true), 1900);

      expect(inserted.join(' ')).toBe('The quick brown fox');
      // Batches: 'The' (t=1300), 'quick' (t=1600), 'brown fox' (endpoint flush).
      expect(manager.getInsertedBatchCount()).toBe(3);
      expect(manager.getLastInsertedBatch()).toBe('brown fox');
    })();
  });

  it('cross-batch capitalization stays continuous (no re-capitalized batch starts)', () => {
    manager.processHypothesis(hyp([['hello', 0, 200]]), ctx, 1000);
    const r1 = manager.processHypothesis(hyp([['hello', 0, 200], ['world', 250, 450]]), ctx, 2000);
    expect(r1.segmentsToInsert.map((s) => s.text)).toEqual(['Hello']);
    const r2 = manager.processHypothesis(hyp([['hello', 0, 200], ['world', 250, 450], ['again', 500, 700]], true), ctx, 3000);
    // 'world'/'again' must NOT be capitalized: only the utterance start is.
    expect(r2.segmentsToInsert.map((s) => s.text)).toEqual(['world', 'again']);
  });
});

describe('Live flow: focus-safe "scratch that"', () => {
  it('removes only the last batch this session inserted, only with unchanged focus', async () => {
    const pipeline = new TextPipeline();
    const scratch = new ScratchThatManager();
    const manager = new StreamingInsertionManager(pipeline, 250, scratch);
    const injector = new RecordingInjector();

    manager.processHypothesis(hyp([['hello', 0, 200]]), ctx, 1000);
    const r = manager.processHypothesis(hyp([['hello', 0, 200], ['world', 250, 450]]), ctx, 2000);
    expect(r.shouldInsert).toBe(true);
    const text = r.segmentsToInsert.map((s) => s.text).join(' ');
    await injector.insert(text, target);
    manager.recordInsertedBatch(r.segmentsToInsert, target);

    // Focus changed -> refuse, delete nothing.
    const refused = await manager.executeScratchThat(injector, { title: 'VS Code', id: 999 });
    expect(refused.success).toBe(false);
    expect(refused.reason).toContain('focus has changed');
    expect(injector.removed).toHaveLength(0);

    // Focus unchanged -> remove exactly the inserted batch.
    const ok = await manager.executeScratchThat(injector, target);
    expect(ok.success).toBe(true);
    expect(ok.removedText).toBe('Hello');
    expect(injector.removed).toEqual([{ text: 'Hello', target }]);

    // Nothing left to scratch.
    const again = await manager.executeScratchThat(injector, target);
    expect(again.success).toBe(false);
  });

  it('refuses (and keeps the record) when the injector cannot delete', async () => {
    const injector = new RecordingInjector();
    injector.refuseRemove = true;
    const manager = new StreamingInsertionManager(new TextPipeline(), 250, new ScratchThatManager());
    manager.recordInsertedBatch([{ text: 'Hello', tier: 'sure', raw: 'hello' }], target);

    const res = await manager.executeScratchThat(injector, target);
    expect(res.success).toBe(false);
    expect(res.reason).toContain('could not be deleted');
    // Record retained: a later attempt with a working injector still works.
    injector.refuseRemove = false;
    const retry = await manager.executeScratchThat(injector, target);
    expect(retry.success).toBe(true);
  });

  it('in-batch "scratch that" removes the pending tail word without inserting the command', () => {
    const words = hyp([
      ['good', 0, 200],
      ['morning', 300, 500],
      ['scratch', 600, 700],
      ['that', 750, 900],
    ], true);
    const pipeline = new TextPipeline();
    const segments = pipeline.process(words, ctx);
    expect(segments.map((s) => s.text)).toEqual(['Good']);
    expect(pipeline.externalScratchThatRequested).toBe(false); // handled in-batch
  });

  it('cross-batch "scratch that" is flagged for the caller, never inserted as words', () => {
    const pipeline = new TextPipeline();
    // Flush 'hello' (endpoint) first.
    pipeline.process(hyp([['hello', 0, 200]], true), ctx);
    // Next utterance batch is ONLY the command.
    const segments = pipeline.process(hyp([['scratch', 300, 400], ['that', 450, 600]], true), ctx);
    expect(segments).toHaveLength(0);
    expect(pipeline.externalScratchThatRequested).toBe(true);
  });
});

describe('Live flow: endpointing inputs', () => {
  it('endpoint hypothesis releases everything remaining (no tail loss)', () => {
    const pipeline = new TextPipeline();
    pipeline.process(hyp([['a', 0, 100], ['flicker', 150, 300]]), ctx);
    // 'flicker' never stabilized; endpoint must still release it verbatim.
    const fin = pipeline.process(hyp([['a', 0, 100], ['flicker', 150, 300], ['tail', 350, 500]], true), ctx);
    expect(fin.map((s) => s.text)).toEqual(['A', 'flicker', 'tail']);
  });

  it('empty/silence hypotheses release nothing and insert nothing', () => {
    const pipeline = new TextPipeline();
    expect(pipeline.process({ words: [], endpoint: false }, ctx)).toEqual([]);
    expect(pipeline.process({ words: [], endpoint: true }, ctx)).toEqual([]);
  });
});

describe('Live flow: latency instrumentation (t0..t4)', () => {
  it('reports median/slowest-5% and requires >=30 utterances before PASS', () => {
    const tracker = new LatencyTracker(30);
    // 10 utterances: insufficient data, never a pass.
    for (let i = 1; i <= 10; i++) {
      tracker.record({ t0: 1000, t1: 1000 + i * 10, t2: 1000 + i * 10 + 100, t4: 1000 + i * 20 });
    }
    let report = tracker.getReport();
    expect(report.count).toBe(10);
    expect(report.gate.sufficientData).toBe(false);
    expect(report.gate.passed).toBe(false);
    expect(report.gate.t0ToT1MedianLe700).toBe('insufficient-data');

    // Reach 30 utterances within budget.
    for (let i = 11; i <= 30; i++) {
      tracker.record({ t0: 1000, t1: 1000 + i * 10, t2: 1000 + i * 10 + 100, t4: 1000 + i * 20 });
    }
    report = tracker.getReport();
    expect(report.count).toBe(30);
    expect(report.t0ToT1.samples).toBe(30);
    expect(report.t0ToT1.median).toBeGreaterThan(0);
    expect(report.t0ToT1.slowest5Percent).toBeGreaterThanOrEqual(report.t0ToT1.median!);
    expect(report.gate.sufficientData).toBe(true);
    expect(report.gate.t0ToT1MedianLe700).toBe(true);
    expect(report.gate.passed).toBe(true);
  });

  it('reports null statistics (never fabricated zeros) with no samples', () => {
    const tracker = new LatencyTracker(30);
    const report = tracker.getReport();
    expect(report.count).toBe(0);
    expect(report.t0ToT1.median).toBeNull();
    expect(report.t0ToT4.slowest5Percent).toBeNull();
    expect(report.gate.passed).toBe(false);
  });

  it('fails the gate when the slowest 5% exceeds the section 6 budget', () => {
    const tracker = new LatencyTracker(30);
    // 20 fast utterances + 10 slow ones: the slowest-5% pick is a slow
    // sample, so the slowest-5% gate fails even though the median is fine.
    for (let i = 1; i <= 20; i++) {
      tracker.record({ t0: 0, t1: 100, t2: 200, t4: 300 });
    }
    for (let i = 1; i <= 10; i++) {
      tracker.record({ t0: 0, t1: 5000, t2: 5100, t4: 5200 });
    }
    const report = tracker.getReport();
    expect(report.count).toBe(30);
    expect(report.gate.t0ToT1Slowest5Le1500).toBe(false);
    expect(report.gate.passed).toBe(false);
  });
});
