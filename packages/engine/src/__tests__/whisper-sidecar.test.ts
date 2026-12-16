import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WhisperSidecar } from '../whisper-sidecar.js';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

// Mock child_process.spawn so start() lifecycle tests control the fake
// child without launching a real Python process. Model-dir validation uses
// a real temp dir with a model.bin so start() reaches spawn().
vi.mock('child_process', async (importOriginal: any) => {
  const actual: any = await importOriginal();
  return { ...actual, spawn: vi.fn() };
});
import { spawn } from 'child_process';

/**
 * Protocol tests for WhisperSidecar JSONL correlation/failure handling.
 *
 * The sidecar spawns a real Python process in production; here we inject a
 * fake ChildProcess by stubbing spawn-like surface via Object.create on the
 * sidecar and replacing its private child. These tests exercise:
 *  - strict correlation-ID matching (mismatched ids ignored, correct id settles)
 *  - malformed JSONL lines are ignored (not fatal) and recorded as errors
 *  - request timeout rejects with a clear error
 *  - error responses reject the pending request
 *  - no audio is written to disk (sidecar surface has no fs writes; asserted
 *    by inspecting that stdin only receives protocol JSON)
 * NOTE: real sidecar round-trip is proven by npm run diagnose, not here.
 */

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn((data: string, cb?: any) => { cb?.(); return true; }), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  pid = 4242;
  // exitCode/signalCode mirror the real ChildProcess surface read by
  // shutdown()/failStartup()'s bounded wait; kill() records the call and
  // reports exit — unless neverExits is set (stubborn-child simulation:
  // kill() is recorded but 'exit' never fires and exitCode stays null).
  exitCode: number | null = null;
  signalCode: string | null = null;
  neverExits = false;
  kill = vi.fn((_sig?: string) => {
    if (!this.neverExits && this.exitCode === null && this.signalCode === null) {
      this.exitCode = 0;
      queueMicrotask(() => this.emit('exit', 0, null));
    }
    return true;
  });

  emitLine(obj: any) {
    this.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
  }
  emitRaw(line: string) {
    this.stdout.emit('data', Buffer.from(line + '\n'));
  }
}

function makeSidecar(child: FakeChild): WhisperSidecar {
  const sidecar: any = new WhisperSidecar({
    modelDir: '/nonexistent-models-for-test',
    threads: 2,
    pythonExecutable: 'python',
  });
  sidecar.child = child;
  sidecar.isReady = true;
  // Wire the same stdout JSONL pump used in start() (start() itself is not
  // called here because it would spawn a real Python process). Unsolicited
  // messages (id 0 'ready', mismatched ids) are re-emitted as 'message'.
  child.stdout.on('data', (data: Buffer) => {
    sidecar.stdoutBuffer += data.toString();
    const lines = sidecar.stdoutBuffer.split('\n');
    sidecar.stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) sidecar.handleMessage(line);
    }
  });
  return sidecar;
}

