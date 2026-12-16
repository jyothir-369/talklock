/**
 * Test double for WhisperSidecar (unit tests only).
 *
 * Implements the same surface as WhisperSidecar (on/startSession/pushFrame/
 * stopSession/getDiagnostics/shutdown/isSidecarReady/getDiagnosticsSnapshot)
 * without spawning a Python process. This file lives under __tests__; it is
 * not production code and must never be imported outside tests.
 */
import { EventEmitter } from 'events';
import type { WhisperResult, WhisperDiagnostics } from '../whisper-sidecar.js';

export interface MockSidecarOptions {
  result?: WhisperResult;
  ready?: boolean;
  // When true, stopSession throws (simulates inference failure).
  failOnStop?: boolean;
  // When set, stopSession waits this long before resolving (race tests).
  stopDelayMs?: number;
  // Phase 3 snapshot partials: when set, transcribeSnapshot returns the
  // first `partialWords.length` words of result (or `partialResult` when
  // given); when true, transcribeSnapshot throws (simulates failure).
  partialResult?: WhisperResult;
  failOnSnapshot?: boolean;
  snapshotDelayMs?: number;
}

export class MockWhisperSidecar extends EventEmitter {
  private ready: boolean;
  private failOnStop: boolean;
  private stopDelayMs: number;
  private result: WhisperResult;
  private partialResult?: WhisperResult;
  private failOnSnapshot: boolean;
  private snapshotDelayMs: number;
  pushCalls: Array<{ length: number; tMs: number; seq: number }> = [];
  startCalls = 0;
  stopCalls = 0;
  /** Snapshot (partial) transcription calls, in order. */
  snapshotCalls = 0;
  snapshotLengths: number[] = [];
  /** Every timeout budget passed to stopSession(), in call order. */
  stopTimeouts: Array<number | undefined> = [];
  shutdownCalled = false;

  constructor(options: MockSidecarOptions = {}) {
    super();
    this.ready = options.ready ?? true;
    this.failOnStop = options.failOnStop ?? false;
    this.stopDelayMs = options.stopDelayMs ?? 0;
    this.partialResult = options.partialResult;
    this.failOnSnapshot = options.failOnSnapshot ?? false;
    this.snapshotDelayMs = options.snapshotDelayMs ?? 0;
    this.result = options.result ?? {
      text: 'hello world',
      words: [
        { text: 'hello', startMs: 0, endMs: 300, conf: 0.9 },
        { text: 'world', startMs: 350, endMs: 700, conf: 0.8 },
      ],
    };
  }

  async transcribeSnapshot(samples: Float32Array, _timeoutMs?: number): Promise<WhisperResult> {
    this.snapshotCalls++;
    this.snapshotLengths.push(samples.length);
    if (this.snapshotDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.snapshotDelayMs));
    }
    if (this.failOnSnapshot) {
      throw new Error('Mock snapshot failure');
    }
    if (this.partialResult) return this.partialResult;
    // Return the full snapshot result. WhisperRecognizer owns trailing-word holdback.
    return this.result;
  }

  async start(): Promise<void> {
    if (!this.ready) {
      throw new Error('Mock sidecar not ready (configured failure)');
    }
    this.emit('message', { id: 0, type: 'ready', model: 'small.en', version: 'mock', threads: 2 });
  }

  async startSession(): Promise<void> {
    this.startCalls++;
  }

  async pushFrame(samples: Float32Array, tMs: number, seq: number): Promise<void> {
    this.pushCalls.push({ length: samples.length, tMs, seq });
  }

  async stopSession(timeoutMs?: number): Promise<WhisperResult> {
    this.stopCalls++;
    this.stopTimeouts.push(timeoutMs);
    if (this.stopDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.stopDelayMs));
    }
    if (this.failOnStop) {
      throw new Error('Mock inference failure');
    }
    return this.result;
  }

  kill(): void {
    this.ready = false;
  }

  async getDiagnostics(_correlationId: string): Promise<WhisperDiagnostics> {
    return {
      modelLoaded: this.ready,
      modelIdentity: 'faster-whisper/small.en/int8',
      runtime: 'faster-whisper',
      threads: 2,
      totalAudioDurationMs: 1000,
      totalProcessingTimeMs: 300,
      realTimeFactor: 0.3,
      framesReceived: this.pushCalls.length,
      framesProcessed: this.stopCalls,
      errors: 0,
      lastError: null,
      memoryUsageMb: 0,
      pythonPid: 0,
    };
  }

  async shutdown(): Promise<void> {
    this.shutdownCalled = true;
    this.ready = false;
  }

  isSidecarReady(): boolean {
    return this.ready;
  }

  getDiagnosticsSnapshot(): Partial<WhisperDiagnostics> {
    return {
      modelLoaded: this.ready,
      runtime: 'faster-whisper',
      threads: 2,
      totalAudioDurationMs: 1000,
      totalProcessingTimeMs: 300,
      realTimeFactor: 0.3,
      framesReceived: this.pushCalls.length,
      framesProcessed: this.stopCalls,
      errors: 0,
      lastError: null,
      pythonPid: 0,
    };
  }
}