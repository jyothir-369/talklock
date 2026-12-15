import { Recognizer, AudioFrame, Hypothesis, Word } from '@talklock/core';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { WhisperSidecar } from './whisper-sidecar.js';

/** Parent directory of the faster-whisper model (holds `small.en/` when present). */
export function defaultWhisperModelDirs(): string[] {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return [
    path.join(localAppData, 'TalkLock-Whisper-Models'),
    path.join(process.cwd(), 'models'),
    path.join(__dirname, '..', 'models'),
    path.join(__dirname, '../..', 'models'),
    path.join(__dirname, '../../..', 'models'),
  ];
}

/** Resolve the model directory: explicit override, env var, then conventional candidates. */
export function resolveWhisperModelDir(custom?: string): string {
  if (custom) return custom;
  if (process.env.TALKLOCK_WHISPER_MODEL_DIR) return process.env.TALKLOCK_WHISPER_MODEL_DIR;
  const candidates = defaultWhisperModelDirs();
  const hasModel = (d: string) =>
    fs.existsSync(path.join(d, 'small.en', 'model.bin')) || fs.existsSync(path.join(d, 'model.bin'));
  return candidates.find(hasModel) || candidates[0];
}

/** Resolve the Python interpreter: explicit override, env var, eval venv, then PATH name. */
export function resolveWhisperPython(custom?: string): string {
  if (custom) return custom;
  if (process.env.TALKLOCK_WHISPER_PYTHON) return process.env.TALKLOCK_WHISPER_PYTHON;
  if (process.env.TALKLOCK_PYTHON) return process.env.TALKLOCK_PYTHON; // accepted alias; whisper-specific var wins
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const evalVenvPython = path.join(localAppData, 'TalkLock-Whisper-Eval', 'venv', 'Scripts', 'python.exe');
  if (fs.existsSync(evalVenvPython)) return evalVenvPython;
  // Bare name: spawn() resolves via PATH; fail-closed errors surface at start.
  return process.platform === 'win32' ? 'python' : 'python3';
}

/**
 * Build Word[] from Whisper segment words.
 * Whisper words have text, startMs, endMs, conf (probability).
 * Only include conf when present; never fabricate.
 */
export function buildWordsFromWhisper(words: Array<{ text: string; startMs: number; endMs: number; conf?: number }>): Word[] {
  if (!words || words.length === 0) return [];

  return words
    .filter(w => w.text && w.text.trim())
    .map(w => {
      const result: Word = {
        text: w.text.trim(),
        startMs: w.startMs,
        endMs: w.endMs,
      };
      if (w.conf !== undefined && w.conf !== null && Number.isFinite(w.conf)) {
        result.conf = w.conf;
      }
      return result;
    });
}

/** Hard ceiling for a single inference wait: never unbounded, never above 120s. */
export const INFERENCE_TIMEOUT_CEILING_MS = 120_000;
/**
 * Allowance for the FIRST real CPU inference on a cold process (no measured
 * inference yet): ctranslate2 kernel warmup/JIT and cold caches can make the
 * first transcription far slower than the audio duration. Evidence: the
 * bundled 16.86s WAV was still transcribing when the old duration+5s budget
 * (~21.9s) expired. 60s gives that first run generous headroom while staying
 * strictly bounded.
 */
export const FIRST_INFERENCE_TIMEOUT_FLOOR_MS = 60_000;
/** Fixed per-request overhead allowance (stdin/stdout round-trip, scheduling). */
const INFERENCE_TIMEOUT_OVERHEAD_MS = 5_000;

/**
 * Bounded, duration-aware inference timeout.
 *
 *   timeout = min(120s, max(
 *     audioDurationMs * 2 + 5s,                     // worst-case RTF 2 for this utterance (utterances are capped at 60s, so this alone can reach the ceiling)
 *     lastInferenceMs > 0 ? lastInferenceMs * 2 + 5s : 0,  // only a previously MEASURED inference is trusted as a predictor
 *     lastInferenceMs <= 0 ? 60s : 0,                // first inference: cold-start floor (see above)
 *   ))
 *
 * A timeout can therefore fire only if inference exceeds 2x the audio
 * duration (or 2x the last measured inference), with at least 60s granted
 * to the first inference — and never later than the 120s ceiling.
 */
