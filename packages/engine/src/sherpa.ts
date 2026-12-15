import { Recognizer, AudioFrame, Hypothesis, Word } from '@talklock/core';
import * as path from 'path';
import * as fs from 'fs';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sherpaOnnx = require('sherpa-onnx-node');

/**
 * Build Word[] from a native sherpa-onnx OnlineRecognizerResult.
 *
 * Native result (see node_modules/sherpa-onnx-node/types.js
 * OnlineRecognizerResult): { text, tokens, timestamps (seconds), ys_probs,
 * lm_probs, context_scores, segment, words (start/end times in seconds),
 * num_trailing_blanks, start_time, is_final, is_eof }.
 *
 * `words` entries are either numbers (start times, seconds) or {start,end}
 * objects depending on binding version; both shapes are handled defensively.
 * Confidence is the mean of the word's token `ys_probs` (tokenizer tokens
 * mapped to words by whitespace splitting of `text`); omitted when
 * unavailable rather than fabricated.
 */
export function buildWords(result: any, fallbackStartMs: number): Word[] {
  const text: string = typeof result?.text === 'string' ? result.text.trim() : '';
  if (!text) return [];
  const tokens: string[] = Array.isArray(result.tokens) ? result.tokens : [];
  const timestamps: number[] = Array.isArray(result.timestamps) ? result.timestamps : [];
  const ysProbs: number[] = Array.isArray(result.ys_probs) ? result.ys_probs : [];
  const wordsField: any[] = Array.isArray(result.words) ? result.words : [];

  // Map tokenizer tokens -> words. Zipformer/BPE tokens conventionally
  // carry a leading-space word-boundary marker (e.g. "▁hello" or " hello");
  // a token whose trimmed form starts a new transcript word begins a new
  // word group. This is robust whether or not the binding strips markers.
  const wordTexts = text.split(/\s+/).filter(Boolean);
  const tokenWordIndex: number[] = [];
  if (tokens.length > 0 && wordTexts.length > 0) {
    let wi = 0;
    for (let ti = 0; ti < tokens.length; ti++) {
      const rawTok = tokens[ti];
      const isBoundary =
        typeof rawTok === 'string' &&
        (rawTok.startsWith(' ') || rawTok.startsWith('▁') || rawTok.startsWith('_'));
      if (isBoundary && ti > 0) wi++;
      if (wi >= wordTexts.length) wi = wordTexts.length - 1;
      tokenWordIndex.push(wi);
    }
  }

  return wordTexts.map((w: string, i: number) => {
    let startMs = fallbackStartMs;
    let endMs = fallbackStartMs;
    const wf = wordsField[i];
    if (typeof wf === 'number' && Number.isFinite(wf)) {
      startMs = wf * 1000;
      const next = wordsField[i + 1];
      if (typeof next === 'number' && Number.isFinite(next)) endMs = next * 1000;
      else if (typeof next?.start === 'number') endMs = next.start * 1000;
      else if (timestamps.length > 0) endMs = timestamps[timestamps.length - 1] * 1000;
      else endMs = startMs;
    } else if (wf && typeof wf === 'object') {
      const s = typeof wf.start === 'number' ? wf.start : typeof wf.begin === 'number' ? wf.begin : undefined;
      const e = typeof wf.end === 'number' ? wf.end : undefined;
      if (typeof s === 'number' && Number.isFinite(s)) startMs = s * 1000;
      if (typeof e === 'number' && Number.isFinite(e)) endMs = e * 1000;
      else endMs = startMs;
    } else if (timestamps.length > 0) {
      // Fall back to token timestamps: first token of this word -> start.
      const firstTok = tokenWordIndex.indexOf(i);
      const lastTok = tokenWordIndex.lastIndexOf(i);
      if (firstTok >= 0 && typeof timestamps[firstTok] === 'number') {
        startMs = timestamps[firstTok] * 1000;
        if (lastTok >= 0 && typeof timestamps[lastTok] === 'number') endMs = timestamps[lastTok] * 1000;
        else endMs = startMs;
      }
    }

    // Confidence: mean ys_probs over this word's tokens (only when the
    // native result actually carries probabilities aligned to tokens).
    let conf: number | undefined;
    if (ysProbs.length === tokens.length && tokens.length > 0) {
      const probs: number[] = [];
      for (let t = 0; t < tokens.length; t++) {
        if (tokenWordIndex[t] === i && typeof ysProbs[t] === 'number' && Number.isFinite(ysProbs[t])) {
          probs.push(ysProbs[t]);
        }
      }
      if (probs.length > 0) conf = probs.reduce((a, b) => a + b, 0) / probs.length;
    }

    return { text: w, startMs, endMs, ...(conf !== undefined ? { conf } : {}) };
  });
}

