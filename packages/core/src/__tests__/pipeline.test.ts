import { describe, it, expect, beforeEach } from 'vitest';
import { TextPipeline } from '../pipeline.js';
import { SessionContext } from '../contracts.js';

describe('TextPipeline', () => {
  let pipeline: TextPipeline;
  const ctx: SessionContext = {
    wordList: ['Kubernetes', 'TypeScript', 'Claude'],
  };

  beforeEach(() => {
    pipeline = new TextPipeline();
  });

  it('should process hypothesis through stability and wordlist repair', () => {
    // Two updates to stabilize words
    pipeline.process({
      words: [
        { text: 'please', startMs: 0, endMs: 200 },
        { text: 'typescrip', startMs: 200, endMs: 400 }, // typo
      ],
      endpoint: false,
    }, ctx);

    const segments = pipeline.process({
      words: [
        { text: 'please', startMs: 0, endMs: 200 },
        { text: 'typescrip', startMs: 200, endMs: 400 },
        { text: 'works', startMs: 400, endMs: 600 },
      ],
      endpoint: true,
    }, ctx);

    expect(segments.length).toBeGreaterThan(0);
    expect(segments[0].text).toBe('Please');
    // 'typescrip' repaired to 'TypeScript'
    expect(segments[1].text).toBe('TypeScript');
  });
});
