import { describe, it, expect } from 'vitest';
import { WhisperRecognizer, buildWordsFromWhisper, resolveWhisperModelDir, resolveWhisperPython, computeInferenceTimeoutMs, INFERENCE_TIMEOUT_CEILING_MS, FIRST_INFERENCE_TIMEOUT_FLOOR_MS } from '../whisper.js';
import { MockWhisperSidecar } from './mock-whisper-sidecar.js';

/**
 * Tests for the Whisper Small INT8 recognizer (Phase 2 replacement).
 * Covers: PCM buffering/limits, silence, async stop ordering, exactly-once
 * final, timestamps/confidence mapping, buffer release, failure handling,
 * no partials, describe()/diagnostics truthfulness, and fail-closed behavior.
 * NOTE: these tests use a mock sidecar; they do NOT prove real inference.
 * Real Whisper evidence is npm run diagnose + live acceptance (see plan).
 */

function frame(seq: number, samples = 1600, fill = 0.1): any {
  return {
    samples: new Float32Array(samples).fill(fill),
    sampleRate: 16000,
    tMs: seq * 100,
    seq,
  };
}

describe('buildWordsFromWhisper', () => {
  it('maps timestamps and conf (only when present)', () => {
    const words = buildWordsFromWhisper([
      { text: 'hello', startMs: 0, endMs: 300, conf: 0.9 },
      { text: 'world', startMs: 350, endMs: 700 },
    ]);
    expect(words).toHaveLength(2);
    expect(words[0]).toEqual({ text: 'hello', startMs: 0, endMs: 300, conf: 0.9 });
    expect(words[1].text).toBe('world');
    expect(words[1].startMs).toBe(350);
    expect(words[1].endMs).toBe(700);
    expect(words[1].conf).toBeUndefined();
  });

  it('trims text, drops empties, returns [] for empty input', () => {
    expect(buildWordsFromWhisper([])).toEqual([]);
    expect(buildWordsFromWhisper(null as any)).toEqual([]);
    const words = buildWordsFromWhisper([
      { text: '  hi  ', startMs: 0, endMs: 100 },
      { text: '   ', startMs: 100, endMs: 200 },
    ]);
    expect(words).toHaveLength(1);
    expect(words[0].text).toBe('hi');
  });
});

describe('WhisperRecognizer buffering & push validation', () => {
  it('buffers frames in memory and tracks seq gaps/duplicates', () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.start();
    rec.push(frame(1));
    rec.push(frame(2));
    rec.push(frame(2)); // duplicate: counted, NEVER buffered twice
    rec.push(frame(5)); // gap of 2 (seq 3,4 missing)
    const diag = rec.getDiagnostics();
    // Regression: previously the duplicate frame was buffered again,
    // duplicating its PCM (and words) in the concatenated utterance.
    expect(diag.totalFramesPushed).toBe(3);
    expect(diag.framesDelivered).toBe(3);
    expect(diag.framesDropped).toBe(1);
    expect(diag.frameDiagnostics.duplicateSeqs).toBe(1);
    expect(diag.frameDiagnostics.gapSeqs).toBe(2);
    expect(diag.bufferBounds.currentSamples).toBe(1600 * 3);
  });

  it('rejects invalid frames and wrong sample rate', () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.start();
    expect(() => rec.push(null as any)).toThrow(/must not be null/);
    expect(() => rec.push({ samples: new Float32Array(0), sampleRate: 16000, tMs: 0, seq: 1 } as any)).toThrow(/non-empty/);
    expect(() => rec.push({ samples: new Float32Array(10), sampleRate: 44100, tMs: 0, seq: 1 } as any)).toThrow(/Unsupported sampleRate/);
    expect(() => rec.push({ samples: new Float32Array(10), sampleRate: 16000, tMs: 0 } as any)).toThrow(/positive integer seq/);
    expect(() => rec.push({ samples: new Float32Array(10).fill(NaN), sampleRate: 16000, tMs: 0, seq: 1 } as any)).toThrow(/finite/);
    const diag = rec.getDiagnostics();
    expect(diag.framesRejected).toBeGreaterThan(0);
  });

  it('enforces the per-segment backstop (120s uncommitted) and rejects overflow frames', () => {
    // Continuous dictation (2026-12-15): sessions are unbounded, but the
    // UNCOMMITTED segment buffer is hard-bounded. With no sidecar attached
    // no commits can drain, so the backstop must still fire at 120 s.
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.start();
    const big = 16000 * 30; // 30s per frame
    rec.push(frame(1, big));
    rec.push(frame(2, big));
    rec.push(frame(3, big));
    rec.push(frame(4, big)); // 120s total: at the segment backstop, accepted
    expect(() => rec.push(frame(5, big))).toThrow(/Max utterance duration exceeded/);
  });

  it('drops frames pushed while not running', () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.push(frame(1));
    const diag = rec.getDiagnostics();
    expect(diag.framesDropped).toBe(1);
    expect(diag.bufferBounds.currentSamples).toBe(0);
  });
});