export function computeInferenceTimeoutMs(audioDurationMs: number, lastInferenceMs: number): number {
  const audioMs = Number.isFinite(audioDurationMs) && audioDurationMs > 0 ? audioDurationMs : 0;
  const lastMs = Number.isFinite(lastInferenceMs) && lastInferenceMs > 0 ? lastInferenceMs : 0;
  const durationAllowanceMs = audioMs * 2 + INFERENCE_TIMEOUT_OVERHEAD_MS;
  const measuredAllowanceMs = lastMs > 0 ? lastMs * 2 + INFERENCE_TIMEOUT_OVERHEAD_MS : 0;
  const firstInferenceAllowanceMs = lastMs === 0 ? FIRST_INFERENCE_TIMEOUT_FLOOR_MS : 0;
  return Math.min(
    INFERENCE_TIMEOUT_CEILING_MS,
    Math.max(durationAllowanceMs, measuredAllowanceMs, firstInferenceAllowanceMs),
  );
}

/**
 * Whisper Small INT8 recognizer implementing the existing Recognizer contract.
 * Phase 2 behavior: buffers audio in memory, transcribes on stop() (async).
 * Never emits partials; emits exactly one final Hypothesis with endpoint=true.
 * Silence/empty input emits no words and causes no insertion.
 */
export class WhisperRecognizer implements Recognizer {
  private sidecar: WhisperSidecar;
  private callbacks: { partial: ((h: Hypothesis) => void)[]; final: ((h: Hypothesis) => void)[] } = {
    partial: [],
    final: [],
  };
  private running = false;
  private audioBuffers: Float32Array[] = [];
  private totalSamples = 0;
  private readonly MAX_UTTERANCE_MS = 60_000;
  private readonly MAX_UTTERANCE_SAMPLES = 16000 * 60; // 60 seconds at 16kHz
  private threads: number;
  private modelDir: string;
  private pythonExecutable: string;

  // Diagnostics counters
  private totalFramesPushed = 0;
  private framesDelivered = 0;
  private framesRejected = 0;
  private nativeProcessingFailures = 0;
  private framesDropped = 0;
  private totalProcessingTimeMs = 0;
  private totalAudioDurationMs = 0;
  private sessionAudioDurationMs = 0;
  private sessionProcessingTimeMs = 0;
  private sessionFramesPushed = 0;
  private releaseToInsertionMs: number | null = null;
  private lastReceivedSeq = 0;
  private duplicateSeqs = 0;
  private gapSeqs = 0;
  private lastStage = 'idle';
  private lastPid = process.pid;
  private lastSessionId: number | null = null;

  // Local-only audio diagnostics (no audio retained or uploaded)
  private lastRms = 0;
  private lastPeak = 0;
  private clippingCount = 0;
  private clippedFramesCount = 0;
  private totalClippedSamples = 0;
  private lastSampleRate = 16000;

  private isReady = false;
  private initPromise: Promise<void> | null = null;
  private stopInFlight: Promise<Hypothesis> | null = null;
  private lastInferenceMs = 0;
  private sessionCounter = 0;
  private activeSessionToken = 0;

