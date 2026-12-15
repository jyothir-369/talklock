import { Hypothesis, AudioFrame, validatePositiveIntSeq } from '@talklock/core';
import { WhisperRecognizer } from './whisper.js';
import { SherpaRecognizer } from './sherpa.js';

console.log('[Worker] Starting worker process, pid:', process.pid);

// Rollback flag: set TALKLOCK_USE_SHERPA=true to fall back to Sherpa recognizer.
// Whisper is the intended default; Sherpa remains available as dormant rollback
// until Whisper passes integration and live acceptance.
// Test environments (VITEST/NODE_ENV=test) select the Sherpa stub recognizer —
// mirroring SherpaRecognizer's own test-stub gating — unless a test explicitly
// opts into Whisper with TALKLOCK_USE_WHISPER=true. Production never sets these.
const IS_TEST_ENV = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
const USE_SHERPA_ROLLBACK =
  process.env.TALKLOCK_USE_SHERPA === 'true' ||
  (IS_TEST_ENV && process.env.TALKLOCK_USE_WHISPER !== 'true');

let recognizer: any;
let currentWorkerSessionId: number | null = null;
let stopPromise: Promise<void> = Promise.resolve(); // guards async stop ordering
let startPromise: Promise<void> = Promise.resolve(); // serializes start vs stop
let stoppingSessionId: number | null = null; // session whose stop is in flight (idempotent re-stop)