describe('WhisperRecognizer async finalization (stopAsync)', () => {
  it('emits exactly one final with endpoint=true and real timestamps/conf', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    const partials: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.on('partial', (h) => partials.push(h));
    rec.start();
    rec.push(frame(1));
    rec.push(frame(2));
    const hyp = await rec.stopAsync();
    // Phase 3 note: 0.2 s of audio is below the snapshot minimum (1.2 s), so
    // no partial is emitted here; snapshot partials are covered in
    // live-partials.test.ts.
    expect(partials).toHaveLength(0);
    expect(finals).toHaveLength(1); // exactly once
    expect(hyp.endpoint).toBe(true);
    expect(hyp.words).toHaveLength(2);
    expect(hyp.words[0].text).toBe('hello');
    expect(hyp.words[0].startMs).toBe(0);
    expect(hyp.words[0].endMs).toBe(300);
    expect(hyp.words[0].conf).toBeCloseTo(0.9);
    expect(mock.startCalls).toBe(1);
    expect(mock.stopCalls).toBe(1);
    // Buffers released after completion
    expect(rec.getDiagnostics().bufferBounds.currentSamples).toBe(0);
    expect(rec.getDiagnostics().bufferBounds.currentBuffers).toBe(0);
  });

  it('silence/empty input emits no words and no final callback', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ result: { text: '', words: [] } });
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    // no frames pushed at all
    const hyp = await rec.stopAsync();
    expect(hyp.words).toEqual([]);
    expect(hyp.endpoint).toBe(true);
    expect(finals).toHaveLength(0);
    // sidecar never invoked for empty buffer (no inference on silence)
    expect(mock.stopCalls).toBe(0);
  });

  it('second stopAsync after completion does not re-emit (exactly-once)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    rec.push(frame(1));
    await rec.stopAsync();
    await rec.stopAsync(); // buffers already released -> empty, no emit
    expect(finals).toHaveLength(1);
  });

  it('concurrent stopAsync calls join one in-flight finalization (idempotent stop)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ stopDelayMs: 60 });
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    rec.push(frame(1));
    const [a, b] = await Promise.all([rec.stopAsync(), rec.stopAsync()]);
    expect(a).toBe(b); // same shared promise result
    expect(finals).toHaveLength(1); // exactly one 'final' emission
    expect(mock.stopCalls).toBe(1); // exactly one inference
  });

  it('failed initialize() does not cache the rejection (retry succeeds)', async () => {
    const rec = new WhisperRecognizer(2, '/definitely/not/a/real/model/dir', 'python', { testEnvOverride: true });
    await expect(rec.initialize()).rejects.toThrow(/initialization failed/);
    // Second call must RETRY (not return the cached rejected promise):
    // it fails again with a FRESH attempt (initPromise cleared in catch).
    await expect(rec.initialize()).rejects.toThrow(/initialization failed/);
    expect(rec.isReadySync()).toBe(false);
  });

  it('stale finalization is discarded when a newer start() supersedes it', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ stopDelayMs: 60 });
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    rec.push(frame(1));
    const pending = rec.stopAsync();
    rec.start(); // newer session supersedes while inference runs
    await expect(pending).rejects.toThrow(/Stale/);
    expect(finals).toHaveLength(0); // never emitted into the new session
  });

  it('failure during stop releases buffers and propagates error', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ failOnStop: true });
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1));
    await expect(rec.stopAsync()).rejects.toThrow(/Mock inference failure/);
    const diag = rec.getDiagnostics();
    expect(diag.bufferBounds.currentSamples).toBe(0);
    expect(diag.nativeProcessingFailures).toBeGreaterThan(0);
  });

  it('new session after stop starts with clean buffers (no stale audio)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 1600));
    await rec.stopAsync();
    rec.start();
    expect(rec.getDiagnostics().bufferBounds.currentSamples).toBe(0);
    rec.push(frame(1, 800));
    expect(rec.getDiagnostics().bufferBounds.currentSamples).toBe(800);
    await rec.stopAsync();
    // Each session concatenated only its own audio (1600 then 800 samples).
    expect(mock.pushCalls.map((c) => c.length)).toEqual([1600, 800]);
  });
});