export class SherpaRecognizer implements Recognizer {
  private recognizer: any;
  private stream: any;
  private callbacks: { partial: ((h: Hypothesis) => void)[]; final: ((h: Hypothesis) => void)[] } = {
    partial: [],
    final: [],
  };
  private running = false;
  private modelDir: string;
  private threads: number;
  private stubFrameCount = 0;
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
  private firstResultTimestampMs: number | null = null;
  private captureStartMs: number | null = null;
  private releaseToInsertionMs: number | null = null;
  // Text of the most recently emitted endpoint final in this segment run.
  // stop() flushes the stream WITHOUT an endpoint reset having happened
  // after that final, so getResult() would re-return the same segment text
  // and double-insert it. Tracked so stop() can suppress the duplicate.
  private lastEmittedFinalText: string | null = null;

  // Local-only audio diagnostics (no audio retained or uploaded)
  private lastRms = 0;
  private lastPeak = 0;
  private clippingCount = 0;
  private clippedFramesCount = 0;
  private totalClippedSamples = 0;
  private lastSampleRate = 16000;
  private lastReceivedSeq = 0;
  private duplicateSeqs = 0;
  private gapSeqs = 0;
  private lastStage = 'idle';
  private lastPid = process.pid;
  private lastSessionId: number | null = null;

