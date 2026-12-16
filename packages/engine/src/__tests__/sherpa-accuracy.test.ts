import { describe, it, expect } from 'vitest';
import { buildWords, SherpaRecognizer } from '../sherpa.js';

/**
 * Regression tests for the accuracy-audit fixes in sherpa.ts:
 *  - buildWords must use REAL native timestamps (seconds -> ms), never
 *    fabricated 50ms spacing, and must carry per-word confidence from
 *    ys_probs when present (and omit it when absent).
 *  - stop() must not re-emit a segment that was already finalized by an
 *    endpoint (duplicate insertion), but must emit a genuinely
 *    un-finalized tail.
 */
describe('buildWords (native timestamps + confidence)', () => {
  it('uses real timestamps and ys_probs-derived confidence', () => {
    const words = buildWords(
      {
        text: 'hello world',
        tokens: [' hello', ' world'],
        timestamps: [0.1, 0.5],
        ys_probs: [0.9, 0.4],
        words: [0.1, 0.5],
      },
      0
    );
    expect(words).toHaveLength(2);
    expect(words[0].text).toBe('hello');
    expect(words[0].startMs).toBeCloseTo(100);
    expect(words[0].endMs).toBeCloseTo(500);
    expect(words[0].conf).toBeCloseTo(0.9);
    expect(words[1].text).toBe('world');
    expect(words[1].startMs).toBeCloseTo(500);
    expect(words[1].conf).toBeCloseTo(0.4);
  });

  it('groups BPE subwords into one word with mean confidence', () => {
    // 'typescript' split as two BPE pieces; only the second piece carries
    // the space-boundary marker, so grouping must keep them together.
    const words = buildWords(
      {
        text: 'typescript',
        tokens: ['type', ' script'],
        timestamps: [0.2, 0.35],
        ys_probs: [0.8, 0.6],
        words: [0.2],
      },
      0
    );
    expect(words).toHaveLength(1);
    expect(words[0].text).toBe('typescript');
    expect(words[0].conf).toBeCloseTo(0.7);
  });

  it('omits confidence when probabilities are absent (never fabricates)', () => {
    const words = buildWords(
      { text: 'processed audio frame', tokens: [], timestamps: [], ys_probs: [], words: [] },
      1234
    );
    expect(words).toHaveLength(3);
    for (const w of words) {
      expect(w.conf).toBeUndefined();
      // Fallback only: every word gets the frame's tMs, not invented spacing.
      expect(w.startMs).toBe(1234);
    }
  });

  it('returns [] for empty text and handles {start,end} word objects', () => {
    expect(buildWords({ text: '   ' }, 0)).toEqual([]);
    const words = buildWords(
      {
        text: 'hi there',
        tokens: ['hi', ' there'],
        timestamps: [0.0, 0.3],
        ys_probs: [1.0, 1.0],
        words: [
          { start: 0.0, end: 0.3 },
          { start: 0.3, end: 0.6 },
        ],
      },
      0
    );
    expect(words[0].startMs).toBeCloseTo(0);
    expect(words[0].endMs).toBeCloseTo(300);
    expect(words[1].endMs).toBeCloseTo(600);
  });
});

describe('stop() duplicate-final suppression', () => {
  function makeRecognizer(getResultText: () => string, isEndpoint: () => boolean) {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    (recognizer as any).recognizer.getResult = () => ({ text: getResultText() });
    (recognizer as any).recognizer.isEndpoint = isEndpoint;
    (recognizer as any).recognizer.reset = () => {};
    recognizer.start();
    return recognizer;
  }

  const frame = (seq: number) => ({
    samples: new Float32Array(1600).fill(0.1),
    sampleRate: 16000 as const,
    tMs: seq * 100,
    seq,
  });

  it('does not re-emit the segment already finalized by an endpoint', () => {
    let endpoint = false;
    const recognizer = makeRecognizer(() => 'hello world', () => endpoint);
    const finals: string[] = [];
    recognizer.on('final', (h) => finals.push(h.words.map((w) => w.text).join(' ')));

    recognizer.push(frame(1)); // partial
    endpoint = true;
    recognizer.push(frame(2)); // endpoint final: 'hello world'
    expect(finals).toEqual(['hello world']);

    recognizer.stop(); // flush returns same text -> must NOT duplicate
    expect(finals).toEqual(['hello world']);
  });

  it('still emits a genuinely un-finalized tail on stop', () => {
    const recognizer = makeRecognizer(() => 'leftover tail', () => false);
    const finals: string[] = [];
    recognizer.on('final', (h) => finals.push(h.words.map((w) => w.text).join(' ')));

    recognizer.push(frame(1)); // partial only, no endpoint final emitted
    expect(finals).toEqual([]);

    recognizer.stop(); // un-finalized tail must be emitted exactly once
    expect(finals).toEqual(['leftover tail']);
  });
});