  constructor(threads = 2, customModelDir?: string, customPython?: string, options?: { testEnvOverride?: boolean }) {
    this.threads = threads;
    this.modelDir = resolveWhisperModelDir(customModelDir);
    this.pythonExecutable = resolveWhisperPython(customPython);

    // Create sidecar (does not start yet; initialize() loads the model).
    this.sidecar = new WhisperSidecar({
      modelDir: this.modelDir,
      threads: this.threads,
      pythonExecutable: this.pythonExecutable,
    });

    // Handle sidecar crashes
    this.sidecar.on('unexpected-exit', (info: any) => {
      console.error('[WhisperRecognizer] Sidecar crashed:', info);
      this.nativeProcessingFailures++;
      this.isReady = false;
      this.initPromise = null;
    });

    // Handle sidecar session invalidation (stop-timeout poisoning): the
    // sidecar has discarded its child and session state, so readiness and
    // the cached initialization promise MUST be reset together. The next
    // initialize() then starts a fresh sidecar on this same instance.
    // Clearing a settled cached promise here is safe; if an initialization
    // is genuinely in flight it still references the live attempt and
    // callers already holding it keep single-flight semantics.
    this.sidecar.on('session-invalidated', (info: any) => {
      console.error('[WhisperRecognizer] Sidecar session invalidated:', info);
      this.isReady = false;
      this.initPromise = null;
    });

    // In test environment, allow stub mode without real sidecar
    const isTestEnv = options?.testEnvOverride ?? (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
    if (isTestEnv) {
      // Will still try to start sidecar, but tests can set TALKLOCK_USE_STUBS
      // For unit tests that don't need real inference, they use mock sidecar
      console.warn('WhisperRecognizer: Operating in test environment. Sidecar will start lazily.');
    }
  }

  /**
   * Initializes the sidecar and loads the model.
   * Must be called before start() for real recognition.
   * Throws if model/runtime not found (fail-closed).
   */
  async initialize(): Promise<void> {
    if (this.isReady) return;
    if (this.initPromise) return this.initPromise;

    const attempt = (async () => {
      try {
        await this.sidecar.start();
        this.isReady = true;
        console.log('[WhisperRecognizer] Sidecar initialized and model loaded');
      } catch (err) {
        this.isReady = false;
        throw new Error(`WhisperRecognizer initialization failed: ${err}. Check model at ${this.modelDir} and Python at ${this.pythonExecutable}.`);
      }
    })();
    this.initPromise = attempt;
    // Clear the cache when THIS attempt settles — success AND failure alike.
    // On success isReady=true short-circuits initialize(). On invalidation
    // (sidecar poisoned after a stop timeout) 'session-invalidated' also
    // nulls the cache, so the next initialize() starts a fresh sidecar on
    // this same instance instead of returning a stale resolved promise.
    // Clearing only our own attempt (identity check) never wipes a newer
    // in-flight attempt started after invalidation. Concurrent callers
    // still share `attempt` (single-flight) while it is pending.
    void attempt.then(
      () => { if (this.initPromise === attempt) this.initPromise = null; },
      () => { if (this.initPromise === attempt) this.initPromise = null; },
    );

    return attempt;
  }

  /**
   * Checks if sidecar is ready (model loaded).
   */
  isReadySync(): boolean {
    return this.isReady && this.sidecar.isSidecarReady();
  }

  start(): void {
    // New session token: results finishing for an older token are stale and
    // must never be emitted into this session (see stopAsync staleness gate).
    this.sessionCounter++;
    this.activeSessionToken = this.sessionCounter;
    this.lastSessionId = this.sessionCounter;
    this.running = true;
    this.audioBuffers = [];
    this.totalSamples = 0;
    this.sessionAudioDurationMs = 0;
    this.sessionProcessingTimeMs = 0;
    this.sessionFramesPushed = 0;
    this.framesDelivered = 0;
    this.framesRejected = 0;
    this.nativeProcessingFailures = 0;
    this.framesDropped = 0;
    this.lastReceivedSeq = 0;
    this.duplicateSeqs = 0;
    this.gapSeqs = 0;
    this.lastStage = 'start';
    this.releaseToInsertionMs = null;
  }

  push(frame: AudioFrame): void {
    this.lastStage = 'push';
    if (!frame) {
      this.framesRejected++;
      throw new Error('AudioFrame must not be null or undefined');
    }
    if (!frame.samples) {
      this.framesRejected++;
      throw new Error('AudioFrame must contain valid samples');
    }
    if (!(frame.samples instanceof Float32Array)) {
      try {
        frame.samples = new Float32Array(frame.samples);
      } catch (err) {
        this.framesRejected++;
        throw new Error('AudioFrame samples must be convertible to Float32Array');
      }
    }
    if (frame.samples.length === 0) {
      this.framesRejected++;
      throw new Error('AudioFrame must contain valid non-empty samples');
    }
    if (typeof frame.sampleRate !== 'number' || frame.sampleRate <= 0) {
      this.framesRejected++;
      throw new Error('AudioFrame must specify valid sampleRate');
    }
    if (frame.sampleRate !== 16000) {
      this.framesRejected++;
      throw new Error(`Unsupported sampleRate ${frame.sampleRate}Hz (expected 16000Hz AudioContext sample rate)`);
    }
    this.lastSampleRate = frame.sampleRate;

    if (frame.seq === undefined || typeof frame.seq !== 'number' || !Number.isInteger(frame.seq) || frame.seq <= 0) {
      this.framesRejected++;
      throw new Error('AudioFrame must specify valid positive integer seq');
    }
    const seq = frame.seq;

    const isDuplicate = seq <= this.lastReceivedSeq;
    if (isDuplicate) {
      this.duplicateSeqs++;
    } else if (seq > this.lastReceivedSeq + 1) {
      this.gapSeqs += (seq - this.lastReceivedSeq - 1);
    }
    this.lastReceivedSeq = Math.max(this.lastReceivedSeq, seq);

    if (!this.running) {
      this.framesDropped++;
      return;
    }
    if (isDuplicate) {
      // Counted above, but never buffered twice: re-delivering the same PCM
      // would duplicate words in the transcript. (Sherpa buffers duplicates
      // because it streams; Whisper concatenates, so duplicates corrupt.)
      this.framesDropped++;
      return;
    }

    // Validate samples and compute diagnostics
    let sumSq = 0;
    let peak = 0;
    let clippedInFrame = false;
    let frameClippedSamples = 0;

    for (let i = 0; i < frame.samples.length; i++) {
      const val = frame.samples[i];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        this.framesRejected++;
        throw new Error('AudioFrame samples must be finite numbers');
      }
      sumSq += val * val;
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
      if (abs >= 1.0) {
        clippedInFrame = true;
        frameClippedSamples++;
        this.totalClippedSamples++;
      }
    }
    this.lastRms = Math.sqrt(sumSq / frame.samples.length);
    this.lastPeak = peak;
    if (clippedInFrame) {
      this.clippingCount++;
      this.clippedFramesCount++;
    }

    const frameDurationMs = (frame.samples.length / frame.sampleRate) * 1000;

    // Enforce max utterance limits
    if (this.totalSamples + frame.samples.length > this.MAX_UTTERANCE_SAMPLES) {
      const errMsg = `Max utterance duration exceeded (${this.MAX_UTTERANCE_MS}ms). Rejecting frame seq ${seq}.`;
      this.framesRejected++;
      throw new Error(errMsg);
    }

    // Buffer audio in memory only
    this.audioBuffers.push(new Float32Array(frame.samples));
    this.totalSamples += frame.samples.length;
    this.totalFramesPushed++;
    this.sessionFramesPushed++;
    this.framesDelivered++;
    this.totalAudioDurationMs += frameDurationMs;
    this.sessionAudioDurationMs += frameDurationMs;
    this.lastStage = 'push-delivered';
  }

  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void {
    this.callbacks[event].push(cb);
  }