  constructor(threads = 2, customModelDir?: string, options?: { testEnvOverride?: boolean }) {
    this.threads = threads;
    if (customModelDir) {
      this.modelDir = customModelDir;
    } else {
      const possibleDirs = [
        path.join(process.cwd(), 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26-int8'),
        path.join(__dirname, '..', 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26-int8'),
        path.join(__dirname, '../..', 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26-int8'),
        path.join(__dirname, '../../..', 'models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26-int8'),
        path.join(__dirname, '../../../../models', 'sherpa-onnx-streaming-zipformer-en-2023-06-26-int8'),
      ];
      this.modelDir = possibleDirs.find(d => fs.existsSync(d)) || possibleDirs[0];
    }

    const encoder = path.join(this.modelDir, 'encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx');
    const decoder = path.join(this.modelDir, 'decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx');
    const joiner = path.join(this.modelDir, 'joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx');
    const tokens = path.join(this.modelDir, 'tokens.txt');

    const hasModelFiles = fs.existsSync(encoder) && fs.existsSync(decoder) && fs.existsSync(joiner) && fs.existsSync(tokens);
    const isTestEnv = options?.testEnvOverride ?? (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
    const forceStub = process.env.TALKLOCK_USE_STUBS === 'true' || isTestEnv;

    if (process.env.TALKLOCK_USE_STUBS === 'true' && !isTestEnv) {
      throw new Error(`Fatal: Forced stub mode is forbidden in normal app runtime.`);
    }

    if (hasModelFiles && !forceStub) {
      const config = {
        modelConfig: {
          transducer: {
            encoder,
            decoder,
            joiner,
          },
          tokens,
          numThreads: threads,
          debug: 0,
          provider: 'cpu',
        },
        enableEndpoint: true,
        // Endpoint rules (sherpa-onnx online-recognizer semantics):
        //  rule1: endpoint after rule1MinTrailingSilence of silence once the
        //         utterance has at least one decoded token.
        //  rule2: endpoint after rule2MinTrailingSilence when the utterance
        //         length exceeds rule3MinUtteranceLength.
        //  rule3: minimum utterance length (seconds) gating rule2.
        // The previous 2.4s/1.2s/20.0s combination (the library's own
        // defaults) meant rule2 effectively never fired for utterances
        // shorter than 20s, leaving rule1's 2.4s trailing silence as the
        // only segmentation path — late finals, and long-silence resets that
        // can split a dictated sentence mid-thought. The values below
        // segment sooner on shorter trailing silence. These only control
        // *when* a segment finalizes; they do not change the words the model
        // decodes inside a segment, and they are UNVERIFIED as an accuracy
        // improvement until measured with tools/accuracy-harness.js on real
        // speech (see docs/evidence/ACCURACY-AUDIT.md).
        rule1MinTrailingSilence: 2.0,
        rule2MinTrailingSilence: 1.2,
        rule3MinUtteranceLength: 0,
      };

      this.recognizer = new sherpaOnnx.OnlineRecognizer(config);
      this.stream = this.recognizer.createStream();
    } else {
      if (!isTestEnv) {
        throw new Error(`Fatal: Sherpa-onnx model files not found at ${this.modelDir}. Missing model stub mode is forbidden in normal app runtime.`);
      }
      console.warn('SherpaRecognizer: Operating in test stub mode (explicit test environment detected).');
      let stubCount = 0;
      this.recognizer = {
        createStream: () => ({}),
        isReady: () => false,
        decode: () => {},
        isEndpoint: () => {
          stubCount++;
          return stubCount > 2;
        },
        getResult: () => {
          return { text: stubCount > 1 ? 'processed audio frame' : 'processed audio frame' };
        },
        reset: () => { stubCount = 0; }
      };
      this.stream = this.recognizer.createStream();
    }
  }

  start(): void {
    this.running = true;
    this.captureStartMs = performance.now();
    this.firstResultTimestampMs = null;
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
    this.lastEmittedFinalText = null;
    if (!this.stream && this.recognizer && typeof this.recognizer.createStream === 'function') {
      this.stream = this.recognizer.createStream();
    }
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

    if (seq <= this.lastReceivedSeq) {
      this.duplicateSeqs++;
    } else if (seq > this.lastReceivedSeq + 1) {
      this.gapSeqs += (seq - this.lastReceivedSeq - 1);
    }
    this.lastReceivedSeq = Math.max(this.lastReceivedSeq, seq);

    if (!this.running || !this.stream) {
      this.framesDropped++;
      return;
    }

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

    const t0 = performance.now();
    this.totalFramesPushed++;
    this.sessionFramesPushed++;
    const frameDurationMs = (frame.samples.length / frame.sampleRate) * 1000;
    this.totalAudioDurationMs += frameDurationMs;
    this.sessionAudioDurationMs += frameDurationMs;

    if (this.stream && typeof this.stream.acceptWaveform === 'function') {
      try {
        this.stream.acceptWaveform({ samples: frame.samples, sampleRate: frame.sampleRate });
        while (this.recognizer.isReady && this.recognizer.isReady(this.stream)) {
          this.recognizer.decode(this.stream);
        }
        this.framesDelivered++;
      } catch (err) {
        this.nativeProcessingFailures++;
        throw err;
      }
    } else {
      this.stubFrameCount++;
      this.framesDelivered++;
    }

    const isEndpoint = this.recognizer.isEndpoint ? this.recognizer.isEndpoint(this.stream) : false;
    const result = this.recognizer.getResult ? this.recognizer.getResult(this.stream) : { text: '' };
    const text = result.text ? result.text.trim() : '';

    const t1 = performance.now();
    const procTime = t1 - t0;
    this.totalProcessingTimeMs += procTime;
    this.sessionProcessingTimeMs += procTime;

    // Requirement 1: Reset recognizer/stream on every endpoint, including empty-text endpoints
    if (isEndpoint) {
      if (this.recognizer && typeof this.recognizer.reset === 'function') {
        try {
          this.recognizer.reset(this.stream);
        } catch {
          if (typeof this.recognizer.createStream === 'function') {
            this.stream = this.recognizer.createStream();
          }
        }
      } else if (this.recognizer && typeof this.recognizer.createStream === 'function') {
        this.stream = this.recognizer.createStream();
      }
    }

    // Empty recognition must never generate or insert text or emit empty finals
    if (!text) {
      return;
    }

    if (this.firstResultTimestampMs === null && this.captureStartMs !== null) {
      this.firstResultTimestampMs = performance.now() - this.captureStartMs;
    }

    // Words carry real sherpa timestamps (seconds -> ms) and, where the
    // native result provides token probabilities, a per-word confidence
    // (mean of the word's token probs). Fall back to the frame time and no
    // confidence only when the native fields are absent — never fabricate
    // 50ms timings. Real timestamps also fix punctuation pause detection,
    // which previously compared fabricated 50ms-spaced timings.
    const words = buildWords(result, frame.tMs);

    const hypothesis: Hypothesis = {
      words,
      endpoint: isEndpoint,
    };

    if (isEndpoint) {
      this.lastEmittedFinalText = text;
      this.callbacks.final.forEach((cb) => cb(hypothesis));
    } else {
      this.callbacks.partial.forEach((cb) => cb(hypothesis));
    }
  }

  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void {
    this.callbacks[event].push(cb);
  }

  stop(): void {
    const tStop = performance.now();
    this.running = false;
    if (this.stream || this.recognizer) {
      try {
        if (this.stream && typeof this.stream.inputFinished === 'function') {
          this.stream.inputFinished();
        }
        if (this.recognizer && typeof this.recognizer.isReady === 'function') {
          while (this.recognizer.isReady(this.stream)) {
            this.recognizer.decode(this.stream);
          }
        }
      } catch (err) {
        this.nativeProcessingFailures++;
        console.error('[SherpaRecognizer] Error flushing/decoding stream during stop stage (finalize):', err);
        throw err;
      }

      let result: any = { text: '' };
      try {
        result = this.recognizer.getResult ? this.recognizer.getResult(this.stream) : { text: '' };
      } catch (err) {
        this.nativeProcessingFailures++;
        console.error('[SherpaRecognizer] Error getting result during stop stage (getResult):', err);
        throw err;
      }

      const text = result.text ? result.text.trim() : '';
      // Suppress the stop-flush duplicate: if the stream was already
      // finalized by an endpoint reset, getResult() returns that same
      // segment text again; re-emitting it would double-insert the words.
      // Only emit when the flushed text differs from the last emitted final
      // (i.e. there is genuinely un-finalized speech in the tail).
      if (text && text !== this.lastEmittedFinalText) {
        const words = buildWords(result, 0);
        const hypothesis: Hypothesis = {
          words,
          endpoint: true,
        };
        this.lastEmittedFinalText = text;
        this.callbacks.final.forEach((cb) => cb(hypothesis));
      }

      try {
        if (this.recognizer && typeof this.recognizer.reset === 'function') {
          this.recognizer.reset(this.stream);
        }
      } catch (err) {
        this.nativeProcessingFailures++;
        console.error('[SherpaRecognizer] Error resetting recognizer stream during stop stage (reset):', err);
        throw err;
      }
    }
    this.releaseToInsertionMs = performance.now() - tStop;
  }

  describe(): { kind: string; model: string; version: string; threads: number } {
    return {
      kind: 'streaming-zipformer',
      model: 'en-2023-06-26-int8',
      version: '2.0.0',
      threads: this.threads,
    };
  }

  getDiagnostics() {
    const rtf = this.totalAudioDurationMs > 0 ? this.totalProcessingTimeMs / this.totalAudioDurationMs : 0;
    const sessionRtf = this.sessionAudioDurationMs > 0 ? this.sessionProcessingTimeMs / this.sessionAudioDurationMs : 0;
    return {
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
      audioCaptureToFirstResultMs: this.firstResultTimestampMs,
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
    };
  }
}