describe('WhisperSidecar JSONL correlation', () => {
  it('settles only on the message with the matching correlation id', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    const p = (sidecar as any).sendRequest('stop', {}, 1000);
    const id = (child.stdin.write as any).mock.calls[0][0];
    const reqId = JSON.parse(id).id;
    // Mismatched id must be ignored (goes to 'message' path, does not settle).
    child.emitLine({ id: reqId + 999, type: 'stop-complete', success: true, words: [] });
    // Correct id settles.
    child.emitLine({ id: reqId, type: 'stop-complete', success: true, text: 'hi', words: [{ text: 'hi', startMs: 0, endMs: 100 }] });
    const res = await p;
    expect(res.text).toBe('hi');
    expect(res.words).toHaveLength(1);
  });

  it('malformed JSONL lines are ignored and counted as errors, valid lines still settle', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    const p = (sidecar as any).sendRequest('stop', {}, 1000);
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitRaw('this is { not json');
    child.emitLine({ id: reqId, type: 'stop-complete', success: true, text: '', words: [] });
    const res = await p;
    expect(res.type).toBe('stop-complete');
    expect((sidecar as any).errors).toBeGreaterThan(0);
  });

  it('error response rejects the pending request with stage info', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    const p = (sidecar as any).sendRequest('push', { pcmBase64: 'AAAA' }, 1000);
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitLine({ id: reqId, type: 'error', stage: 'push', error: 'bad pcm' });
    await expect(p).rejects.toThrow(/push: bad pcm/);
  });

  it('request without a matching response times out (fail-closed, never silently drops)', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    await expect((sidecar as any).sendRequest('stop', {}, 50)).rejects.toThrow(/timed out/);
    expect((sidecar as any).pendingRequests.size).toBe(0);
  });

  it('pushFrame base64-encodes PCM16 over stdin and never writes files', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    // Initialize a valid session first: startSession() resets
    // sessionStartTime/sessionAudioBytes (otherwise pushFrame's duration
    // guard compares against the zero-initialized start time and rejects).
    const startP = sidecar.startSession();
    const startMsg = JSON.parse((child.stdin.write as any).mock.calls[0][0] as string);
    expect(startMsg.type).toBe('start');
    child.emitLine({ id: startMsg.id, type: 'start-complete' });
    await startP;
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const p = sidecar.pushFrame(samples, 0, 1);
    const written = (child.stdin.write as any).mock.calls[1][0] as string;
    const msg = JSON.parse(written);
    expect(msg.type).toBe('push');
    expect(msg.seq).toBe(1);
    const decoded = Buffer.from(msg.pcmBase64, 'base64');
    // 5 samples -> 10 bytes of PCM16 with symmetric /32768 scaling
    // (Python divides by 32768; WAV path reads /32768): 1.0 -> 32767
    // (clamped), -1.0 -> -32768, 0.5 -> 16384, -0.5 -> -16384.
    expect(decoded.length).toBe(10);
    expect(decoded.readInt16LE(2)).toBe(16384);
    expect(decoded.readInt16LE(4)).toBe(-16384);
    expect(decoded.readInt16LE(6)).toBe(32767);
    expect(decoded.readInt16LE(8)).toBe(-32768);
    child.emitLine({ id: msg.id, type: 'frame-ack', seq: 1 });
    await p;
    // Only protocol JSON went to stdin; no file paths in the payload.
    expect(msg).not.toHaveProperty('path');
    expect(msg).not.toHaveProperty('file');
  });

  it('pushFrame enforces max utterance bytes before writing', async () => {
    const child = new FakeChild();
    const sidecar = makeSidecar(child);
    const huge = new Float32Array(16000 * 121); // > 120s segment backstop (continuous dictation)
    await expect(sidecar.pushFrame(huge, 0, 1)).rejects.toThrow(/Max utterance (bytes|duration) exceeded/);
    expect((child.stdin.write as any).mock.calls).toHaveLength(0);
  });
});