  /**
   * Asynchronously finalizes recognition.
   * Buffers are released after completion/error.
   * Emits exactly one final Hypothesis with endpoint=true (or none for silence).
   * This method is async; callers must await it before sending stop-complete.
   */
  async stopAsync(): Promise<Hypothesis> {
    // Stop-idempotency / race hardening: concurrent callers join the SAME
    // in-flight finalization (one sidecar inference, one 'final' emission)
    // instead of racing two inferences over shared buffers or emitting twice.
    if (this.stopInFlight) {
      return this.stopInFlight;
    }
    const token = this.activeSessionToken;
    this.stopInFlight = this.doStopAsync(token).finally(() => {
      this.stopInFlight = null;
    });
    return this.stopInFlight;
  }

  private async doStopAsync(token: number): Promise<Hypothesis> {
    const tStop = performance.now();
    this.running = false;
    this.lastStage = 'stop-async-start';

    try {
      // Ensure sidecar is ready
      if (!this.isReadySync()) {
        // Try to initialize lazily
        try {
          await this.initialize();
        } catch (err) {
          this.nativeProcessingFailures++;
          console.error('[WhisperRecognizer] Sidecar not ready and initialization failed:', err);
          throw err;
        }
      }

      // Staleness gate: a newer start() superseded this finalization.
      if (token !== this.activeSessionToken) {
        this.audioBuffers = [];
        this.totalSamples = 0;
        throw new Error('Stale Whisper finalization discarded (session superseded before inference started)');
      }

      // Concatenate buffered audio
      if (this.audioBuffers.length === 0 || this.totalSamples === 0) {
        // Silence/empty input: emit no words, no final hypothesis
        this.lastStage = 'stop-empty';
        this.releaseToInsertionMs = performance.now() - tStop;
        return { words: [], endpoint: true };
      }

      // Concatenate audio
      const concatenated = new Float32Array(this.totalSamples);
      let offset = 0;
      for (const buf of this.audioBuffers) {
        concatenated.set(buf, offset);
        offset += buf.length;
      }
      // Release buffers immediately after concatenation (frees memory)
      this.audioBuffers = [];
      this.totalSamples = 0;
      const audioDurationMs = (concatenated.length / 16000) * 1000;

      // Bounded, duration-aware inference timeout (never unbounded, capped
      // at 120s). The first real inference gets a conservative 60s cold-start
      // floor: the old max(lastInferenceMs*2, audioDurationMs)+5s budget was
      // ~21.9s for the 16.86s diagnose WAV and expired mid-transcription.
      const inferenceBudgetMs = computeInferenceTimeoutMs(audioDurationMs, this.lastInferenceMs);

      // Send to sidecar for transcription. One concatenated push: the sidecar
      // buffers it internally and holds no user audio beyond this session.
      // An inference timeout here poisons the sidecar session (see
      // WhisperSidecar.stopSession): buffered audio is discarded and the
      // child is restarted bounded, so no stale/late response or partial
      // session state can leak into the next recognition — and the error
      // propagates fail-closed (never an empty successful transcript).
      await this.sidecar.startSession();
      await this.sidecar.pushFrame(concatenated, 0, 1);
      const result = await (this.sidecar.stopSession as any).call(this.sidecar, inferenceBudgetMs);

      this.lastStage = 'stop-transcribed';
      this.releaseToInsertionMs = performance.now() - tStop;
      const processingTime = this.releaseToInsertionMs;
      this.lastInferenceMs = processingTime; // per-inference figure (never cumulative)
      this.totalProcessingTimeMs += processingTime;
      this.sessionProcessingTimeMs += processingTime;

      // Staleness gate after inference: if a newer start() superseded this
      // session while inference ran, discard the result — never emit a
      // previous session's words into the new session.
      if (token !== this.activeSessionToken) {
        throw new Error('Stale Whisper finalization discarded (session superseded during inference)');
      }

      // Build words from Whisper result
      const words = buildWordsFromWhisper(result.words);

      // If no words (silence), return empty hypothesis without emitting
      if (words.length === 0) {
        return { words: [], endpoint: true };
      }

      const hypothesis: Hypothesis = {
        words,
        endpoint: true,
      };

      // Emit final exactly once
      this.callbacks.final.forEach((cb) => cb(hypothesis));

      return hypothesis;

    } catch (err) {
      this.nativeProcessingFailures++;
      this.lastStage = 'stop-error';
      console.error('[WhisperRecognizer] Error during async stop:', err);
      // Release buffers on error
      this.audioBuffers = [];
      this.totalSamples = 0;
      throw err;
    } finally {
      // Always release buffers
      this.audioBuffers = [];
      this.totalSamples = 0;
    }
  }

