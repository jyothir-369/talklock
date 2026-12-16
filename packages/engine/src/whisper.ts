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
 * Emits exactly one final Hypothesis with endpoint=true.
 * Silence/empty input emits no words and causes no insertion.
 *
 * Phase 3 (Live Flow): additionally emits NON-endpoint partial hypotheses from
 * serialized, single-flight snapshot transcriptions of the audio accumulated
 * so far (Whisper has no intrinsic streaming; snapshots are stateless
 * re-decodes that never mutate the session buffer used for the final). The
 * trailing word of every partial is held back (dropped) because it is still
 * being spoken and its text/timing is the most likely to flicker — this is
 * what lets the core two-update stable-word rule work on real agreement.
 * Snapshots are fail-soft: a snapshot failure skips that update (the final
 * transcript is never affected). Disabled by TALKLOCK_LIVE_STREAMING=false
 * (restores exact Phase 2 batch-only behavior). A snapshot in flight is
 * joined (never duplicated) by doStopAsync, which waits for it before the
 * final inference so the sidecar's JSONL stays strictly ordered.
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
  /**
   * Continuous-dictation segmentation (2026-12-15). The old hard 60 s
   * utterance cap rejected frames mid-dictation. Instead, audio is decoded
   * and COMMITTED incrementally at safe boundaries (detected pause or a
   * maximum segment length): committed words are emitted as cumulative
   * hypotheses with absolute timestamps, and only the uncommitted tail plus
   * a short overlap carry stays buffered. Memory is therefore bounded by
   * the segment window (~20 s target, 120 s hard backstop), NOT by session
   * length — a 10-minute (or longer) session keeps the same footprint.
   * See SEGMENT_* constants and maybeCommitSegment() below.
   */
  private readonly MAX_UTTERANCE_MS = 120_000; // hard backstop per UNCOMMITTED segment (not per session)
  private readonly MAX_UTTERANCE_SAMPLES = 16000 * 120;
  /** Committed-segment target length once a pause boundary is available. */
  private readonly SEGMENT_TARGET_MS = 20_000;
  /** Commit even without a pause once audio exceeds this (no pause detected). */
  private readonly SEGMENT_MAX_MS = 30_000;
  /** Trailing silence that marks a safe commit boundary. */
  private readonly SEGMENT_PAUSE_MS = 450;
  /** Overlap audio carried into the next segment for boundary context. */
  private readonly SEGMENT_OVERLAP_MS = 2_000;
  /** Segments committed this session (diagnostics). */
  private segmentsCommitted = 0;
  /** Absolute sample offset of audioBuffers[0] within the session timeline. */
  private bufferStartSample = 0;
  /** Committed words: tracker independent of the stability engine in main. */
  private committedWords: Word[] = [];
  /** Absolute ms at which the committed timeline currently ends. */
  private committedEndMs = 0;
  /** Sample offset (session timeline) up to which audio was already decoded. */
  private decodedUpToSample = 0;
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

  // Phase 3 live-partial snapshot state. Env-gated (default on); set
  // TALKLOCK_LIVE_STREAMING=false to restore Phase 2 batch-only behavior.
  private readonly liveStreamingEnabled =
    process.env.TALKLOCK_LIVE_STREAMING !== 'false';
  private snapshotInFlight: Promise<void> | null = null;
  /** In-flight segment commit (continuous dictation); single-flight with snapshots. */
  private commitInFlight: Promise<void> | null = null;
  private lastSnapshotSamples = 0;
  private partialsEmitted = 0;
  private snapshotFailures = 0;
  private firstPartialMs: number | null = null;
  /** Minimum accumulated audio (ms) before the first snapshot is attempted. */
  private readonly SNAPSHOT_MIN_AUDIO_MS = 1200;
  /** New-audio growth (ms) required between snapshots (bounds CPU cost). */
  private readonly SNAPSHOT_GROWTH_MS = 800;
  /** performance.now() at the latest start() (capture-to-first-result epoch). */
  private sessionStartPerfMs = 0;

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
    // Phase 3: reset live-partial snapshot state for the new session. An
    // in-flight snapshot from a previous session is token-guarded (below)
    // and will discard its result; never emit it into this session.
    this.segmentsCommitted = 0;
    this.bufferStartSample = 0;
    this.committedWords = [];
    this.committedEndMs = 0;
    this.decodedUpToSample = 0;
    this.commitInFlight = null;
    this.lastSnapshotSamples = 0;
    this.snapshotInFlight = null;
    this.lastSnapshotSamples = 0;
    this.partialsEmitted = 0;
    this.snapshotFailures = 0;
    this.firstPartialMs = null;
    this.sessionStartPerfMs = performance.now();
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

    // Phase 3: maybe kick off a live-partial snapshot (async, single-flight,
    // fail-soft — never throws out of push()). Continuous dictation: when the
    // uncommitted tail reaches a safe boundary, commit it as a decoded
    // segment (bounded memory) instead of growing toward any cap.
    this.maybeSegment();
    this.maybeSnapshot();
  }

  /**
   * Continuous-dictation segmentation. Decides whether the buffered tail
   * should be committed now: either a trailing pause (SEGMENT_PAUSE_MS of
   * near-silence at the end, after at least SEGMENT_TARGET_MS of audio) or
   * the hard segment maximum (SEGMENT_MAX_MS) which bounds the window even
   * during continuous speech. Commits are single-flight with snapshots:
   * commit and snapshot share the sidecar's strictly-ordered JSONL, so at
   * most one stateless decode is ever in flight.
   */
  private maybeSegment(): void {
    if (!this.liveStreamingEnabled || !this.running || this.stopInFlight) return;
    if (!this.isReadySync()) return;
    if (this.snapshotInFlight || this.commitInFlight) return;
    const bufferedMs = (this.totalSamples / 16000) * 1000;
    if (bufferedMs < this.SEGMENT_TARGET_MS) return;
    const atMax = bufferedMs >= this.SEGMENT_MAX_MS;
    if (!atMax && !this.hasTrailingPause(this.SEGMENT_PAUSE_MS)) return;
    this.startSegmentCommit();
  }

  /** True when the last `pauseMs` of buffered audio is near-silence (RMS). */
  private hasTrailingPause(pauseMs: number): boolean {
    const need = Math.floor((pauseMs / 1000) * 16000);
    if (this.totalSamples < need) return false;
    // Walk frames from the end accumulating the trailing quiet run.
    let quietSamples = 0;
    for (let i = this.audioBuffers.length - 1; i >= 0; i--) {
      const buf = this.audioBuffers[i];
      let sumSq = 0;
      let peak = 0;
      for (let j = 0; j < buf.length; j++) {
        const v = buf[j];
        sumSq += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, buf.length));
      if (rms <= 0.01 && peak <= 0.05) {
        quietSamples += buf.length;
        if (quietSamples >= need) return true;
      } else {
        break;
      }
    }
    return false;
  }

  /**
   * Decode the oldest audio (up to SEGMENT_MAX_MS) as a committed segment:
   * take the window starting at the buffer start, decode it statelessly,
   * keep only words ending at/before the commit boundary (re-based to
   * absolute session time), append them to the committed timeline, emit a
   * CUMULATIVE non-endpoint hypothesis (committed + nothing uncommitted),
   * and retain only the SEGMENT_OVERLAP_MS carry in the buffer. Words that
   * start inside the overlap are NOT committed here (they are decoded again
   * with the next segment, where their full context is available); words
   * already committed are never re-emitted as new — main's stability engine
   * releases each committed word exactly once because cumulative prefixes
   * only grow. Fail-soft like snapshots: a failed commit is counted and
   * retried on the next push boundary (buffer retained, never dropped).
   */
  private startSegmentCommit(): void {
    const token = this.activeSessionToken;
    const windowSamples = Math.min(this.totalSamples, Math.floor((this.SEGMENT_MAX_MS / 1000) * 16000));
    const window: Float32Array = this.concatenateRange(0, windowSamples);
    const windowStartSample = this.bufferStartSample;
    const overlapSamples = Math.floor((this.SEGMENT_OVERLAP_MS / 1000) * 16000);
    // Commit boundary: end of window minus overlap (session-timeline samples).
    const boundarySample = windowStartSample + windowSamples - overlapSamples;
    const boundaryMs = (boundarySample / 16000) * 1000;

    const commitPromise = (async () => {
      try {
        const timeoutMs = computeInferenceTimeoutMs((window.length / 16000) * 1000, this.lastInferenceMs);
        const result = await (this.sidecar as any).transcribeSnapshot(window, timeoutMs);
        if (token !== this.activeSessionToken || this.stopInFlight) return;
        const decoded = buildWordsFromWhisper(result?.words ?? []);
        const fresh: Word[] = [];
        for (const w of decoded) {
          const absStartMs = (windowStartSample / 16000) * 1000 + w.startMs;
          const absEndMs = (windowStartSample / 16000) * 1000 + w.endMs;
          // Boundary rule: commit only words FULLY before the boundary.
          // A word straddling the boundary is left for the next segment
          // (decoded again with overlap context) — never split, never lost.
          if (absEndMs > boundaryMs) continue;
          // Duplicate guard: never commit a word at/before the committed end.
          if (absEndMs <= this.committedEndMs) continue;
          fresh.push({ ...w, startMs: Math.round(absStartMs), endMs: Math.round(absEndMs) });
        }
        if (fresh.length > 0) {
          this.committedWords.push(...fresh);
          this.committedEndMs = fresh[fresh.length - 1].endMs;
        }
        this.segmentsCommitted++;
        this.decodedUpToSample = boundarySample;
        // Drop decoded audio; keep only the overlap carry (bounded memory).
        // Buffer start advances to the boundary (overlap audio retained).
        const dropSamples = Math.min(boundarySample - this.bufferStartSample, this.totalSamples);
        this.dropFirstSamples(dropSamples);
        if (fresh.length > 0) {
          this.partialsEmitted++;
          if (this.firstPartialMs === null) {
            this.firstPartialMs = performance.now() - this.sessionStartPerfMs;
          }
          this.lastStage = 'segment-committed';
          const hypothesis: Hypothesis = {
            words: this.committedWords.map((w) => ({ ...w })),
            endpoint: false,
          };
          this.callbacks.partial.forEach((cb) => cb(hypothesis));
        }
      } catch (err) {
        this.snapshotFailures++;
        console.warn('[WhisperRecognizer] Segment commit failed (buffer retained, will retry):', err);
      } finally {
        if (token === this.activeSessionToken) {
          this.commitInFlight = null;
        }
      }
    })();
    this.commitInFlight = commitPromise;
    void commitPromise.catch(() => {});
  }

  /** Concatenate buffered samples [start, start+count) without mutating the buffer. */
  private concatenateRange(start: number, count: number): Float32Array {
    const out = new Float32Array(count);
    let written = 0;
    let offset = 0;
    for (const buf of this.audioBuffers) {
      if (written >= count) break;
      if (offset + buf.length <= start) { offset += buf.length; continue; }
      const from = Math.max(0, start - offset);
      const take = Math.min(buf.length - from, count - written);
      out.set(buf.subarray(from, from + take), written);
      written += take;
      offset += buf.length;
    }
    return out;
  }

  /** Drop the first `n` buffered samples and advance the session-timeline origin. */
  private dropFirstSamples(n: number): void {
    let remaining = n;
    while (remaining > 0 && this.audioBuffers.length > 0) {
      const first = this.audioBuffers[0];
      if (first.length <= remaining) {
        remaining -= first.length;
        this.audioBuffers.shift();
      } else {
        this.audioBuffers[0] = first.subarray(remaining);
        remaining = 0;
      }
    }
    this.totalSamples -= (n - remaining);
    this.bufferStartSample += (n - remaining);
    // Snapshot gating is relative to the buffer; reset so the next snapshot
    // measures growth from the post-commit tail, not from session start.
    this.lastSnapshotSamples = Math.min(this.lastSnapshotSamples, this.totalSamples);
  }

  /**
   * Kick off a snapshot transcription of the audio accumulated so far when
   * (a) live streaming is enabled, (b) at least SNAPSHOT_MIN_AUDIO_MS of audio
   * exists, (c) at least SNAPSHOT_GROWTH_MS of NEW audio arrived since the
   * last attempt, and (d) no snapshot is already in flight. Fail-soft: a
   * failed snapshot is counted and skipped; the final never depends on it.
   */
  private maybeSnapshot(): void {
    if (!this.liveStreamingEnabled || !this.running || this.stopInFlight) return;
    if (!this.isReadySync()) return;
    if (this.snapshotInFlight) return;
    if (this.commitInFlight) return; // commits and snapshots share the ordered sidecar channel
    const audioMs = (this.totalSamples / 16000) * 1000;
    if (audioMs < this.SNAPSHOT_MIN_AUDIO_MS) return;
    const sinceLastMs = ((this.totalSamples - this.lastSnapshotSamples) / 16000) * 1000;
    if (this.lastSnapshotSamples > 0 && sinceLastMs < this.SNAPSHOT_GROWTH_MS) return;

    const token = this.activeSessionToken;
    this.lastSnapshotSamples = this.totalSamples;
    const snapshot: Float32Array = this.concatenateBuffers();
    const tSnap = performance.now();
    void tSnap;

    const snapshotPromise = (async () => {
      try {
        const timeoutMs = computeInferenceTimeoutMs(
          (snapshot.length / 16000) * 1000,
          this.lastInferenceMs
        );
        const result = await (this.sidecar as any).transcribeSnapshot(snapshot, timeoutMs);
        // Staleness: a newer start() superseded this session, or stop began.
        if (token !== this.activeSessionToken || this.stopInFlight) return;
        const allWords = buildWordsFromWhisper(result?.words ?? []);
        // Trailing-word holdback: the last word is still being spoken; its
        // text/timing flickers most. Drop it from partials (the final
        // transcript always includes it).
        const words = allWords.length > 0 ? allWords.slice(0, -1) : allWords;
        if (words.length === 0) return;
        if (this.firstPartialMs === null) {
          // Capture-to-first-result latency: from this session's start()
          // (the capture epoch) to this first emitted partial.
          this.firstPartialMs = performance.now() - this.sessionStartPerfMs;
        }
        this.partialsEmitted++;
        this.lastStage = 'push-partial-emitted';
        const hypothesis: Hypothesis = { words, endpoint: false };
        this.callbacks.partial.forEach((cb) => cb(hypothesis));
      } catch (err) {
        this.snapshotFailures++;
        // Fail-soft by design: log once per failure, never throw, never
        // affect the buffered audio or the final transcription.
        console.warn('[WhisperRecognizer] Snapshot partial failed (skipped):', err);
      } finally {
        // Identity-checked clear: a stale snapshot finishing after a new
        // session started must never clear the NEW session's in-flight
        // snapshot promise (that would break single-flight ordering).
        if (token === this.activeSessionToken) {
          this.snapshotInFlight = null;
        }
        void tSnap;
      }
    })();
    this.snapshotInFlight = snapshotPromise;
    // Never let the fire-and-forget promise become an unhandled rejection.
    void snapshotPromise.catch(() => {});
  }

  private concatenateBuffers(): Float32Array {
    const out = new Float32Array(this.totalSamples);
    let offset = 0;
    for (const buf of this.audioBuffers) {
      out.set(buf, offset);
      offset += buf.length;
    }
    return out;
  }

  /**
   * Await any in-flight snapshot AND segment commit (used by doStopAsync
   * before final inference) so the sidecar JSONL stays strictly ordered and
   * no partial can be emitted after the final. Commits are joined in a
   * loop: a commit finishing may have unblocked the gated snapshot path.
   */
  private async joinSnapshot(): Promise<void> {
    for (;;) {
      const pending = [this.snapshotInFlight, this.commitInFlight].filter(Boolean) as Promise<void>[];
      if (pending.length === 0) return;
      try {
        await Promise.all(pending);
      } catch {
        // Snapshot/commit failures are fail-soft and already counted; joining
        // only needs ordering, never propagation.
      }
      if (!this.snapshotInFlight && !this.commitInFlight) return;
    }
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
    // Phase 3: join any in-flight snapshot so the sidecar's JSONL stays
    // strictly ordered (one request at a time) and no partial can be emitted
    // after the final. Bounded by the snapshot's own inference timeout.
    await this.joinSnapshot();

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

      // Concatenate the UNCOMMITTED tail (segments already committed during
      // continuous dictation are not re-decoded and not re-emitted).
      if (this.audioBuffers.length === 0 || this.totalSamples === 0) {
        // Silence/empty tail: emit committed words (if any) as the final,
        // else no words and no final hypothesis (silence behavior preserved).
        this.lastStage = 'stop-empty';
        this.releaseToInsertionMs = performance.now() - tStop;
        if (this.committedWords.length === 0) {
          return { words: [], endpoint: true };
        }
        const hypothesis: Hypothesis = { words: this.committedWords.map((w) => ({ ...w })), endpoint: true };
        this.callbacks.final.forEach((cb) => cb(hypothesis));
        return hypothesis;
      }

      // Concatenate the remaining tail; remember its session-timeline origin
      // so tail word timestamps re-base to absolute session time.
      const tailStartSample = this.bufferStartSample;
      const concatenated = this.concatenateRange(0, this.totalSamples);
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
      // Per-inference figure: prefer the sidecar's MEASURED inference time
      // (result.inferenceMs) so recognizer and sidecar RTF agree by
      // construction; the recognizer wall-clock (releaseToInsertionMs)
      // additionally includes base64 transfer/round-trip and cold kernel
      // warmup on the parent side. Older sidecars without inferenceMs fall
      // back to the wall-clock (still strictly per-inference, never cumulative).
      const measuredInferenceMs = Number.isFinite((result as any).inferenceMs) && (result as any).inferenceMs >= 0
        ? (result as any).inferenceMs
        : null;
      const processingTime = measuredInferenceMs !== null ? measuredInferenceMs : this.releaseToInsertionMs;
      this.lastInferenceMs = processingTime;
      this.totalProcessingTimeMs += processingTime;
      this.sessionProcessingTimeMs += processingTime;

      // Staleness gate after inference: if a newer start() superseded this
      // session while inference ran, discard the result — never emit a
      // previous session's words into the new session.
      if (token !== this.activeSessionToken) {
        throw new Error('Stale Whisper finalization discarded (session superseded during inference)');
      }

      // Build tail words and re-base to absolute session time. The overlap
      // carry may re-decode words already committed: drop anything ending
      // at/before the committed end (duplicate guard), then append the rest
      // after the committed timeline. The final is therefore exactly
      // committed + tail, each word once.
      const tailWords = buildWordsFromWhisper(result.words).map((w) => ({
        ...w,
        startMs: Math.round((tailStartSample / 16000) * 1000 + w.startMs),
        endMs: Math.round((tailStartSample / 16000) * 1000 + w.endMs),
      }));
      const freshTail = tailWords.filter((w) => w.endMs > this.committedEndMs);
      const words = [...this.committedWords.map((w) => ({ ...w })), ...freshTail];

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
      // Phase 3: first-partial latency is REAL (measured snapshot emission),
      // or null when live streaming is off / no snapshot has emitted yet.
      audioCaptureToFirstResultMs: this.firstPartialMs,
      partialsEmitted: this.partialsEmitted,
      snapshotFailures: this.snapshotFailures,
      liveStreamingEnabled: this.liveStreamingEnabled,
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
        temperature: 0, // pinned in whisper-sidecar (spawn --temperature 0); disables the sampling fallback ladder
        modelDir: this.modelDir,
        pythonExecutable: this.pythonExecutable,
        isReady: this.isReadySync(),
        lastInferenceMs: this.lastInferenceMs,
        sidecar: sidecarDiag,
      },
      bufferBounds: {
        maxUtteranceMs: this.MAX_UTTERANCE_MS, // per uncommitted segment backstop (continuous dictation)
        maxUtteranceSamples: this.MAX_UTTERANCE_SAMPLES,
        segmentTargetMs: this.SEGMENT_TARGET_MS,
        segmentMaxMs: this.SEGMENT_MAX_MS,
        segmentOverlapMs: this.SEGMENT_OVERLAP_MS,
        segmentsCommitted: this.segmentsCommitted,
        committedWords: this.committedWords.length,
        committedEndMs: this.committedEndMs,
        bufferStartSample: this.bufferStartSample,
        currentSamples: this.totalSamples, // uncommitted tail only (bounded)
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