describe('WhisperSidecar lifecycle guards', () => {
  it('rejects requests before the sidecar is ready', () => {
    const sidecar: any = new WhisperSidecar({ modelDir: '/x', threads: 2, pythonExecutable: 'python' });
    expect(() => sidecar.sendRequest('stop', {})).toThrow(/not ready/);
  });

  it('start() fails closed when the model directory is missing', async () => {
    const sidecar = new WhisperSidecar({
      modelDir: '/definitely/not/a/real/model/dir',
      threads: 2,
      pythonExecutable: 'python',
    });
    await expect(sidecar.start()).rejects.toThrow(/Whisper model not found/);
  });

  it('child exit rejects all pending requests (fail-closed, no hang)', async () => {
    const child = new FakeChild();
    const sidecar: any = new WhisperSidecar({ modelDir: '/x', threads: 2, pythonExecutable: 'python' });
    sidecar.child = child;
    sidecar.isReady = true;
    // Wire the same stdout pump + exit handling as start() in production.
    child.stdout.on('data', (data: Buffer) => {
      sidecar.stdoutBuffer += data.toString();
      const lines = sidecar.stdoutBuffer.split('\n');
      sidecar.stdoutBuffer = lines.pop() || '';
      for (const line of lines) if (line.trim()) sidecar.handleMessage(line);
    });
    child.on('exit', (code: number, signal: string | null) => {
      for (const [, pending] of sidecar.pendingRequests) {
        clearTimeout(pending.timeout);
        pending.reject(new Error(`Sidecar exited unexpectedly (code=${code}, signal=${signal})`));
      }
      sidecar.pendingRequests.clear();
    });
    const p = sidecar.sendRequest('stop', {}, 1000);
    child.emit('exit', 3, null);
    await expect(p).rejects.toThrow(/exited unexpectedly/);
    expect(sidecar.pendingRequests.size).toBe(0);
  });

  it('stop timeout poisons the session: bounded kill, detached child, counters reset, late response cannot settle the next session', async () => {
    vi.useFakeTimers();
    try {
      const child = new FakeChild();
      child.neverExits = true; // initial kill() must NOT exit: forces the 2s bounded wait + SIGKILL escalation below
      const sidecar: any = makeSidecar(child);
      sidecar.sessionAudioBytes = 12345;
      sidecar.sessionStartTime = 999;
      // A stray pending request from the poisoned session must not survive cleanup.
      const stray = (sidecar as any).sendRequest('push', { pcmBase64: 'AAAA' }, 60000);
      const strayAssertion = expect(stray).rejects.toThrow(/discarded after stop timeout/);
      const p = sidecar.stopSession(1000);
      // The stop request times out (fake child never answers): the test-level
      // assertion is created AFTER the timers advance, so no unawaited
      // .rejects promise exists while cleanup is still running.
      const timedOut = p.then(
        () => { throw new Error('stopSession must never resolve on timeout'); },
        (e: Error) => e,
      );
      await vi.advanceTimersByTimeAsync(1000); // stop timeout fires -> poison begins (kills, waits 2s)
      expect(child.kill).toHaveBeenCalledWith();
      expect((sidecar as any).child).toBeNull(); // detached immediately
      expect((sidecar as any).isReady).toBe(false);
      expect((sidecar as any).sessionAudioBytes).toBe(0); // poisoned counters reset
      expect((sidecar as any).sessionStartTime).toBe(0);
      await vi.advanceTimersByTimeAsync(2000); // bounded grace -> SIGKILL backstop, then reject
      const err = await timedOut;
      expect(err.message).toMatch(/timed out after 1000ms/); // ORIGINAL timeout error, fail-closed
      await strayAssertion;
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect((sidecar as any).pendingRequests.size).toBe(0);

      // Late stop-complete for the poisoned request id: no pending entry may
      // settle, and it must be treated as an unknown/unsolicited message.
      const lateId = JSON.parse((child.stdin.write as any).mock.calls[1][0] as string).id;
      const lateMessages: any[] = [];
      sidecar.on('message', (m: any) => lateMessages.push(m));
      child.emitLine({ id: lateId, type: 'stop-complete', success: true, text: 'late', words: [{ text: 'late', startMs: 0, endMs: 100 }] });
      expect((sidecar as any).pendingRequests.has(lateId)).toBe(false);
      expect(lateMessages.some((m) => m.id === lateId && m.type === 'stop-complete')).toBe(true);

      // A NEW session on a fresh child settles only on its OWN response.
      const child2 = new FakeChild();
      sidecar.child = child2;
      sidecar.isReady = true;
      child2.stdout.on('data', (data: Buffer) => {
        sidecar.stdoutBuffer += data.toString();
        const lines = sidecar.stdoutBuffer.split('\n');
        sidecar.stdoutBuffer = lines.pop() || '';
        for (const line of lines) if (line.trim()) sidecar.handleMessage(line);
      });
      const p2 = sidecar.stopSession(5000);
      const reqId2 = JSON.parse((child2.stdin.write as any).mock.calls[0][0] as string).id;
      child2.emitLine({ id: reqId2, type: 'stop-complete', success: true, text: 'clean', words: [{ text: 'clean', startMs: 0, endMs: 50 }] });
      const res2 = await p2;
      expect(res2.text).toBe('clean');
    } finally {
      vi.useRealTimers();
    }
  });

  it('delayed exit from child 1 cannot clear child 2 (real start() handlers)', async () => {
    const { sidecar, modelDir } = (() => {
      const os = require('os');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talklock-whisper-test-'));
      const sub = path.join(tmp, 'small.en');
      fs.mkdirSync(sub);
      fs.writeFileSync(path.join(sub, 'model.bin'), 'fake');
      return { sidecar: new WhisperSidecar({ modelDir: tmp, threads: 2, pythonExecutable: 'python' }) as any, modelDir: tmp };
    })();
    void modelDir;
    const child1 = new FakeChild();
    child1.neverExits = true; // survives kill: poison wait engages, then we deliver a LATE exit by hand
    vi.mocked(spawn).mockReturnValueOnce(child1 as any);
    const start1 = sidecar.start();
    child1.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await start1;
    // Poison via a stop timeout (bounded: 20ms timeout + 2s wait).
    const stopP = sidecar.stopSession(20);
    const stopAssert = expect(stopP).rejects.toThrow(/timed out after 20ms/);
    await new Promise((r) => setTimeout(r, 2100)); // let the bounded wait + SIGKILL finish
    await stopAssert;
    expect(child1.kill).toHaveBeenCalledWith('SIGKILL');
    expect(sidecar.child).toBeNull();
    // Fresh replacement child 2.
    const child2 = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child2 as any);
    const start2 = sidecar.start();
    child2.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await start2;
    expect(sidecar.child).toBe(child2);
    expect(sidecar.isSidecarReady()).toBe(true);
    const p2 = sidecar.sendRequest('stop', {}, 5000);
    const reqId2 = JSON.parse((child2.stdin.write as any).mock.calls[0][0] as string).id;
    // Delayed exit from the stale child 1 must be ignored completely.
    child1.exitCode = null; child1.signalCode = null;
    child1.emit('exit', null, 'SIGKILL');
    expect(sidecar.child).toBe(child2);
    expect(sidecar.isReady).toBe(true);
    expect(sidecar.pendingRequests.has(reqId2)).toBe(true);
    // Child 2 still settles its own request.
    child2.emitLine({ id: reqId2, type: 'stop-complete', success: true, text: 'ok', words: [] });
    await expect(p2).resolves.toMatchObject({ text: 'ok' });
    await sidecar.shutdown();
  }, 15000);

  it('late response from child 1 cannot settle a request belonging to child 2', async () => {
    const { sidecar } = (() => {
      const os = require('os');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talklock-whisper-test-'));
      const sub = path.join(tmp, 'small.en');
      fs.mkdirSync(sub);
      fs.writeFileSync(path.join(sub, 'model.bin'), 'fake');
      return { sidecar: new WhisperSidecar({ modelDir: tmp, threads: 2, pythonExecutable: 'python' }) as any };
    })();
    const child1 = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child1 as any);
    const start1 = sidecar.start();
    child1.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await start1;
    // Session 1 stop (times out quickly and poisons child 1 via stopSession).
    const p1 = sidecar.stopSession(20);
    const reqId1 = JSON.parse((child1.stdin.write as any).mock.calls[0][0] as string).id;
    await expect(p1).rejects.toThrow(/timed out after 20ms/);
    expect(sidecar.child).toBeNull();
    // Replacement child 2 with its own pending request.
    const child2 = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child2 as any);
    const start2 = sidecar.start();
    child2.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await start2;
    const p2 = sidecar.sendRequest('stop', {}, 5000);
    const reqId2 = JSON.parse((child2.stdin.write as any).mock.calls[0][0] as string).id;
    // Late output arriving on the STALE child 1's stdout — even carrying
    // child 2's correlation id — must be dropped by the stdout guard and
    // must not settle p2 or touch the shared stdout buffer.
    child1.emitLine({ id: reqId2, type: 'stop-complete', success: true, text: 'STALE', words: [{ text: 'STALE', startMs: 0, endMs: 1 }] });
    expect(sidecar.stdoutBuffer).toBe('');
    expect(sidecar.pendingRequests.has(reqId2)).toBe(true);
    // Child 2's genuine response settles p2.
    child2.emitLine({ id: reqId2, type: 'stop-complete', success: true, text: 'fresh', words: [{ text: 'fresh', startMs: 0, endMs: 1 }] });
    const res2 = await p2;
    expect(res2.text).toBe('fresh');
    void reqId1;
    await sidecar.shutdown();
  }, 15000);

  it('stopSession rejects when the sidecar reports success:false (never resolves as empty success)', async () => {
    const child = new FakeChild();
    const sidecar: any = makeSidecar(child);
    const p = sidecar.stopSession();
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitLine({ id: reqId, type: 'stop-complete', success: false, text: '', words: [], error: 'CUDA out of memory' });
    await expect(p).rejects.toThrow(/Whisper inference failed: CUDA out of memory/);
  });

  it('stopSession accumulates the sidecar MEASURED inference/audio totals (no more silent 0/0 snapshot)', async () => {
    const child = new FakeChild();
    const sidecar: any = makeSidecar(child);
    const p = sidecar.stopSession();
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitLine({
      id: reqId, type: 'stop-complete', success: true, text: 'hi there', words: [
        { text: 'hi', startMs: 100, endMs: 400 },
        { text: 'there', startMs: 450, endMs: 900 },
      ],
      inferenceMs: 2500, audioMs: 10000,
    });
    const res = await p;
    expect(res.inferenceMs).toBe(2500);
    expect(res.audioMs).toBe(10000);
    const snap = sidecar.getDiagnosticsSnapshot();
    // Word span would be only 800ms; measured audio must win, and the
    // processing total must be the measured 2500 (previously always 0).
    expect(snap.totalAudioDurationMs).toBe(10000);
    expect(snap.totalProcessingTimeMs).toBe(2500);
    expect(snap.realTimeFactor).toBeCloseTo(0.25);
  });

  it('stopSession without measured fields falls back to word-span duration and invents no processing time', async () => {
    const child = new FakeChild();
    const sidecar: any = makeSidecar(child);
    const p = sidecar.stopSession();
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitLine({
      id: reqId, type: 'stop-complete', success: true, text: 'hi', words: [
        { text: 'hi', startMs: 100, endMs: 900 },
      ],
    });
    const res = await p;
    expect(res.inferenceMs).toBeUndefined();
    const snap = sidecar.getDiagnosticsSnapshot();
    expect(snap.totalAudioDurationMs).toBe(800); // word span fallback
    expect(snap.totalProcessingTimeMs).toBe(0); // never fabricated
  });

  it('start() spawns the sidecar with pinned --temperature 0 (no sampling fallback ladder)', async () => {
    const { sidecar } = (() => {
      const os = require('os');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talklock-whisper-test-'));
      const sub = path.join(tmp, 'small.en');
      fs.mkdirSync(sub);
      fs.writeFileSync(path.join(sub, 'model.bin'), 'fake');
      return { sidecar: new WhisperSidecar({ modelDir: tmp, threads: 2, pythonExecutable: 'python' }) as any };
    })();
    const child = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child as any);
    const startP = sidecar.start();
    const spawnArgs: string[] = (spawn as any).mock.calls[0][1];
    const tempIdx = spawnArgs.indexOf('--temperature');
    expect(tempIdx).toBeGreaterThan(-1);
    expect(spawnArgs[tempIdx + 1]).toBe('0');
    child.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await startP;
    await sidecar.shutdown();
  });

  it('python sidecar source pins temperature= in both decode paths and has no faulthandler watchdog', () => {
    const candidates = [
      path.join(__dirname, '..', 'whisper-sidecar.py'),
      path.join(process.cwd(), 'packages', 'engine', 'src', 'whisper-sidecar.py'),
    ];
    const srcPath = candidates.find((p) => fs.existsSync(p));
    expect(srcPath).toBeDefined();
    const src = fs.readFileSync(srcPath as string, 'utf8');
    // Both the final stop decode and the snapshot decode must pass the
    // pinned temperature; a regression to the default ladder reintroduces
    // the 38-49s inference (RTF > 2) measured 2026-12-15.
    expect(src.match(/temperature=self\.temperature/g)).toHaveLength(2);
    // Code, not comments: no import and no watchdog call may return.
    expect(src).not.toMatch(/^import faulthandler$/m);
    expect(src).not.toContain('dump_traceback_later(');
  });

  it('rejects requests before ready with stage info', () => {
    const sidecar: any = new WhisperSidecar({ modelDir: '/x', threads: 2, pythonExecutable: 'python' });
    expect(() => sidecar.sendRequest('stop', {})).toThrow(/Sidecar not ready \(cannot send 'stop'\)/);
  });

  it('unsolicited ready (id 0) does not settle session requests', async () => {
    const child = new FakeChild();
    const sidecar: any = makeSidecar(child);
    const messages: any[] = [];
    sidecar.on('message', (m: any) => messages.push(m));
    const p = sidecar.sendRequest('start', { sampleRate: 16000 }, 1000);
    const reqId = JSON.parse((child.stdin.write as any).mock.calls[0][0]).id;
    child.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    child.emitLine({ id: reqId, type: 'start-complete', model: 'small.en' });
    const res = await p;
    expect(res.type).toBe('start-complete');
    expect(messages.some((m) => m.type === 'ready')).toBe(true);
  });
});

