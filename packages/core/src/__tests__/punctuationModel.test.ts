import { describe, it, expect } from 'vitest';
import { PunctuationModelStage } from '../punctuationModel.js';
import { Hypothesis } from '../contracts.js';

describe('PunctuationModelStage', () => {
  it('should process hypothesis and maintain word sequence unchanged', () => {
    const stage = new PunctuationModelStage(true);
    const hyp: Hypothesis = {
      words: [
        { text: 'hello', startMs: 0, endMs: 200 },
        { text: 'world', startMs: 250, endMs: 400 },
        { text: 'this', startMs: 450, endMs: 600 },
        { text: 'is', startMs: 650, endMs: 800 },
        { text: 'talklock', startMs: 850, endMs: 1000 },
      ],
      endpoint: true,
    };

    const segments = stage.process(hyp, { wordList: [] });
    expect(segments.length).toBe(5);
    // Verify word sequence (raw words) is unchanged
    const rawWords = segments.map((s) => s.raw.toLowerCase());
    expect(rawWords).toEqual(['hello', 'world', 'this', 'is', 'talklock']);
  });

  it('should bypass when disabled', () => {
    const stage = new PunctuationModelStage(false);
    const hyp: Hypothesis = {
      words: [
        { text: 'test', startMs: 0, endMs: 100 },
      ],
      endpoint: true,
    };
    const segments = stage.process(hyp, { wordList: [] });
    expect(segments.length).toBe(1);
    expect(segments[0].raw).toBe('test');
  });
});
