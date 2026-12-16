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
    // Tier is set by the matcher and preserved by punctuation; raw keeps the
    // original ASR text for audit.
    expect(segments[1].tier).toBe('repaired');
    expect(segments[1].raw).toBe('typescrip');
    // A non-repaired word stays 'sure' (no manufactured repaired tiers).
    expect(segments[0].tier).toBe('sure');
  });
});
