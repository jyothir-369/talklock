import { describe, it, expect, beforeEach } from 'vitest';
import { StreamingInsertionManager } from '../streaming.js';
import { TextPipeline } from '../pipeline.js';
import { SessionContext } from '../contracts.js';

describe('StreamingInsertionManager', () => {
  let manager: StreamingInsertionManager;
  let pipeline: TextPipeline;
  const ctx: SessionContext = { wordList: ['TalkLock'] };

  beforeEach(() => {
    pipeline = new TextPipeline();
    manager = new StreamingInsertionManager(pipeline, 50); // short interval for testing
  });

  it('should batch stable words according to stability rule and time interval', () => {
    // Update 1
    manager.processHypothesis({
      words: [{ text: 'TalkLock', startMs: 0, endMs: 200 }],
      endpoint: false,
    }, ctx, 1000);

    // Update 2 (matches update 1 -> stable)
    const res = manager.processHypothesis({
      words: [
        { text: 'TalkLock', startMs: 0, endMs: 200 },
        { text: 'live', startMs: 200, endMs: 400 },
      ],
      endpoint: false,
    }, ctx, 1060);

    // Should insert TalkLock once stable
    expect(res.shouldInsert).toBe(true);
    expect(res.segmentsToInsert.length).toBeGreaterThan(0);
    expect(res.segmentsToInsert[0].text).toContain('TalkLock');
  });
});