describe('WhisperRecognizer describe()/diagnostics truthfulness', () => {
  it('describe() reports whisper-small-int8 / small.en / 2 threads', () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const d = rec.describe();
    expect(d.kind).toBe('whisper-small-int8');
    expect(d.model).toBe('small.en');
    expect(d.threads).toBe(2);
    expect(d.version).toContain('faster-whisper');
  });

  it('diagnostics carry recognizer identity, buffer bounds, and no fabricated first-partial', () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    rec.setSidecarForTesting(new MockWhisperSidecar() as any);
    rec.start();
    rec.push(frame(1));
    const diag: any = rec.getDiagnostics();
    expect(diag.recognizer.kind).toBe('whisper-small-int8');
    expect(diag.recognizer.model).toBe('small.en');
    expect(diag.recognizer.computeType).toBe('int8');
    expect(diag.recognizer.device).toBe('cpu');
    // Phase 3: null until a snapshot partial is actually emitted (never
    // fabricated); 0.1 s audio is below the snapshot minimum.
    expect(diag.audioCaptureToFirstResultMs).toBeNull();
    expect(diag.bufferBounds.maxUtteranceMs).toBe(120_000);
    expect(diag.bufferBounds.maxUtteranceSamples).toBe(16000 * 120);
    expect(diag.bufferBounds.segmentTargetMs).toBe(20_000);
    expect(diag.bufferBounds.segmentMaxMs).toBe(30_000);
  });
});

describe('WhisperRecognizer recovery after sidecar timeout invalidation', () => {
  it('same instance re-initializes a fresh sidecar after stop-timeout invalidation and transcribes the next session exactly once', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock: any = new MockWhisperSidecar();
    let startCalls = 0;
    mock.start = async () => { startCalls++; mock.ready = true; };
    mock.isSidecarReady = () => mock.ready;
    rec.setSidecarForTesting(mock as any);
    // First call in stopSession throws a timeout-shaped error, then the
    // sidecar invalidates its session (like poisonSessionAfterStopTimeout).
    let firstStop = true;
    mock.stopSession = async (t?: number) => {
      mock.stopTimeouts.push(t);
      mock.stopCalls++;
      if (firstStop) {
        firstStop = false;
        mock.ready = false;
        mock.emit('session-invalidated', { reason: 'stop-timeout' });
        throw new Error('Request 7 (stop) timed out after 60000ms');
      }
      return { text: 'hello world', words: [
        { text: 'hello', startMs: 0, endMs: 300, conf: 0.9 },
        { text: 'world', startMs: 350, endMs: 700, conf: 0.8 },
      ] };
    };
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    // setSidecarForTesting marks the recognizer ready; reset to the genuine
    // uninitialized state so initialize() really calls sidecar.start().
    (rec as any).isReady = false;
    (rec as any).initPromise = null;
    mock.ready = false;
    // Initial initialize: starts sidecar once, caches readiness.
    await rec.initialize();
    expect(startCalls).toBe(1);
    expect(rec.isReadySync()).toBe(true);
    // Session 1: timeout poisons -> fail-closed, no final.
    rec.start();
    rec.push(frame(1, 1600));
    await expect(rec.stopAsync()).rejects.toThrow(/timed out after 60000ms/);
    expect(finals).toHaveLength(0);
    // Invalidation must have reset BOTH readiness and the cached promise.
    expect(rec.isReadySync()).toBe(false);
    expect((rec as any).initPromise).toBeNull();
    // Session 2 on the SAME recognizer instance: initialize() must start a
    // fresh sidecar (start call count increments) and transcribe.
    await rec.initialize();
    expect(startCalls).toBe(2);
    expect(rec.isReadySync()).toBe(true);
    rec.start();
    rec.push(frame(1, 1600));
    const hyp = await rec.stopAsync();
    expect(hyp.endpoint).toBe(true);
    expect(hyp.words).toHaveLength(2);
    expect(finals).toHaveLength(1); // exactly one final, from session 2
    expect(finals[0].words[0].text).toBe('hello');
  });

  it('concurrent initialize() remains single-flight (one sidecar start)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock: any = new MockWhisperSidecar();
    let startCalls = 0;
    let releaseStart!: () => void;
    const gate = new Promise<void>((r) => { releaseStart = r; });
    mock.start = async () => { startCalls++; await gate; mock.ready = true; };
    mock.isSidecarReady = () => mock.ready;
    rec.setSidecarForTesting(mock as any);
    // setSidecarForTesting marks ready; force the uninitialized state so the
    // single-flight path is genuinely exercised.
    (rec as any).isReady = false;
    (rec as any).initPromise = null;
    mock.ready = false;
    const a = rec.initialize();
    // async initialize() wraps returns in fresh outer promises, so prove
    // single-flight via the shared cached attempt + exactly one start call.
    const sharedAttempt = (rec as any).initPromise;
    expect(sharedAttempt).toBeDefined();
    const b = rec.initialize();
    const c = rec.initialize();
    expect((rec as any).initPromise).toBe(sharedAttempt); // same in-flight attempt
    expect(startCalls).toBe(1); // sidecar start invoked exactly once while pending
    releaseStart();
    await Promise.all([a, b, c]);
    expect(startCalls).toBe(1);
    expect(rec.isReadySync()).toBe(true);
  });
});