  /**
   * Synchronous stop for interface compatibility.
   * NOTE: For Whisper, use stopAsync() to get correct async behavior.
   * This sync version is a no-op that just marks running=false; the actual
   * transcription happens in stopAsync(). Callers must use stopAsync().
   * @deprecated Use stopAsync() instead.
   */
  stop(): void {
    this.running = false;
    this.lastStage = 'stop-sync-deprecated';
    // Buffers are released in stopAsync(); if caller uses sync stop only,
    // buffers remain until stopAsync is called. This is intentional to
    // prevent silent data loss - workers must await stopAsync.
  }

  describe(): { kind: string; model: string; version: string; threads: number } {
    return {
      kind: 'whisper-small-int8',
      model: 'small.en',
      version: 'faster-whisper 1.2.1',
      threads: this.threads,
    };
  }

  getDiagnostics() {
    const rtf = this.totalAudioDurationMs > 0 ? this.totalProcessingTimeMs / this.totalAudioDurationMs : 0;
    const sessionRtf = this.sessionAudioDurationMs > 0 ? this.sessionProcessingTimeMs / this.sessionAudioDurationMs : 0;
    const sidecarDiag = this.sidecar.getDiagnosticsSnapshot();

    return {
      // Core fields (compatible with SherpaRecognizer diagnostics shape)
      totalFramesPushed: this.totalFramesPushed,
      framesDelivered: this.framesDelivered,
      framesRejected: this.framesRejected,
      nativeProcessingFailures: this.nativeProcessingFailures,
      framesDropped: this.framesDropped,
      totalProcessingTimeMs: this.totalProcessingTimeMs,
      totalAudioDurationMs: this.totalAudioDurationMs,
      avgFrameTimeMs: this.totalFramesPushed > 0 ? this.totalProcessingTimeMs / this.totalFramesPushed : 0,
      realTimeFactor: rtf,
      sessionMetrics: {
        sessionAudioDurationMs: this.sessionAudioDurationMs,
        sessionProcessingTimeMs: this.sessionProcessingTimeMs,
        sessionFramesPushed: this.sessionFramesPushed,
        sessionRealTimeFactor: sessionRtf,
      },
      // Batch mode: no first-partial (do not fabricate)
      audioCaptureToFirstResultMs: null,
      releaseToInsertionMs: this.releaseToInsertionMs,
      threads: this.threads,
      frameDiagnostics: {
        lastReceivedSeq: this.lastReceivedSeq,
        duplicateSeqs: this.duplicateSeqs,
        gapSeqs: this.gapSeqs,
        droppedFrames: this.framesDropped,
        lastStage: this.lastStage,
        lastPid: this.lastPid,
        lastSessionId: this.lastSessionId,
      },
      audioStats: {
        lastRms: this.lastRms,
        lastPeak: this.lastPeak,
        clippingCount: this.clippingCount,
        clippedFramesCount: this.clippedFramesCount,
        totalClippedSamples: this.totalClippedSamples,
        sampleRate: this.lastSampleRate,
      },
      // Whisper-specific diagnostics
      recognizer: {
        kind: 'whisper-small-int8',
        model: 'small.en',
        runtime: 'faster-whisper',
        version: '1.2.1',
        computeType: 'int8',
        device: 'cpu',
        threads: this.threads,
        modelDir: this.modelDir,
        pythonExecutable: this.pythonExecutable,
        isReady: this.isReadySync(),
        lastInferenceMs: this.lastInferenceMs,
        sidecar: sidecarDiag,
      },
      bufferBounds: {
        maxUtteranceMs: this.MAX_UTTERANCE_MS,
        maxUtteranceSamples: this.MAX_UTTERANCE_SAMPLES,
        currentSamples: this.totalSamples,
        currentBuffers: this.audioBuffers.length,
      },
    };
  }

  /**
   * Shutdown the sidecar.
   */
  async shutdown(): Promise<void> {
    this.stopInFlight = null;
    this.initPromise = null;
    await this.sidecar.shutdown();
    this.isReady = false;
  }

  /** Last single-inference processing time (ms); 0 until first stopAsync. */
  getLastInferenceMs(): number {
    return this.lastInferenceMs;
  }

  /**
   * For testing: inject mock sidecar.
   */
  setSidecarForTesting(sidecar: WhisperSidecar): void {
    this.sidecar = sidecar;
    this.isReady = true;
    this.initPromise = null;
    // Re-wire invalidation: a test-injected sidecar that poisons its
    // session must reset this recognizer exactly like the production one.
    sidecar.on('session-invalidated', (info: any) => {
      if (this.sidecar !== sidecar) return; // stale injected sidecar: ignore
      console.error('[WhisperRecognizer] Sidecar session invalidated:', info);
      this.isReady = false;
      this.initPromise = null;
    });
  }

  /**
   * For testing: get sidecar instance.
   */
  getSidecar(): WhisperSidecar {
    return this.sidecar;
  }
}