import { describe, it, expect, afterEach } from 'vitest';
import { fork, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Regression tests for the live session-1 startup/cleanup failure
 * (2026-12-15): the renderer confirmed cleanup, main sent worker stop(1),
 * and the worker rejected it ("Stale or missing sessionId", current=null)
 * because session 1 had already finalized (or never started). Main treated
 * that error as authoritative failure and retained session locks forever,
 * bricking capture restart.
 *
 * Protocol contract now enforced by the REAL worker (forked, Sherpa stub
 * mode under VITEST — same selection logic as production worker.ts):
 *  - duplicate stop for an already-finalized session -> idempotent
 *    stop-complete replay, NO second final, NO error;
 *  - stop for a never-started session (stop raced ahead of start) ->
 *    no-op stop-complete (nothing buffered, nothing emitted);
 *  - stop for a superseded session (older than last finalized, or any
 *    mismatch while another session is active) -> still an error;
 *  - stop with missing sessionId -> still an error;
 *  - every stop gets exactly one terminal response (no silent hang);
 *  - after resolution, a NEW session starts and stops cleanly (capture
 *    restart is possible — the reported bricked state).
 * NOTE: stub recognizer — proves protocol/session correlation, not audio.
 * Real Whisper evidence remains npm run diagnose + live E2E.
 */
describe('Worker stop idempotency (real forked worker)', () => {
  let child: ChildProcess | null = null;
  const workerPath = path.join(__dirname, '..', '..', 'dist', 'worker.js');

  function startWorker(): { msgs: any[]; waitFor: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any> } {
    expect(fs.existsSync(workerPath), `built worker missing at ${workerPath} (run npm run build)`).toBe(true);
    const msgs: any[] = [];
    child = fork(workerPath, [], {
      env: { ...process.env, VITEST: 'true', NODE_ENV: 'test', TALKLOCK_LIVE_STREAMING: 'true' },
      silent: true,
    });
    child.on('message', (m: any) => msgs.push(m));
    const waitFor = (pred: (m: any) => boolean, timeoutMs = 8000) =>
      new Promise<any>((resolve, reject) => {
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
          const hit = msgs.find(pred);
          if (hit) { clearInterval(timer); resolve(hit); }
          else if (Date.now() > deadline) { clearInterval(timer); reject(new Error('timeout waiting for worker message; got: ' + JSON.stringify(msgs))); }
        }, 15);
      });
    return { msgs, waitFor };
  }

  afterEach(() => {
    try { child?.kill(); } catch {}
    child = null;
  });

  const frame = { samples: new Array(1600).fill(0.1), sampleRate: 16000, tMs: 0, seq: 1 };

  it('duplicate stop after finalization replays stop-complete (no error, exactly one final), then capture restarts', async () => {
    const { msgs, waitFor } = startWorker();
    await waitFor((m) => m.event === 'ready');
    child!.send({ action: 'start', sessionId: 1 });
    await waitFor((m) => m.event === 'start-complete' && m.sessionId === 1);
    child!.send({ action: 'push', sessionId: 1, frame });
    child!.send({ action: 'stop', sessionId: 1 });
    await waitFor((m) => m.event === 'stop-complete' && m.sessionId === 1);
    const finalsAfterFirst = msgs.filter((m) => m.event === 'final' && m.sessionId === 1).length;

    // Duplicate stop (the live failure): must be an idempotent ack.
    child!.send({ action: 'stop', sessionId: 1 });
    await new Promise((r) => setTimeout(r, 500));
    const dupAcks = msgs.filter((m) => m.event === 'stop-complete' && m.sessionId === 1);
    expect(dupAcks.length).toBe(2); // original + idempotent replay
    expect(msgs.filter((m) => m.event === 'error' && m.sessionId === 1)).toHaveLength(0);
    expect(msgs.filter((m) => m.event === 'final' && m.sessionId === 1)).toHaveLength(finalsAfterFirst); // no second final

    // Capture restart after the duplicate: session 2 clean lifecycle.
    child!.send({ action: 'start', sessionId: 2 });
    await waitFor((m) => m.event === 'start-complete' && m.sessionId === 2);
    child!.send({ action: 'stop', sessionId: 2 });
    await waitFor((m) => m.event === 'stop-complete' && m.sessionId === 2);
  }, 30000);

  it('stop before any start is a no-op ack; superseded and missing-id stops still error', async () => {
    const { msgs, waitFor } = startWorker();
    await waitFor((m) => m.event === 'ready');

    // Stop-before-start (short tap racing ahead of worker start).
    child!.send({ action: 'stop', sessionId: 7 });
    await waitFor((m) => m.event === 'stop-complete' && m.sessionId === 7);
    expect(msgs.filter((m) => m.event === 'error')).toHaveLength(0);

    // Real session 7 lifecycle.
    child!.send({ action: 'start', sessionId: 7 });
    await waitFor((m) => m.event === 'start-complete' && m.sessionId === 7);
    child!.send({ action: 'push', sessionId: 7, frame });
    child!.send({ action: 'stop', sessionId: 7 });
    // Sherpa stub stop-complete carries no `words` count (Whisper branch
    // does); assert via the emitted final instead.
    await waitFor((m) => m.event === 'final' && m.sessionId === 7 && m.hypothesis?.words?.length > 0);
    await waitFor((m) => m.event === 'stop-complete' && m.sessionId === 7 && msgs.filter((x) => x.event === 'stop-complete' && x.sessionId === 7).length >= 2);

    // Session 8 active: stop(7) is genuinely stale -> error, 8 unaffected.
    child!.send({ action: 'start', sessionId: 8 });
    await waitFor((m) => m.event === 'start-complete' && m.sessionId === 8);
    child!.send({ action: 'stop', sessionId: 7 });
    await waitFor((m) => m.event === 'error' && m.sessionId === 7);
    child!.send({ action: 'stop', sessionId: 8 });
    await waitFor((m) => m.event === 'stop-complete' && m.sessionId === 8);

    // Superseded after finalization: stop(7) still errors (not replayed).
    const errCountBefore = msgs.filter((m) => m.event === 'error' && m.sessionId === 7).length;
    child!.send({ action: 'stop', sessionId: 7 });
    await new Promise((r) => setTimeout(r, 400));
    expect(msgs.filter((m) => m.event === 'error' && m.sessionId === 7).length).toBeGreaterThan(errCountBefore);

    // Missing sessionId: error, no hang.
    child!.send({ action: 'stop' });
    await waitFor((m) => m.event === 'error' && m.stage === 'stop');
  }, 30000);
});