describe('computeInferenceTimeoutMs (bounded, duration-aware, first-inference safe)', () => {
  it('first inference: 60s cold-start floor beats the old ~21.9s budget for the 16.86s diagnose WAV', () => {
    // Confirmed failure: 16.86s audio, lastInferenceMs=0 -> old formula
    // max(0, 16860)+5000 = 21860ms expired while Python was transcribing.
    expect(computeInferenceTimeoutMs(16860, 0)).toBe(FIRST_INFERENCE_TIMEOUT_FLOOR_MS);
    expect(computeInferenceTimeoutMs(16860, 0)).toBe(60_000);
    expect(computeInferenceTimeoutMs(1000, 0)).toBe(60_000); // even tiny first audio
  });

  it('longer utterances: 2x audio duration + 5s once measured (60s utterance -> ceiling)', () => {
    expect(computeInferenceTimeoutMs(20000, 1000)).toBe(45_000); // max(20s*2+5s, 1s*2+5s)
    expect(computeInferenceTimeoutMs(60000, 1000)).toBe(INFERENCE_TIMEOUT_CEILING_MS); // 60s*2+5s=125s -> capped
    expect(computeInferenceTimeoutMs(60000, 0)).toBe(INFERENCE_TIMEOUT_CEILING_MS); // first + max utterance -> capped, never above
  });

  it('previously measured inference: 2x last inference + 5s can dominate the duration allowance', () => {
    expect(computeInferenceTimeoutMs(10000, 30000)).toBe(65_000); // max(25s, 65s)
    expect(computeInferenceTimeoutMs(10000, 5000)).toBe(25_000); // max(25s, 15s)
    // A measured (small) inference retires the first-inference floor:
    expect(computeInferenceTimeoutMs(1000, 100)).toBe(7_000); // max(7s, 5.2s); floor no longer applies
  });

  it('ceiling: never exceeds 120s and never unbounded, even for absurd inputs', () => {
    expect(computeInferenceTimeoutMs(60000, 1_000_000)).toBe(INFERENCE_TIMEOUT_CEILING_MS);
    expect(computeInferenceTimeoutMs(Number.NaN, 0)).toBe(FIRST_INFERENCE_TIMEOUT_FLOOR_MS); // sanitized, still floored
    expect(computeInferenceTimeoutMs(-5, -1)).toBe(FIRST_INFERENCE_TIMEOUT_FLOOR_MS);
    expect(INFERENCE_TIMEOUT_CEILING_MS).toBe(120_000);
  });

  it('stopAsync passes the computed budget to the sidecar (first inference)', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 16000)); // 1s of audio
    await rec.stopAsync();
    expect(mock.stopTimeouts).toEqual([FIRST_INFERENCE_TIMEOUT_FLOOR_MS]);
  });

  it('stopAsync budget uses measured inference after a completed session', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 16000));
    await rec.stopAsync();
    const measured = rec.getLastInferenceMs();
    expect(measured).toBeGreaterThan(0);
    rec.start();
    rec.push(frame(1, 16000));
    await rec.stopAsync();
    expect(mock.stopTimeouts[1]).toBe(computeInferenceTimeoutMs(1000, measured));
    expect(mock.stopTimeouts[1]).toBeLessThan(FIRST_INFERENCE_TIMEOUT_FLOOR_MS); // floor retired once measured
  });

  it('stopAsync budget is capped at the ceiling for a 60s utterance', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar();
    rec.setSidecarForTesting(mock as any);
    rec.start();
    rec.push(frame(1, 16000)); // prime a measured inference so the floor is retired
    await rec.stopAsync();
    rec.start();
    rec.push(frame(1, 16000 * 30));
    rec.push(frame(2, 16000 * 30)); // 60s total — the production maximum
    await rec.stopAsync();
    expect(mock.stopTimeouts[1]).toBe(INFERENCE_TIMEOUT_CEILING_MS);
  });

  it('inference timeout propagates fail-closed (no final emission, buffers released) and next session is clean', async () => {
    const rec = new WhisperRecognizer(2, undefined, undefined, { testEnvOverride: true });
    const mock = new MockWhisperSidecar({ failOnStop: true });
    // Simulate the sidecar's stop-timeout rejection shape.
    const origStop = mock.stopSession.bind(mock);
    mock.stopSession = async (t?: number) => { mock.stopTimeouts.push(t); mock.stopCalls++; throw new Error('Request 7 (stop) timed out after 60000ms'); };
    void origStop;
    rec.setSidecarForTesting(mock as any);
    const finals: any[] = [];
    rec.on('final', (h) => finals.push(h));
    rec.start();
    rec.push(frame(1, 1600));
    await expect(rec.stopAsync()).rejects.toThrow(/timed out after 60000ms/);
    expect(finals).toHaveLength(0); // never an empty successful transcript
    expect(rec.getDiagnostics().bufferBounds.currentSamples).toBe(0);
    expect(rec.getDiagnostics().nativeProcessingFailures).toBeGreaterThan(0);
    // Next session starts clean and can succeed on a healthy sidecar.
    const healthy = new MockWhisperSidecar();
    rec.setSidecarForTesting(healthy as any);
    rec.start();
    rec.push(frame(1, 1600));
    const hyp = await rec.stopAsync();
    expect(hyp.words).toHaveLength(2);
    expect(finals).toHaveLength(1);
  });
});

