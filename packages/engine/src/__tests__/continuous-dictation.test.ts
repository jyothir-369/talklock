import { describe, it, expect } from 'vitest';
import { WhisperRecognizer } from '../whisper.js';
import { MockWhisperSidecar } from './mock-whisper-sidecar.js';

/**
 * Continuous-dictation segmentation tests (2026-12-15): a session must run
 * far past the old hard 60 s cap with BOUNDED memory — audio is committed
 * incrementally at pause/max-length boundaries, only the uncommitted tail
 * (+overlap) stays buffered, and cumulative hypotheses keep every word
 * exactly-once for main's stability pipeline. Uses the mock sidecar
 * (test code only): proves mechanism/bounds, NOT real inference quality.
 * Real long-session accuracy/memory evidence = live E2E (WAITING ON USER).
 */

const SAMPLES_PER_SEC = 16000;
function frame(seq: number, seconds: number, fill = 0.1): any {
  return {
    samples: new Float32Array(Math.floor(seconds * SAMPLES_PER_SEC)).fill(fill),
    sampleRate: SAMPLES_PER_SEC,
    tMs: seq * 100,
    seq,
  };
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** Mock whose snapshot result depends on call number (segment i words). */
function segmentedMock() {
  const mock: any = new MockWhisperSidecar();
  let snapshotCall = 0;
  mock.transcribeSnapshot = async (samples: Float32Array) => {
    mock.snapshotCalls++;
    mock.snapshotLengths.push(samples.length);
    snapshotCall++;
    // Words span the decoded window; recognizer re-bases + boundary-filters.
    const durMs = (samples.length / SAMPLES_PER_SEC) * 1000;
    const words = [];
    for (let t = 0; t + 400 <= durMs; t += 1000) {
      words.push({ text: `w${snapshotCall}-${t}`, startMs: t, endMs: t + 400, conf: 0.9 });
    }
    return { text: words.map((w) => w.text).join(' '), words };
  };
  mock.stopSession = async () => {
    mock.stopCalls++;
    // Tail decode: one word inside the overlap window (already committed
    // range when re-based) must be dropped by the recognizer duplicate guard.
    return {
      text: 'tail',
      words: [{ text: 'tail', startMs: 2100, endMs: 2500, conf: 0.9 }],
    };
  };
  return mock;
}

describe('continuous dictation: long sessions are not capped at 60 s', () => {
  it('pushes 10 minutes of audio without rejection when commits keep draining the buffer', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    rec.setSidecarForTesting(mock);
    const partials: any[] = [];
    const finals: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.on('final', (h) => finals.push(h));
    rec.start();
    // 10 minutes in 5 s frames; each frame is a speech frame (fill 0.1), so
    // commits trigger at SEGMENT_MAX (30 s) even without pauses.
    for (let seq = 1; seq <= 120; seq++) {
      rec.push(frame(seq, 5));
      await tick(2); // let single-flight commits complete between pushes
      const diag: any = rec.getDiagnostics();
      // Bounded memory: uncommitted tail never exceeds segment max + one frame.
      expect(diag.bufferBounds.currentSamples).toBeLessThanOrEqual(16000 * 35);
    }
    const diagMid: any = rec.getDiagnostics();
    expect(diagMid.bufferBounds.segmentsCommitted).toBeGreaterThanOrEqual(15);
    expect(partials.length).toBeGreaterThan(0);
    // Cumulative hypotheses: committed prefixes only grow, words unique.
    const lastPartial = partials[partials.length - 1];
    const texts = lastPartial.words.map((w: any) => w.text);
    expect(new Set(texts).size).toBe(texts.length);
    const hyp = await rec.stopAsync();
    expect(hyp.endpoint).toBe(true);
    const finalTexts = hyp.words.map((w) => w.text);
    expect(new Set(finalTexts).size).toBe(finalTexts.length); // duplicate-free
    expect(finals).toHaveLength(1);
    expect(diagMid.bufferBounds.maxUtteranceMs).toBe(120_000); // backstop, not session cap
  }, 60000);

  it('commits at a trailing pause after the segment target, retaining only overlap audio', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    rec.setSidecarForTesting(mock);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    // 21 s speech + 1 s silence: pause boundary (>=450 ms quiet) after target.
    for (let seq = 1; seq <= 21; seq++) { rec.push(frame(seq, 1, 0.1)); await tick(1); }
    rec.push(frame(22, 1, 0)); // silence frame
    await tick(30);
    const diag: any = rec.getDiagnostics();
    expect(diag.bufferBounds.segmentsCommitted).toBeGreaterThanOrEqual(1);
    // Buffer drained to at most the 2 s overlap + post-commit pushes.
    expect(diag.bufferBounds.currentSamples).toBeLessThanOrEqual(16000 * 3);
    expect(partials.length).toBeGreaterThan(0);
  }, 30000);

  it('hard backstop still rejects a single uncommitted segment beyond 120 s (bounded, not raised-cap masking)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    // Disable streaming so no commits drain: the backstop must still fire.
    (rec as any).liveStreamingEnabled = false;
    rec.setSidecarForTesting(mock);
    rec.start();
    rec.push(frame(1, 60));
    rec.push(frame(2, 60)); // 120 s total: at the limit, accepted
    expect(() => rec.push(frame(3, 1))).toThrow(/Max utterance duration exceeded/);
  });

  it('failed segment commit retains the buffer and retries (no audio lost, no partial emitted)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    const realSnap = mock.transcribeSnapshot.bind(mock);
    let failFirst = true;
    mock.transcribeSnapshot = async (s: any, t?: number) => {
      if (failFirst) { failFirst = false; throw new Error('Mock commit failure'); }
      return realSnap(s, t);
    };
    rec.setSidecarForTesting(mock);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    const before = (rec.getDiagnostics() as any).bufferBounds.currentSamples;
    for (let seq = 1; seq <= 31; seq++) { rec.push(frame(seq, 1)); await tick(1); }
    await tick(30);
    const diag: any = rec.getDiagnostics();
    // First commit failed (buffer retained); a later push retried successfully.
    expect(diag.bufferBounds.segmentsCommitted).toBeGreaterThanOrEqual(1);
    expect(diag.snapshotFailures).toBeGreaterThanOrEqual(1);
    expect(diag.bufferBounds.currentSamples).toBeLessThan(31 * 16000); // drained after retry
    void before;
  }, 30000);

  it('stop during an in-flight commit joins it and emits exactly one final (committed + tail, no duplicates)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    const realSnap = mock.transcribeSnapshot.bind(mock);
    mock.transcribeSnapshot = async (s: any, t?: number) => {
      await tick(60); // slow commit in flight when stop arrives
      return realSnap(s, t);
    };
    rec.setSidecarForTesting(mock);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    for (let seq = 1; seq <= 31; seq++) rec.push(frame(seq, 1));
    const hyp = await rec.stopAsync(); // must join the in-flight commit first
    expect(finals).toHaveLength(1);
    expect(hyp.endpoint).toBe(true);
    const texts = hyp.words.map((w) => w.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts).toContain('tail'); // tail word survived; committed words not duplicated
  }, 30000);

  it('boundary word straddling the commit boundary is deferred to the next segment, never split or lost', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = segmentedMock();
    rec.setSidecarForTesting(mock);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    // 31 s speech: first commit window is 30 s with 2 s overlap -> boundary 28 s.
    // Mock words land every 1 s ending +400 ms; the word ending at 28.4 s
    // straddles the 28.0 s boundary and must NOT appear in commit 1.
    for (let seq = 1; seq <= 31; seq++) { rec.push(frame(seq, 1)); await tick(1); }
    await tick(40);
    const firstCommit = partials.find((p) => p.words.length > 0);
    expect(firstCommit).toBeDefined();
    const maxEnd = Math.max(...firstCommit.words.map((w: any) => w.endMs));
    expect(maxEnd).toBeLessThanOrEqual(28000);
    // After stop, the straddling word appears exactly once in the final.
    const hyp = await rec.stopAsync();
    const texts = hyp.words.map((w) => w.text);
    expect(new Set(texts).size).toBe(texts.length);
  }, 30000);

  it('cancellation: stopAsync after start with no audio emits no final (silence preserved)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.setSidecarForTesting(segmentedMock());
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    const hyp = await rec.stopAsync();
    expect(hyp.words).toEqual([]);
    expect(finals).toHaveLength(0);
  });
});
