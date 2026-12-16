/**
 * Whisper Sidecar Protocol
 *
 * Persistent local Python/faster-whisper sidecar behind the Engine worker boundary.
 * Communicates via framed JSONL over stdin/stdout; logs to stderr.
 *
 * Protocol (strict machine-readable JSONL, one message per line):
 *
 * Parent -> Sidecar (stdin):
 *   { "id": number, "type": "start", "sampleRate": 16000 }
 *   { "id": number, "type": "push", "pcmBase64": string, "tMs": number, "seq": number }
 *   { "id": number, "type": "stop" }
 *   { "id": number, "type": "get-diagnostics", "correlationId": string }
 *   { "id": number, "type": "transcribe", "pcmBase64": string, "mode": "partial" }
 *
 * Sidecar -> Parent (stdout):
 *   { "id": 0, "type": "ready", "model": string, "version": string, "threads": number }   (unsolicited, after model load)
 *   { "id": number, "type": "start-complete", ... }                                         (response to session start)
 *   { "id": number, "type": "frame-ack", "seq": number }                                    (response to push)
 *   { "id": number, "type": "stop-complete", "success": boolean, "text": string, "words": Array<{text, startMs, endMs, conf?}> }
 *   { "id": number, "type": "error", "stage": string, "error": string }
 *   { "id": number, "type": "diagnostics-response", "correlationId": string, "diagnostics": object }
 *   { "id": number, "type": "partial-complete", "success": boolean, "text": string, "words": [...] }
 *     (response to a stateless 'transcribe' snapshot; Phase 3 live partials)
 *
 * Whisper itself is batch-mode (no intrinsic streaming). Phase 2 emitted
 * exactly one stop-complete per session. Phase 3 adds stateless snapshot
 * transcriptions on the same child (see transcribeSnapshot): the parent
 * sends the accumulated audio so far and receives a partial hypothesis.
 * Snapshots never mutate the child's session buffer, so the final stop()
 * transcript is unaffected.
 *
 * Design constraints:
 * - No audio persisted to disk; PCM transferred via base64 in bounded frames
 * - Max utterance duration/bytes enforced; malformed frames rejected
 * - Buffers released after completion/error/stop
 * - Strict correlation-ID matching for all request/response pairs
 */

import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import { spawn, ChildProcess } from 'child_process';

export interface SidecarConfig {
  modelDir: string;
  threads: number;
  pythonExecutable: string;
}

export interface SidecarMessage {
  id: number;
  type: string;
  [key: string]: any;
}

export interface WhisperWord {
  text: string;
  startMs: number;
  endMs: number;
  conf?: number;
}

export interface WhisperResult {
  text: string;
  words: WhisperWord[];
  /** Measured inference time (ms) reported by the sidecar for this stop; absent from older sidecars. */
  inferenceMs?: number;
  /** Measured audio duration (ms) reported by the sidecar for this stop; absent from older sidecars. */
  audioMs?: number;
}

export interface WhisperDiagnostics {
  modelLoaded: boolean;
  modelIdentity: string;
  runtime: string;
  threads: number;
  totalAudioDurationMs: number;
  totalProcessingTimeMs: number;
  realTimeFactor: number;
  framesReceived: number;
  framesProcessed: number;
  errors: number;
  lastError: string | null;
  memoryUsageMb: number;
  pythonPid: number;
}

/**
 * Manages a persistent faster-whisper sidecar process.
 * Loads Whisper Small English INT8 once on startup with CPU inference, 2 threads.
 * All audio buffered in memory, never persisted.
 */
export class WhisperSidecar extends EventEmitter {
  private child: ChildProcess | null = null;
  private config: SidecarConfig;
  private requestId = 0;
  private pendingRequests = new Map<number, {
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    timeout: NodeJS.Timeout;
  }>();
  private isReady = false;
  // NOTE: named shutdownRequested (not shutdown) because the public
  // shutdown() method occupies that name — a boolean field with the same
  // name is a duplicate-identifier build failure.
  private shutdownRequested = false;
  private stdoutBuffer = '';
  // Continuous dictation (2026-12-15): sessions are unbounded in DURATION
  // but bounded in MEMORY by the recognizer's segment window. This guard
  // covers one pushFrame session = one segment/tail decode (<=30 s segment
  // max + overlap, decoded via start→push→stop); 120 s remains a hard
  // backstop against accidental unbounded buffering, never a session cap.
  private readonly MAX_UTTERANCE_MS = 120_000;
  private readonly MAX_UTTERANCE_BYTES = 16000 * 2 * 120; // 16kHz * 2 bytes * 120s = ~3.8 MB
  private sessionAudioBytes = 0;
  private sessionStartTime = 0;

