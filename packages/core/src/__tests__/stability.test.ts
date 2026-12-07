import { describe, it, expect, beforeEach } from 'vitest';
import { StabilityEngine } from '../stability.js';

describe('StabilityEngine', () => {
  let engine: StabilityEngine;

  beforeEach(() => {
    engine = new StabilityEngine();
  });

  it('should release words only after two consecutive matching updates', () => {
    // Update 1
    const res1 = engine.process({
      words: [
        { text: 'Kubernetes', startMs: 0, endMs: 200 },
        { text: 'cluster', startMs: 200, endMs: 400 },
      ],
      endpoint: false,
    });
    expect(res1).toHaveLength(0); // Nothing stable yet on first update

    // Update 2 (matches update 1)
    const res2 = engine.process({
      words: [
        { text: 'Kubernetes', startMs: 0, endMs: 200 },
        { text: 'cluster', startMs: 200, endMs: 400 },
        { text: 'deployment', startMs: 400, endMs: 600 },
      ],
      endpoint: false,
    });
    expect(res2).toHaveLength(2);
    expect(res2[0].text).toBe('Kubernetes');
    expect(res2[1].text).toBe('cluster');
  });

  it('should handle flickering words that do not stabilize immediately', () => {
    // Update 1
    engine.process({
      words: [
        { text: 'TypeScript', startMs: 0, endMs: 200 },
        { text: 'code', startMs: 200, endMs: 400 },
      ],
      endpoint: false,
    });

    // Update 2 (flicker on second word: 'code' -> 'build')
    const res2 = engine.process({
      words: [
        { text: 'TypeScript', startMs: 0, endMs: 200 },
        { text: 'build', startMs: 200, endMs: 400 },
      ],
      endpoint: false,
    });
    expect(res2).toHaveLength(1); // Only 'TypeScript' stabilized (matched across updates 1 & 2)
    expect(res2[0].text).toBe('TypeScript');

    // Update 3 ('build' repeats)
    const res3 = engine.process({
      words: [
        { text: 'TypeScript', startMs: 0, endMs: 200 },
        { text: 'build', startMs: 200, endMs: 400 },
        { text: 'works', startMs: 400, endMs: 600 },
      ],
      endpoint: false,
    });
    expect(res3).toHaveLength(1); // 'build' now stable
    expect(res3[0].text).toBe('build');
  });

  it('should release all remaining words on endpoint', () => {
    engine.process({
      words: [
        { text: 'Claude', startMs: 0, endMs: 200 },
      ],
      endpoint: false,
    });

    const res = engine.process({
      words: [
        { text: 'Claude', startMs: 0, endMs: 200 },
        { text: 'assistant', startMs: 200, endMs: 400 },
      ],
      endpoint: true,
    });
    expect(res).toHaveLength(2);
    expect(res[0].text).toBe('Claude');
    expect(res[1].text).toBe('assistant');
  });
});