describe('runtime discovery (fail-closed, documented)', () => {
  it('model dir: explicit override wins, then TALKLOCK_WHISPER_MODEL_DIR', () => {
    expect(resolveWhisperModelDir('/explicit/models')).toBe('/explicit/models');
    const prev = process.env.TALKLOCK_WHISPER_MODEL_DIR;
    process.env.TALKLOCK_WHISPER_MODEL_DIR = '/env/models';
    try {
      expect(resolveWhisperModelDir(undefined)).toBe('/env/models');
    } finally {
      if (prev === undefined) delete process.env.TALKLOCK_WHISPER_MODEL_DIR;
      else process.env.TALKLOCK_WHISPER_MODEL_DIR = prev;
    }
  });

  it('python: explicit override wins, then TALKLOCK_WHISPER_PYTHON over the TALKLOCK_PYTHON alias', () => {
    expect(resolveWhisperPython('C:\\explicit\\python.exe')).toBe('C:\\explicit\\python.exe');
    const prevW = process.env.TALKLOCK_WHISPER_PYTHON;
    const prevP = process.env.TALKLOCK_PYTHON;
    process.env.TALKLOCK_WHISPER_PYTHON = 'C:\\whisper\\python.exe';
    process.env.TALKLOCK_PYTHON = 'C:\\alias\\python.exe';
    try {
      expect(resolveWhisperPython(undefined)).toBe('C:\\whisper\\python.exe');
      delete process.env.TALKLOCK_WHISPER_PYTHON;
      expect(resolveWhisperPython(undefined)).toBe('C:\\alias\\python.exe');
    } finally {
      if (prevW === undefined) delete process.env.TALKLOCK_WHISPER_PYTHON; else process.env.TALKLOCK_WHISPER_PYTHON = prevW;
      if (prevP === undefined) delete process.env.TALKLOCK_PYTHON; else process.env.TALKLOCK_PYTHON = prevP;
    }
  });

  it('initialize() fails closed with a clear error when the model is missing', async () => {
    const rec = new WhisperRecognizer(2, '/definitely/not/a/real/model/dir', 'python', { testEnvOverride: true });
    await expect(rec.initialize()).rejects.toThrow(/initialization failed/);
    expect(rec.isReadySync()).toBe(false);
  });
});
