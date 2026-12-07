import { describe, it, expect } from 'vitest';
import { TextPipeline } from '../pipeline.js';
import { SessionContext } from '../contracts.js';

describe('Conformance Suite', () => {
  it('should process conformance test sentences successfully through the pipeline', () => {
    const pipeline = new TextPipeline();
    const ctx: SessionContext = {
      wordList: ['Kubernetes', 'TypeScript', 'Claude', 'Electron', 'AudioWorklet', 'uiohook-napi'],
    };

    const testSentences = [
      ['Kubernetes', 'cluster', 'deployment'],
      ['TypeScript', 'function', 'Claude'],
    ];

    for (const sentence of testSentences) {
      pipeline.reset();
      // Feed twice to stabilize
      pipeline.process({
        words: sentence.map((w, idx) => ({ text: w, startMs: idx * 200, endMs: (idx + 1) * 200 })),
        endpoint: false,
      });
      const segments = pipeline.process({
        words: sentence.map((w, idx) => ({ text: w, startMs: idx * 200, endMs: (idx + 1) * 200 })),
        endpoint: true,
      });

      expect(segments.length).toBe(sentence.length);
      expect(segments[0].text.toLowerCase()).toBe(sentence[0].toLowerCase());
    }
  });
});