try {
  if (USE_SHERPA_ROLLBACK) {
    const sherpa = new SherpaRecognizer();
    recognizer = sherpa;
    console.log('[Worker] Using Sherpa recognizer (rollback mode)');

    recognizer.on('partial', (h: Hypothesis) => {
      if (process.send) {
        process.send({ event: 'partial', sessionId: currentWorkerSessionId, hypothesis: h });
      }
    });

    recognizer.on('final', (h: Hypothesis) => {
      if (process.send) {
        process.send({ event: 'final', sessionId: currentWorkerSessionId, hypothesis: h });
      }
    });
  } else {
    const whisper = new WhisperRecognizer();
    recognizer = whisper;
    console.log('[Worker] Using Whisper Small INT8 recognizer (default)');

    // Whisper is batch-mode: no partials are ever emitted.
    // Its exactly-once final hypothesis is emitted through stopAsync(),
    // which must complete before stop-complete is sent.
    recognizer.on('final', (h: Hypothesis) => {
      if (process.send) {
        process.send({ event: 'final', sessionId: currentWorkerSessionId, hypothesis: h });
      }
    });
  }

  process.on('message', (msg: { action: string; sessionId?: number; frame?: AudioFrame }) => {
    const handleAsync = async () => {
      if (msg.action === 'start') {
        // Serialize starts behind any in-flight stop so a restart can never
        // interleave with the previous session's finalization.
        await stopPromise;
        if (msg.sessionId === undefined || msg.sessionId === null) {
          console.error('[Worker] Rejecting start action with missing sessionId');
          if (process.send) process.send({ event: 'error', stage: 'start', error: 'Missing sessionId' });
          return;
        }
        if (currentWorkerSessionId !== null) {
          console.error('[Worker] Rejecting start action while another session is active:', currentWorkerSessionId);
          if (process.send) process.send({ event: 'error', stage: 'start', sessionId: msg.sessionId, error: 'Session already active' });
          return;
        }
        currentWorkerSessionId = msg.sessionId;
        const startSid = msg.sessionId;
        startPromise = (async () => {
          try {
            if (USE_SHERPA_ROLLBACK) {
              recognizer.start();
              if (process.send) {
                process.send({ event: 'start-complete', sessionId: startSid, success: true });
              }
            } else {
              // Whisper: sidecar + model must load (ready) before start-complete.
              // Fail-closed: missing runtime/model is a startup error.
              // Never leave this session half-started on failure.
              if (typeof (recognizer as any).initialize === 'function') {
                await (recognizer as any).initialize();
              }
              recognizer.start();
              if (process.send) {
                process.send({ event: 'start-complete', sessionId: startSid, success: true });
              }
            }
          } catch (err) {
            console.error('[Worker] Start stage error:', err);
            if (process.send) {
              process.send({ event: 'error', stage: 'start', sessionId: startSid, error: String(err) });
            }
            if (currentWorkerSessionId === startSid) {
              currentWorkerSessionId = null;
            }
          }
        })();
        await startPromise;
      } else if (msg.action === 'stop') {
        const targetSid = msg.sessionId;
        // Idempotent stop: a duplicate stop for the session already being
        // finalized joins the in-flight stop instead of erroring or racing
        // a second finalization (currentWorkerSessionId is cleared only in
        // the stop's finally, so the duplicate still matches here).
        if (targetSid !== undefined && targetSid !== null && targetSid === stoppingSessionId) {
          await stopPromise;
          return;
        }
        if (targetSid === undefined || targetSid === null || currentWorkerSessionId === null || targetSid !== currentWorkerSessionId) {
          console.warn('[Worker] Rejecting stale or missing stop action sessionId:', targetSid, 'current:', currentWorkerSessionId);
          if (process.send) process.send({ event: 'error', stage: 'stop', sessionId: targetSid, error: 'Stale or missing sessionId for stop' });
          return;
        }
        // Serialize stop calls: only one stop in flight at a time.
        // Prevent stale session results entering a newer session. Also wait
        // for any in-flight start so stop/finalize cannot race model load.
        await startPromise;
        await stopPromise;
        // Re-validate after awaits: a concurrent stop may have completed.
        if (currentWorkerSessionId !== targetSid) {
          return;
        }
        stoppingSessionId = targetSid;
        stopPromise = (async () => {
          try {
            if (USE_SHERPA_ROLLBACK) {
              // Sherpa: synchronous stop flush
              recognizer.stop();
              if (process.send) {
                process.send({ event: 'stop-complete', sessionId: targetSid, success: true });
              }
            } else {
              // Whisper: async finalization. stopAsync() must complete
              // (inference + final hypothesis delivery) BEFORE we send
              // stop-complete. Never ack before finalization.
              const hypothesis: Hypothesis = await (recognizer as any).stopAsync();
              if (process.send) {
                process.send({ event: 'stop-complete', sessionId: targetSid, success: true, words: hypothesis?.words?.length ?? 0 });
              }
              // The final hypothesis (if any) was already forwarded via the
              // 'final' listener above, before this stop-complete.
            }
          } catch (err) {
            console.error('[Worker] Finalize/stop stage error:', err);
            if (process.send) {
              process.send({ event: 'error', stage: 'finalize', sessionId: targetSid, error: String(err) });
            }
          } finally {
            if (currentWorkerSessionId === targetSid) {
              currentWorkerSessionId = null;
            }
            stoppingSessionId = null;
          }
        })();

        await stopPromise;
      } else if (msg.action === 'push' && msg.frame) {
        if (msg.sessionId === undefined || msg.sessionId === null || currentWorkerSessionId === null || msg.sessionId !== currentWorkerSessionId) {
          if (process.send) process.send({ event: 'error', stage: 'push', sessionId: msg.sessionId, error: 'Stale or missing sessionId for push' });
          return;
        }
        if (!validatePositiveIntSeq(msg.frame.seq)) {
          console.error('[Worker] Rejecting frame with malformed sequence number:', msg.frame.seq);
          if (process.send) {
            process.send({ event: 'error', stage: 'push', sessionId: currentWorkerSessionId, error: 'Malformed or missing frame sequence number' });
          }
          return;
        }
        const seq = msg.frame.seq;
        try {
          const samples = new Float32Array(msg.frame.samples);
          recognizer.push({ ...msg.frame, samples, seq });
          if (process.send) {
            process.send({ event: 'frame-ack', sessionId: currentWorkerSessionId, seq });
          }
        } catch (err) {
          console.error('[Worker] Push stage error:', err);
          if (process.send) {
            process.send({ event: 'error', stage: 'push', sessionId: msg.sessionId, error: String(err) });
          }
        }
      } else if (msg.action === 'get-diagnostics' || msg.action === 'diagnostics') {
        if (process.send) {
          try {
            const diag = typeof (recognizer as any).getDiagnostics === 'function' ? (recognizer as any).getDiagnostics() : null;
            process.send({
              event: 'diagnostics-response',
              correlationId: (msg as any).correlationId,
              sessionId: currentWorkerSessionId,
              diagnostics: diag,
              recognizerKind: USE_SHERPA_ROLLBACK ? 'sherpa' : 'whisper-small-int8',
            });
          } catch (err) {
            process.send({
              event: 'diagnostics-response',
              correlationId: (msg as any).correlationId,
              sessionId: currentWorkerSessionId,
              error: String(err),
              recognizerKind: USE_SHERPA_ROLLBACK ? 'sherpa' : 'whisper-small-int8',
            });
          }
        }
      }
    };

    // Handle message asynchronously (start can await model load).
    // Never let a handler rejection become an unhandled rejection that
    // silently kills the worker with no IPC error to main.
    handleAsync().catch((err) => {
      console.error('[Worker] Unhandled message-handler error:', err);
      if (process.send) {
        process.send({ event: 'error', stage: 'handler', sessionId: (msg as any)?.sessionId, error: String(err) });
      }
    });
  });

  // Teardown: on disconnect/exit, shut the recognizer/sidecar down so the
  // Python sidecar is never orphaned holding the model (killing only this
  // Node worker would leak the sidecar process on Windows).
  const shutdownRecognizer = async () => {
    try {
      if (typeof (recognizer as any)?.shutdown === 'function') {
        await (recognizer as any).shutdown();
      }
    } catch (err) {
      console.error('[Worker] Recognizer shutdown error:', err);
    }
  };
  process.on('disconnect', () => { void shutdownRecognizer(); });
  process.on('exit', () => {
    // Best-effort synchronous hint: closing stdin lets the Python sidecar
    // see EOF and exit; async shutdown above handles the graceful path.
    try { (recognizer as any)?.getSidecar?.()?.kill?.(); } catch {}
  });

  if (process.send) {
    console.log('[Worker] Sending ready event');
    process.send({ event: 'ready', recognizerKind: USE_SHERPA_ROLLBACK ? 'sherpa' : 'whisper-small-int8' });
  }
} catch (err) {
  console.error('[Worker] Initialization error:', err);
  if (process.send) {
    process.send({ event: 'error', error: String(err) });
  }
  process.exit(1);
}