  // Diagnostics
  private totalFramesReceived = 0;
  private totalFramesProcessed = 0;
  private totalAudioDurationMs = 0;
  private totalProcessingTimeMs = 0;
  private errors = 0;
  private lastError: string | null = null;
  private pythonPid: number | null = null;

  constructor(config: SidecarConfig) {
    super();
    this.config = config;
  }

  /**
   * Starts the sidecar process and waits for ready event.
   * Throws if model files not found or sidecar fails to start.
   */
  async start(): Promise<void> {
    if (this.shutdownRequested) {
      throw new Error('Sidecar has been shut down and cannot be restarted; create a new WhisperSidecar instance');
    }
    if (this.child) {
      throw new Error('Sidecar already started');
    }

    // Resolve the model directory robustly. Accepted layouts:
    //  - <modelDir>/small.en/model.bin   (parent dir containing the model subdir)
    //  - <modelDir>/model.bin             (modelDir IS the model directory)
    // Anything else fails closed with a clear error; never silently falls back.
    const resolveModelDir = (dir: string): { parent: string; name: string } | null => {
      const hasBin = (d: string) => fs.existsSync(path.join(d, 'model.bin'));
      if (hasBin(path.join(dir, 'small.en'))) {
        return { parent: dir, name: 'small.en' };
      }
      if (hasBin(dir)) {
        return { parent: path.dirname(dir), name: path.basename(dir) };
      }
      return null;
    };
    const resolved = resolveModelDir(this.config.modelDir);
    if (!resolved) {
      throw new Error(
        `Whisper model not found under ${this.config.modelDir}. ` +
        `Expected faster-whisper small.en model files (model.bin) at ${path.join(this.config.modelDir, 'small.en')} ` +
        `or directly in the model directory. Set TALKLOCK_WHISPER_MODEL_DIR to the correct location.`
      );
    }

    // Validate Python executable only when it is a path (contains a separator
    // or is absolute). A bare name like "python" is resolved via PATH by spawn;
    // a missing binary surfaces as an ENOENT 'error' event below.
    const pythonIsPath = this.config.pythonExecutable.includes('/') || this.config.pythonExecutable.includes('\\');
    if (pythonIsPath && !fs.existsSync(this.config.pythonExecutable)) {
      throw new Error(`Python executable not found at ${this.config.pythonExecutable}. Set TALKLOCK_WHISPER_PYTHON to a valid interpreter with faster-whisper installed.`);
    }

    // Sidecar script: tsc does not copy .py files, so resolve across layouts.
    const sidecarCandidates = [
      path.join(__dirname, 'whisper-sidecar.py'), // src/ (vitest) or copied dist/
      path.join(__dirname, '..', 'src', 'whisper-sidecar.py'), // dist/ -> src/
      path.join(__dirname, '../..', 'packages', 'engine', 'src', 'whisper-sidecar.py'),
      path.join(process.cwd(), 'packages', 'engine', 'src', 'whisper-sidecar.py'),
    ];
    const sidecarScript = sidecarCandidates.find((p) => fs.existsSync(p));
    if (!sidecarScript) {
      throw new Error(
        `Sidecar script not found. Looked in: ${sidecarCandidates.join(', ')}. ` +
        `Ensure whisper-sidecar.py is present next to the engine source (or copied into dist/ by packaging).`
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let readyHandler: ((msg: SidecarMessage) => void) | null = null;
      const failStartup = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (readyHandler) {
          this.off('message', readyHandler);
          readyHandler = null;
        }
        // Detach state immediately (no new requests / no double-start
        // against the dying child), but do NOT reject until the failed
        // child is confirmed gone: rejecting first would let a retry of
        // start() spawn a second model-holding Python process while the
        // first may still be alive.
        const child = this.child;
        this.child = null;
        this.isReady = false;
        this.stdoutBuffer = '';
        try { child?.stdin?.end(); } catch {}
        try { child?.kill(); } catch {}
        const finish = () => reject(err);
        if (!child || (child as any).exitCode !== null || (child as any).signalCode !== null) {
          // Already exited (or spawn never produced a process): nothing to
          // wait for; safe to reject and permit a clean retry.
          finish();
          return;
        }
        let done = false;
        const onExit = () => {
          if (done) return;
          done = true;
          clearTimeout(killTimer);
          finish();
        };
        const killTimer = setTimeout(() => {
          if (done) return;
          // Grace period expired: force-kill, then reject. (If SIGKILL
          // itself is ignored there is nothing further portable to do;
          // the retry-safety guarantee comes from the bounded wait +
          // SIGKILL, which terminates any normally-scheduled process.)
          try { child.kill('SIGKILL'); } catch {}
          done = true;
          finish();
        }, 2000);
        child.once('exit', onExit);
      };
      const succeedStartup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (readyHandler) {
          this.off('message', readyHandler);
          readyHandler = null;
        }
        resolve();
      };
      const timeout = setTimeout(() => {
        failStartup(new Error('Timeout waiting for sidecar ready event (30s). Model load may be slow; see stderr logs.'));
      }, 30000);

      // Capture THIS spawn in a local: every handler below closes over
      // `spawnedChild` and must ignore events once this child is no longer
      // the active one (poisoned/shut down/replaced). A delayed exit, error
      // or stdout chunk from a previous child must never clear the
      // replacement child's reference, readiness, stdout buffer, or pending
      // requests (stale-child isolation).
      const spawnedChild = spawn(this.config.pythonExecutable, [
        sidecarScript,
        '--model-dir', resolved.parent,
        '--model-name', resolved.name,
        '--threads', String(this.config.threads),
        '--compute-type', 'int8',
        '--language', 'en',
        '--beam-size', '5',
        '--temperature', '0', // pinned: disables faster-whisper's 6-step sampling fallback ladder (measured 38-49s -> ~2.7s at RTF 0.27, transcripts unchanged)
        // vad_filter=false and condition_on_previous_text=false are the
        // production settings; argparse store_true flags are omitted when false.
      ], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONIOENCODING: 'utf-8'
        }
      });

      this.child = spawnedChild;
      this.pythonPid = spawnedChild.pid ?? null;

      spawnedChild.stderr?.on('data', (data) => {
        if (this.child !== spawnedChild) return; // stale child: drop output
        console.error('[WhisperSidecar stderr]', data.toString());
      });

      spawnedChild.on('error', (err) => {
        if (this.child !== spawnedChild) return; // stale child: no shared-state writes
        this.errors++;
        this.lastError = String(err);
        // Never re-emit as EventEmitter 'error' here: with no listener that
        // THROWS (unhandled 'error' event). Record + fail startup safely;
        // post-ready listeners (recognizer) observe via unexpected-exit.
        if (!this.isReady) {
          failStartup(err instanceof Error ? err : new Error(String(err)));
        }
      });

      spawnedChild.on('exit', (code, signal) => {
        // Stale-child guard: a delayed exit from a poisoned/replaced child
        // must not detach the active child, drop readiness, clear its
        // stdout buffer, or reject its pending requests.
        if (this.child !== spawnedChild) return;
        console.log(`[WhisperSidecar] Process exited: code=${code}, signal=${signal}`);
        const wasReady = this.isReady;
        // Detach the exited child so a later start() can respawn cleanly
        // instead of failing with "Sidecar already started" forever.
        this.child = null;
        this.isReady = false;
        this.stdoutBuffer = '';
        // Reject all pending requests: an exit mid-flight must fail closed,
        // never leave a caller awaiting a response forever (worker stop path
        // would otherwise hang until its own timeout).
        for (const [, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout);
          pending.reject(new Error(`Sidecar exited unexpectedly (code=${code}, signal=${signal})`));
        }
        this.pendingRequests.clear();
        if (!settled) {
          // Exit BEFORE readiness: reject startup immediately instead of
          // waiting out the full 30s ready timeout. failStartup also
          // detaches listeners and permits a clean retry.
          failStartup(new Error(`Sidecar exited before ready (code=${code}, signal=${signal})`));
          return;
        }
        // Post-ready unexpected exit (pre-ready failures settled above and
        // must not double-report as crashes).
        if (wasReady && !this.shutdownRequested) {
          this.emit('unexpected-exit', { code, signal });
        }
      });

      // Handle stdout line by line (JSONL)
      spawnedChild.stdout?.on('data', (data) => {
        // Stale-child guard: late output from a poisoned child must neither
        // append to nor clear the replacement child's buffer, and must
        // never settle a pending request belonging to the replacement
        // (handleMessage also enforces strict correlation ids).
        if (this.child !== spawnedChild) return;
        this.stdoutBuffer += data.toString();
        const lines = this.stdoutBuffer.split('\n');
        this.stdoutBuffer = lines.pop() || '';
        for (const line of lines) {
          if (line.trim()) {
            this.handleMessage(line);
          }
        }
      });

      // Wait for ready
      readyHandler = (msg: SidecarMessage) => {
        // Only the active child's ready may satisfy this startup; stdout is
        // already guarded above, this is defense-in-depth.
        if (this.child !== spawnedChild) return;
        if (msg.type === 'ready') {
          this.isReady = true;
          succeedStartup();
        }
      };
      this.on('message', readyHandler);
    });
  }

  /**
   * Sends a message to the sidecar and awaits response with correlation ID.
   */
  private sendRequest(type: string, payload: object, timeoutMs = 30000): Promise<any> {
    // Shutdown takes precedence: once shutdown begins, reject new requests
    // even if a stale child/isReady lingers during teardown.
    if (this.shutdownRequested) {
      throw new Error(`Sidecar shutting down (cannot send '${type}')`);
    }
    if (!this.child || !this.isReady) {
      throw new Error(`Sidecar not ready (cannot send '${type}')`);
    }

    const id = ++this.requestId;
    const message: SidecarMessage = { id, type, ...payload };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        this.errors++;
        this.lastError = `Request ${id} (${type}) timed out after ${timeoutMs}ms`;
        reject(new Error(this.lastError));
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timeout });

      const json = JSON.stringify(message);
      this.child!.stdin?.write(json + '\n', (err) => {
        if (err) {
          clearTimeout(timeout);
          this.pendingRequests.delete(id);
          this.errors++;
          this.lastError = String(err);
          reject(err);
        }
      });
    });
  }

  /**
   * Handles incoming JSONL message from sidecar stdout.
   */
  private handleMessage(line: string): void {
    let msg: SidecarMessage;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      console.error('[WhisperSidecar] Failed to parse JSONL:', line, err);
      this.errors++;
      this.lastError = `JSON parse error: ${err}`;
      return;
    }

    // Check for correlation ID match
    const pending = this.pendingRequests.get(msg.id);
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingRequests.delete(msg.id);
      if (msg.type === 'error') {
        pending.reject(new Error(`${msg.stage}: ${msg.error}`));
      } else {
        pending.resolve(msg);
      }
      return;
    }

    // Unsolicited events (partial, final, etc.)
    this.emit('message', msg);
  }

  /**
   * Starts a new recognition session.
   */
  async startSession(): Promise<void> {
    this.sessionAudioBytes = 0;
    this.sessionStartTime = Date.now();
    await this.sendRequest('start', { sampleRate: 16000 }, 5000);
  }

  /**
   * Pushes audio frame to sidecar.
   * Audio is base64-encoded 16-bit PCM (converted from Float32).
   */
  async pushFrame(samples: Float32Array, tMs: number, seq: number): Promise<void> {
    // Enforce max utterance duration/bytes
    const frameBytes = samples.length * 2; // 16-bit PCM
    this.sessionAudioBytes += frameBytes;

    if (this.sessionAudioBytes > this.MAX_UTTERANCE_BYTES) {
      throw new Error(`Max utterance bytes exceeded (${this.MAX_UTTERANCE_BYTES})`);
    }
    if (Date.now() - this.sessionStartTime > this.MAX_UTTERANCE_MS) {
      throw new Error(`Max utterance duration exceeded (${this.MAX_UTTERANCE_MS}ms)`);
    }

    // Convert Float32 [-1, 1] to Int16 PCM base64.
    // Symmetric /32768 scaling: the Python side divides by 32768, and the
    // WAV diagnostics path reads PCM16 with /32768. Using 32767 here would
    // clip -1.0 asymmetrically and disagree with both decode paths.
    const int16 = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      int16[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
    }
    const pcmBase64 = Buffer.from(int16.buffer).toString('base64');

    await this.sendRequest('push', { pcmBase64, tMs, seq }, 5000);
    this.totalFramesReceived++;
  }

  /**
   * Stops the current session and returns final transcription.
   * This is asynchronous - waits for Whisper to complete inference.
   *
   * Timeout semantics (fail-closed, session-poisoning): if Python does not
   * answer within `timeoutMs` (itself always bounded — see
   * computeInferenceTimeoutMs in whisper.ts) the pending entry is already
   * removed by sendRequest's timer, but the Python child may still be
   * mid-transcription over the OLD session's buffered audio. Trusting
   * correlation ids alone is NOT enough there: if that late stop-complete
   * later arrived it would be ignored as unknown-id (safe), yet the
   * child's internal session/buffer state would still be the poisoned one
   * and a subsequent `start` would reset it only if Python actually
   * processes messages in-order — which it does, but only after finishing
   * the stuck transcription, and its late reply would interleave. So a
   * stop timeout declares the session unusable: session counters reset,
   * the child is killed (bounded wait, then SIGKILL — same pattern as
   * shutdown/failStartup) and detached, and isReady drops. The ORIGINAL
   * timeout error is rethrown unchanged; a timeout never resolves as an
   * empty/partial transcript. The recognizer's next session then runs
   * against a freshly started sidecar (initialize() respawns because
   * this.child is null) — no stale response can settle it.
   */
  async stopSession(timeoutMs = 120000): Promise<WhisperResult> {
    let response: any;
    try {
      response = await this.sendRequest('stop', {}, timeoutMs); // bounded inference timeout
    } catch (err) {
      if (err instanceof Error && /timed out/.test(err.message)) {
        await this.poisonSessionAfterStopTimeout();
      }
      throw err;
    }
    if (response && response.success === false) {
      // Python reports inference failure as stop-complete success:false (not
      // type:error). Never resolve that as a successful empty transcript.
      const detail = typeof response.error === 'string' && response.error ? response.error : 'sidecar inference failed';
      this.errors++;
      this.lastError = detail;
      throw new Error(`Whisper inference failed: ${detail}`);
    }
    this.totalFramesProcessed++;
    const words = Array.isArray(response.words) ? response.words : [];
    // Prefer the sidecar's MEASURED per-stop figures (inferenceMs/audioMs,
    // reported since the temperature-pinning fix). Fallback for an older
    // sidecar: word-span duration only, and NO processing time is invented
    // (previously totals stayed 0 while the recognizer reported its own
    // wall-clock, so the two diagnostics disagreed by construction).
    const measuredInferenceMs = Number.isFinite(response.inferenceMs) && response.inferenceMs >= 0 ? response.inferenceMs : null;
    const measuredAudioMs = Number.isFinite(response.audioMs) && response.audioMs >= 0 ? response.audioMs : null;
    if (measuredInferenceMs !== null) this.totalProcessingTimeMs += measuredInferenceMs;
    if (measuredAudioMs !== null) {
      this.totalAudioDurationMs += measuredAudioMs;
    } else if (words.length > 0) {
      this.totalAudioDurationMs += (words[words.length - 1]?.endMs ?? 0) - (words[0]?.startMs ?? 0);
    }
    return {
      text: typeof response.text === 'string' ? response.text : '',
      words,
      ...(measuredInferenceMs !== null ? { inferenceMs: measuredInferenceMs } : {}),
      ...(measuredAudioMs !== null ? { audioMs: measuredAudioMs } : {}),
    };
  }

  /**
   * Discard all state tied to a session whose `stop` timed out and restart
   * the child bounded (kill -> 2s wait -> SIGKILL, mirroring shutdown()).
   * Best-effort and never throws: the caller rethrows the ORIGINAL timeout
   * error regardless of cleanup outcome. After this returns, this.child
   * is null and isReady is false, no pending request from the poisoned
   * session survives, and any late Python output has no child pump to
   * settle a future request (correlation ids are additionally strict).
   */
  private async poisonSessionAfterStopTimeout(): Promise<void> {
    this.sessionAudioBytes = 0;
    this.sessionStartTime = 0;
    const child = this.child;
    this.child = null;
    this.isReady = false;
    this.stdoutBuffer = '';
    // Any other pending request from the poisoned session must not survive.
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Sidecar session discarded after stop timeout'));
    }
    this.pendingRequests.clear();
    // Notify the recognizer so it resets readiness AND its cached
    // initialization promise (see WhisperRecognizer 'session-invalidated'
    // handler). Without this, initialize() would return the stale resolved
    // promise and never respawn a replacement sidecar on the same instance.
    // Emitted before the bounded kill so awaiters unblock promptly; the
    // kill/SIGKILL below still guarantees no untracked Python process.
    this.emit('session-invalidated', { reason: 'stop-timeout' });
    if (!child) return;
    try { child.stdin?.end(); } catch {}
    try { child.kill(); } catch {}
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      const timer = setTimeout(resolve, 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
  }

  /**
   * Phase 3: stateless snapshot transcription for live partials.
   *
   * Sends the accumulated audio so far as a standalone 'transcribe' request.
   * The Python side decodes it WITHOUT touching its session buffer, so the
   * buffered audio for the final stop() transcript is preserved. Returns the
   * same {text, words} shape as stopSession(). Bounded by the caller's
   * timeout; a timeout here does NOT poison the session (the child may still
   * be busy with this snapshot — the caller must serialize snapshots, see
   * WhisperRecognizer, so at most one is ever in flight and the queued stop
   * simply waits for it via the normal JSONL ordering).
   */
  async transcribeSnapshot(samples: Float32Array, timeoutMs = 30000): Promise<WhisperResult> {
    const int16 = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      int16[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
    }
    const pcmBase64 = Buffer.from(int16.buffer).toString('base64');
    const response: any = await this.sendRequest('transcribe', { pcmBase64, mode: 'partial' }, timeoutMs);
    if (response && response.success === false) {
      const detail = typeof response.error === 'string' && response.error ? response.error : 'sidecar snapshot failed';
      this.errors++;
      this.lastError = detail;
      throw new Error(`Whisper snapshot failed: ${detail}`);
    }
    return {
      text: typeof response.text === 'string' ? response.text : '',
      words: Array.isArray(response.words) ? response.words : [],
    };
  }

  /**
   * Gets diagnostics from sidecar.
   */
  async getDiagnostics(correlationId: string): Promise<WhisperDiagnostics> {
    const response = await this.sendRequest('get-diagnostics', { correlationId }, 5000);
    return response.diagnostics;
  }

  /**
   * Shuts down the sidecar process.
   */
  async shutdown(): Promise<void> {
    // Idempotent: repeated calls no-op once shutdownRequested is set and
    // no child remains (second call finds child===null, pending empty).
    this.shutdownRequested = true;
    const child = this.child;
    // Reject pending requests first so in-flight callers fail fast instead
    // of hanging on a response that will never arrive.
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Sidecar shutdown'));
    }
    this.pendingRequests.clear();
    if (child) {
      const wasReady = this.isReady;
      this.child = null;
      this.isReady = false;
      try {
        if (wasReady) {
          child.stdin?.end();
        }
      } catch {}
      try {
        child.kill();
      } catch {}
      // Wait (bounded) for 'exit' so shutdown() does not resolve while the
      // Python process is still alive holding the model/memory. If exit
      // never arrives, resolve anyway — the SIGKILL below is the backstop.
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
        const timer = setTimeout(resolve, 2000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch {}
      }
    }
  }

  getDiagnosticsSnapshot(): Partial<WhisperDiagnostics> {
    return {
      modelLoaded: this.isReady,
      runtime: 'faster-whisper',
      threads: this.config.threads,
      totalAudioDurationMs: this.totalAudioDurationMs,
      totalProcessingTimeMs: this.totalProcessingTimeMs,
      realTimeFactor: this.totalAudioDurationMs > 0 ? this.totalProcessingTimeMs / this.totalAudioDurationMs : 0,
      framesReceived: this.totalFramesReceived,
      framesProcessed: this.totalFramesProcessed,
      errors: this.errors,
      lastError: this.lastError,
      pythonPid: this.pythonPid ?? 0,
    };
  }

  isSidecarReady(): boolean {
    return this.isReady && this.child !== null && !this.shutdownRequested;
  }

  /** Best-effort synchronous kill (worker 'exit' path; see shutdown() for graceful). */
  kill(): void {
    try { this.child?.kill(); } catch {}
    this.child = null;
    this.isReady = false;
  }
}