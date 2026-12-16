import { describe, it, expect } from 'vitest';
import { WhisperRecognizer } from '../whisper.js';
import { MockWhisperSidecar } from './mock-whisper-sidecar.js';

/**
 * Phase 3 live-partial tests for WhisperRecognizer.
 *
 * Uses the shared MockWhisperSidecar test double (test code only). These tests
 * prove the SNAPSHOT MECHANISM (gating, single-flight, trailing-word holdback,
 * fail-soft, stale-session discard, stop ordering) — they do NOT prove real
 * inference quality. Real evidence: `npm run diagnose` + live microphone
 * acceptance with the real sidecar (WAITING ON USER).
 *
 * NOTE: partial emission is asynchronous (snapshot inference resolves later);
 * tests await a macrotask tick to observe emissions.
 */

function frame(seq: number, samples = 1600, fill = 0.1): any {
  return {
    samples: new Float32Array(samples).fill(fill),
    sampleRate: 16000,
    tMs: seq * 100,
    seq,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('WhisperRecognizer Phase 3 snapshot partials', () => {
  it('emits a non-endpoint partial with the trailing word held back, then exactly one final', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({
      partialResult: {
        text: 'hello world again',
        words: [
          { text: 'hello', startMs: 0, endMs: 300, conf: 0.9 },
          { text: 'world', startMs: 350, endMs: 700, conf: 0.8 },
          { text: 'again', startMs: 750, endMs: 1000, conf: 0.7 },
        ],
      },
      result: {
        text: 'hello world again now',
        words: [
          { text: 'hello', startMs: 0, endMs: 300, conf: 0.9 },
          { text: 'world', startMs: 350, endMs: 700, conf: 0.8 },
          { text: 'again', startMs: 750, endMs: 1000, conf: 0.7 },
          { text: 'now', startMs: 1050, endMs: 1300, conf: 0.6 },
        ],
      },
    });
    rec.setSidecarForTesting(mock as any);
    const partials: any[] = [];
    const finals: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.on('final', (h) => finals.push(h));

    rec.start();
    // 19200 samples = 1.2 s of audio -> meets the snapshot minimum.
    rec.push(frame(1, 19200));
    await tick();

    expect(mock.snapshotCalls).toBe(1);
    expect(partials).toHaveLength(1);
    expect(partials[0].endpoint).toBe(false);
    // Trailing word ('again') is held back from partials.
    expect(partials[0].words.map((w: any) => w.text)).toEqual(['hello', 'world']);

    const hyp = await rec.stopAsync();
    expect(hyp.endpoint).toBe(true);
    expect(hyp.words.map((w: any) => w.text)).toEqual(['hello', 'world', 'again', 'now']);
    expect(finals).toHaveLength(1);
    // No partial after the final.
    expect(partials).toHaveLength(1);
  });

  it('does not snapshot below the minimum audio (short utterances stay batch-only)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    rec.push(frame(1, 1600)); // 0.1 s
    await tick();
    expect(mock.snapshotCalls).toBe(0);
    expect(partials).toHaveLength(0);
    await rec.stopAsync();
  });

  it('single-flight: a second snapshot is never started while one is in flight', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ snapshotDelayMs: 80 });
    rec.setSidecarForTesting(mock as any);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    rec.push(frame(1, 19200)); // snapshot 1 starts (80 ms)
    rec.push(frame(2, 16000)); // more audio while in flight -> no new snapshot
    rec.push(frame(3, 16000));
    await new Promise((r) => setTimeout(r, 120));
    expect(mock.snapshotCalls).toBe(1);
    // Default mock returns both words; WhisperRecognizer holds back 'world', leaving ['hello'].
    // the two-update rule requires a SECOND agreeing update before release,
    // so the core pipeline holds it (no partial is emitted to the pipeline
    // consumer yet — but the recognizer DID emit one partial callback).
    expect(partials).toHaveLength(1);
    await rec.stopAsync();
  });

  it('growth gate: snapshots require new audio since the last attempt', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 19200)); // 1.2 s -> snapshot 1
    await tick();
    expect(mock.snapshotCalls).toBe(1);
    rec.push(frame(2, 1600)); // +0.1 s (< 0.8 s growth) -> no snapshot
    await tick();
    expect(mock.snapshotCalls).toBe(1);
    rec.push(frame(3, 16000)); // +1.0 s more (> growth) -> snapshot 2
    await tick();
    expect(mock.snapshotCalls).toBe(2);
    await rec.stopAsync();
  });

  it('fail-soft: a snapshot failure skips the update but never breaks the final', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ failOnSnapshot: true });
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    const partials: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    rec.push(frame(1, 19200));
    await tick();
    expect(mock.snapshotCalls).toBe(1);
    expect(partials).toHaveLength(0);
    const diag = rec.getDiagnostics();
    expect(diag.snapshotFailures).toBe(1);
    expect(diag.partialsEmitted).toBe(0);
    const hyp = await rec.stopAsync();
    expect(hyp.words).toHaveLength(2);
    expect(finals).toHaveLength(1);
  });

  it('stale snapshot from a superseded session is discarded (never emitted into the new session)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ snapshotDelayMs: 60 });
    rec.setSidecarForTesting(mock as any);
    const partials: any[] = [];
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    rec.push(frame(1, 19200)); // snapshot starts (60 ms)
    rec.start(); // NEW session supersedes immediately
    await new Promise((r) => setTimeout(r, 120));
    expect(partials).toHaveLength(0); // stale result discarded
    expect(rec.getDiagnostics().partialsEmitted).toBe(0);
  });

  it('stopAsync joins an in-flight snapshot: no partial after the final, final unaffected', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ snapshotDelayMs: 60 });
    rec.setSidecarForTesting(mock as any);
    const events: string[] = [];
    rec.on('partial', () => events.push('partial'));
    rec.on('final', () => events.push('final'));
    rec.start();
    rec.push(frame(1, 19200)); // snapshot in flight (60 ms)
    const hyp = await rec.stopAsync(); // must join the snapshot first
    expect(hyp.words).toHaveLength(2);
    // Order: partial (joined snapshot emitted before stop began? token still
    // current, stopInFlight set AFTER join — the snapshot callback checks
    // stopInFlight at emission; either way 'final' is last and exactly once).
    expect(events.filter((e) => e === 'final')).toHaveLength(1);
    expect(events[events.length - 1]).toBe('final');
    await tick();
    expect(events.filter((e) => e === 'final')).toHaveLength(1);
  });

  it('diagnostics report live-streaming state truthfully (no fabricated first-partial)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 1600)); // below snapshot minimum: nothing emitted
    const diag: any = rec.getDiagnostics();
    expect(diag.liveStreamingEnabled).toBe(true);
    expect(diag.audioCaptureToFirstResultMs).toBeNull(); // not yet measured
    expect(diag.partialsEmitted).toBe(0);
    await rec.stopAsync();
    expect(rec.getDiagnostics().bufferBounds.currentSamples).toBe(0);
  });
});