describe('WhisperSidecar shutdown lifecycle (shutdownRequested rename)', () => {
  beforeEach(() => {
    vi.mocked(spawn).mockReset();
  });

  function makeStartableSidecar(): { sidecar: WhisperSidecar; modelDir: string } {
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talklock-whisper-test-'));
    const modelSub = path.join(tmp, 'small.en');
    fs.mkdirSync(modelSub);
    fs.writeFileSync(path.join(modelSub, 'model.bin'), 'fake');
    const sidecar = new WhisperSidecar({ modelDir: tmp, threads: 2, pythonExecutable: 'python' });
    return { sidecar, modelDir: tmp };
  }

  it('public shutdown() remains callable and sets shutdownRequested state', async () => {
    const sidecar: any = new WhisperSidecar({ modelDir: '/x', threads: 2, pythonExecutable: 'python' });
    expect(typeof sidecar.shutdown).toBe('function');
    await sidecar.shutdown();
    expect(sidecar.shutdownRequested).toBe(true);
    expect(sidecar.shutdown).toBeDefined(); // method, not the boolean field
  });

  it('shutdown state prevents further requests and restart', async () => {
    const { sidecar } = makeStartableSidecar();
    const child = new FakeChild();
    vi.mocked(spawn).mockReturnValue(child as any);
    const startP = sidecar.start();
    child.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await startP;
    await (sidecar as any).shutdown();
    expect(() => (sidecar as any).sendRequest('stop', {})).toThrow(/shutting down/);
    await expect(sidecar.start()).rejects.toThrow(/shut down/);
    expect((sidecar as any).isSidecarReady()).toBe(false);
  });

  it('repeated shutdown calls are safe (idempotent)', async () => {
    const sidecar: any = new WhisperSidecar({ modelDir: '/x', threads: 2, pythonExecutable: 'python' });
    await sidecar.shutdown();
    await sidecar.shutdown();
    await sidecar.shutdown();
    expect(sidecar.shutdownRequested).toBe(true);
  });

  it('startup timeout kills child, removes ready listener, resets state, rejects', async () => {
    vi.useFakeTimers();
    try {
      const { sidecar } = makeStartableSidecar();
      const child = new FakeChild();
      vi.mocked(spawn).mockReturnValue(child as any);
      const p = sidecar.start();
      const assertion = expect(p).rejects.toThrow(/Timeout waiting for sidecar ready/);
      const listenersBefore = (sidecar as any).listenerCount('message');
      expect(listenersBefore).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(30000);
      await assertion;
      expect(child.kill).toHaveBeenCalled();
      expect((sidecar as any).child).toBeNull();
      expect((sidecar as any).isReady).toBe(false);
      expect((sidecar as any).listenerCount('message')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('child exit before readiness rejects immediately (not the 30s timeout)', async () => {
    const { sidecar } = makeStartableSidecar();
    const child = new FakeChild();
    vi.mocked(spawn).mockReturnValue(child as any);
    const startP = sidecar.start();
    child.emit('exit', 1, null);
    await expect(startP).rejects.toThrow(/exited before ready/);
    expect((sidecar as any).child).toBeNull();
    expect((sidecar as any).listenerCount('message')).toBe(0);
  });

  it('spawn error rejects startup safely without an unhandled error event', async () => {
    const { sidecar } = makeStartableSidecar();
    const child = new FakeChild();
    vi.mocked(spawn).mockReturnValue(child as any);
    const startP = sidecar.start();
    // child 'error' with NO 'error' listener on the sidecar itself: the old
    // this.emit('error', err) would throw; the fixed code records + rejects.
    child.emit('error', new Error('spawn python ENOENT'));
    await expect(startP).rejects.toThrow(/ENOENT/);
    expect((sidecar as any).errors).toBeGreaterThan(0);
    expect((sidecar as any).child).toBeNull();
  });

  it('failed startup cleanup SIGKILLs a child that does not exit after the initial kill (bounded wait)', async () => {
    vi.useFakeTimers();
    try {
      const { sidecar } = makeStartableSidecar();
      const child = new FakeChild();
      child.neverExits = true; // initial kill() records but never exits
      vi.mocked(spawn).mockReturnValue(child as any);
      const p = sidecar.start();
      let rejected = false;
      void p.catch(() => { rejected = true; });
      // Fire the 30s ready timeout: failStartup kills, then must WAIT.
      await vi.advanceTimersByTimeAsync(30000);
      expect(child.kill).toHaveBeenCalledWith();
      // Not rejected yet: cleanup is still waiting for the stubborn child.
      expect(rejected).toBe(false);
      expect((sidecar as any).child).toBeNull(); // detached immediately
      // After the bounded 2s grace period: SIGKILL applied, then reject.
      await vi.advanceTimersByTimeAsync(2000);
      await expect(p).rejects.toThrow(/Timeout waiting for sidecar ready/);
      expect(rejected).toBe(true);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect((sidecar as any).listenerCount('message')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('failed startup can be retried cleanly to success', async () => {
    const { sidecar } = makeStartableSidecar();
    const child1 = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child1 as any);
    const first = sidecar.start();
    child1.emit('exit', 2, null);
    await expect(first).rejects.toThrow(/exited before ready/);
    // Retry: fresh child, ready emitted -> resolves; no stale state.
    const child2 = new FakeChild();
    vi.mocked(spawn).mockReturnValueOnce(child2 as any);
    const second = sidecar.start();
    child2.emitLine({ id: 0, type: 'ready', model: 'small.en', version: 'x', threads: 2 });
    await second;
    expect((sidecar as any).isSidecarReady()).toBe(true);
    await (sidecar as any).shutdown();
  });
});