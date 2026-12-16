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
// Outcome of the most recently FINALIZED session. Stop is idempotent per
// session id (protocol-level, not error suppression): a duplicate stop for
// an already-finalized session replays the recorded outcome instead of
// re-finalizing or erroring. Session ids are monotonic from main, so:
//   target === lastFinalized.sid  -> replay outcome (ok: stop-complete, error: error)
//   target >  lastFinalized.sid (or none) with no active session -> session
//     never started here (stop raced ahead of start / start failed): there
//     is nothing to finalize, ack stop-complete with 0 words.
//   target <  lastFinalized.sid, or target !== current while active ->
//     genuinely stale/superseded: error (unchanged strict behavior).
let lastFinalizedSessionId: number | null = null;
let lastFinalizedOutcome: 'ok' | 'error' = 'ok';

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

    // Phase 3: Whisper snapshot partials (stateless re-decodes, single-flight,
    // trailing-word holdback) are forwarded like Sherpa partials. The
    // exactly-once final hypothesis is emitted through stopAsync(), which
    // must complete before stop-complete is sent. Partials carry the CURRENT
    // worker session id at emission time; main re-validates session
    // correlation before consuming them, so a superseded session's partial
    // is dropped there.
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
        const sendStopError = (error: string, stage = 'stop') => {
          if (process.send) process.send({ event: 'error', stage, sessionId: targetSid, error });
        };
        const sendStopComplete = (words = 0) => {
          if (process.send) process.send({ event: 'stop-complete', sessionId: targetSid, success: true, words });
        };
        // Idempotent-terminal resolution when there is NO active session to
        // finalize for targetSid. Returns true when the stop was fully
        // answered here (duplicate replay or never-started no-op). This is
        // NOT blanket stale suppression: a superseded sid (older than the
        // last finalized session, and not that session itself) still errors.
        const resolveWithoutActiveSession = (): boolean => {
          if (targetSid === undefined || targetSid === null) {
            console.warn('[Worker] Rejecting stop action with missing sessionId');
            sendStopError('Stale or missing sessionId for stop');
            return true;
          }
          if (lastFinalizedSessionId !== null && targetSid === lastFinalizedSessionId) {
            // Duplicate stop for the session that JUST finalized: replay its
            // recorded outcome. No second finalization, no second 'final'.
            if (lastFinalizedOutcome === 'ok') {
              console.log('[Worker] Duplicate stop for already-finalized session', targetSid, ': replaying stop-complete (idempotent)');
              sendStopComplete(0);
            } else {
              console.warn('[Worker] Duplicate stop for already-finalized session', targetSid, ': replaying finalize error (idempotent)');
              sendStopError('Finalize failed for session (duplicate stop replay)', 'finalize');
            }
            return true;
          }
          if (lastFinalizedSessionId === null || targetSid > lastFinalizedSessionId) {
            // Never started in this worker (stop raced ahead of start, or the
            // start failed and cleared state): nothing buffered, nothing to
            // finalize. Truthful no-op ack so main's cleanup can release
            // locks without inserting anything (no final was emitted).
            console.warn('[Worker] Stop for never-started session', targetSid, '(current:', currentWorkerSessionId, '): acking no-op stop-complete');
            sendStopComplete(0);
            return true;
          }
          console.warn('[Worker] Rejecting stale stop action sessionId:', targetSid, 'lastFinalized:', lastFinalizedSessionId, 'current:', currentWorkerSessionId);
          sendStopError('Stale or missing sessionId for stop');
          return true;
        };
        // Idempotent stop: a duplicate stop for the session already being
        // finalized joins the in-flight stop instead of erroring or racing
        // a second finalization (currentWorkerSessionId is cleared only in
        // the stop's finally, so the duplicate still matches here). After
        // the join, answer deterministically from the recorded outcome so
        // every stop request gets exactly one terminal response.
        if (targetSid !== undefined && targetSid !== null && targetSid === stoppingSessionId) {
          await stopPromise;
          if (currentWorkerSessionId === null && lastFinalizedSessionId === targetSid) {
            if (lastFinalizedOutcome === 'ok') sendStopComplete(0);
            else sendStopError('Finalize failed for session (duplicate stop replay)', 'finalize');
          }
          return;
        }
        if (targetSid === undefined || targetSid === null || targetSid !== currentWorkerSessionId) {
          if (currentWorkerSessionId === null) {
            resolveWithoutActiveSession();
          } else {
            console.warn('[Worker] Rejecting stale or missing stop action sessionId:', targetSid, 'current:', currentWorkerSessionId);
            sendStopError('Stale or missing sessionId for stop');
          }
          return;
        }
        // Serialize stop calls: only one stop in flight at a time.
        // Prevent stale session results entering a newer session. Also wait
        // for any in-flight start so stop/finalize cannot race model load.
        await startPromise;
        await stopPromise;
        // Re-validate after awaits: a concurrent stop may have completed.
        // Never return silently (main would hang to its timeout): answer
        // from the recorded outcome, ack a never-started no-op, or error.
        if (currentWorkerSessionId !== targetSid) {
          resolveWithoutActiveSession();
          return;
        }
        stoppingSessionId = targetSid;
        stopPromise = (async () => {
          try {
            if (USE_SHERPA_ROLLBACK) {
              // Sherpa: synchronous stop flush
              recognizer.stop();
              lastFinalizedSessionId = targetSid;
              lastFinalizedOutcome = 'ok';
              if (process.send) {
                process.send({ event: 'stop-complete', sessionId: targetSid, success: true });
              }
            } else {
              // Whisper: async finalization. stopAsync() must complete
              // (inference + final hypothesis delivery) BEFORE we send
              // stop-complete. Never ack before finalization.
              const hypothesis: Hypothesis = await (recognizer as any).stopAsync();
              lastFinalizedSessionId = targetSid;
              lastFinalizedOutcome = 'ok';
              if (process.send) {
                process.send({ event: 'stop-complete', sessionId: targetSid, success: true, words: hypothesis?.words?.length ?? 0 });
              }
              // The final hypothesis (if any) was already forwarded via the
              // 'final' listener above, before this stop-complete.
            }
          } catch (err) {
            console.error('[Worker] Finalize/stop stage error:', err);
            lastFinalizedSessionId = targetSid;
            lastFinalizedOutcome = 'error';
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