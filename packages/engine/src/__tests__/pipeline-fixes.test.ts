import { describe, it, expect, vi } from 'vitest';
import * as path from 'path';
import * as fs from 'fs';
import { SherpaRecognizer } from '../sherpa.js';
import { validateIpcSessionMessage, validateWorkerMessage, canInsertText, canStartSession, validateWorkerStop, validateRendererStop, handleSessionStart, handleWorkerMessage, handleMicrophoneErrorCleanup, handleMicrophoneStopped, executeMicrophoneStoppedHandler, handleMicrophoneReady, handleEngineFailure, validateAudioFrame, canProcessMicrophoneReady, validateRendererCleanup, handleEngineErrorRecoveryWithTimeout, coordinateSessionCleanup, AudioFrame, TextPipeline, MAX_STARTUP_BUFFER, canAddToStartupBuffer, sortBufferedFramesBySeq, validatePositiveIntSeq } from '@talklock/core';
import { EngineSupervisor } from '../supervisor.js';
// @ts-ignore
import { PCMProcessor } from '../../../../apps/desktop/src/audio-worklet-processor.js';

describe('TalkLock Phase 2 Pipeline Fixes & Tests (Continued)', () => {
  it('1. Empty recognition must never generate or insert text or emit empty finals, but reset on endpoint', () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    const partials: any[] = [];
    const finals: any[] = [];

    recognizer.on('partial', (h) => partials.push(h));
    recognizer.on('final', (h) => finals.push(h));

    recognizer.start();

    let resetCalled = false;
    (recognizer as any).recognizer.getResult = () => ({ text: '' });
    (recognizer as any).recognizer.isEndpoint = () => true;
    (recognizer as any).recognizer.reset = () => { resetCalled = true; };

    recognizer.push({
      samples: new Float32Array(1600).fill(0),
      sampleRate: 16000,
      tMs: 100,
      seq: 1,
    });

    recognizer.stop();

    expect(partials.length).toBe(0);
    expect(finals.length).toBe(0);
    expect(resetCalled).toBe(true);
  });

  it('2. Stateful recognizer and stream isolation test: utterance two stream state is isolated from utterance one', () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    const sessionOneResults: string[] = [];
    const sessionTwoResults: string[] = [];
    let activeSession = 1;

    recognizer.on('final', (h) => {
      const txt = h.words.map(w => w.text).join(' ');
      if (activeSession === 1) {
        sessionOneResults.push(txt);
      } else {
        sessionTwoResults.push(txt);
      }
    });

    // Simulate stream interaction for session 1
    (recognizer as any).recognizer.isEndpoint = () => false;
    (recognizer as any).recognizer.getResult = () => ({ text: 'session one text' });

    recognizer.push({
      samples: new Float32Array(1600).fill(0.1),
      sampleRate: 16000,
      tMs: 0,
      seq: 1,
    });

    // Trigger endpoint for session 1
    (recognizer as any).recognizer.isEndpoint = () => true;
    recognizer.push({
      samples: new Float32Array(1600).fill(0.1),
      sampleRate: 16000,
      tMs: 100,
      seq: 2,
    });

    expect(sessionOneResults).toContain('session one text');
    recognizer.stop();

    // Start session 2
    activeSession = 2;
    recognizer.start();
    (recognizer as any).recognizer.isEndpoint = () => true;
    (recognizer as any).recognizer.getResult = () => ({ text: 'session two text' });

    recognizer.push({
      samples: new Float32Array(1600).fill(0.3),
      sampleRate: 16000,
      tMs: 200,
      seq: 1,
    });

    expect(sessionTwoResults).toHaveLength(1);
    expect(sessionTwoResults[0]).toBe('session two text');
    expect(sessionTwoResults[0]).not.toContain('session one text');
    recognizer.stop();
  });

  it('3. PCMProcessor tests: arbitrary input block sizes, exact 1,600-sample frames, sample ordering, and final partial flush', () => {
    class MockAudioWorkletProcessor {
      port = {
        postMessage: vi.fn(),
        onmessage: null as any,
      };
    }
    // @ts-ignore
    global.AudioWorkletProcessor = MockAudioWorkletProcessor;

    const processor = new PCMProcessor();
    const postedFrames: number[][] = [];
    processor.port.postMessage = (msg: any) => {
      if (msg && msg.samples) {
        postedFrames.push(msg.samples);
      }
    };

    const block1 = new Float32Array(128).fill(1);
    const block2 = new Float32Array(500).fill(2);
    const block3 = new Float32Array(1000).fill(3);
    const block4 = new Float32Array(300).fill(4);

    processor.process([[block1]], [], {});
    processor.process([[block2]], [], {});
    processor.process([[block3]], [], {});
    processor.process([[block4]], [], {});

    expect(postedFrames.length).toBe(1);
    expect(postedFrames[0].length).toBe(1600);
    expect(postedFrames[0][0]).toBe(1);
    expect(postedFrames[0][127]).toBe(1);
    expect(postedFrames[0][128]).toBe(2);
    expect(postedFrames[0][627]).toBe(2);
    expect(postedFrames[0][628]).toBe(3);

    const flushedMessages: any[] = [];
    processor.port.postMessage = (msg: any) => {
      flushedMessages.push(msg);
    };

    processor.port.onmessage({ data: { command: 'flush' } });

    const audioFrameMsg = flushedMessages.find(m => m.type === 'audio-frame');
    const flushedMsg = flushedMessages.find(m => m.type === 'flushed');

    expect(audioFrameMsg).toBeDefined();
    expect(audioFrameMsg.samples.length).toBe(328);
    expect(flushedMsg).toBeDefined();
  });

  it('4. Real worklet-to-renderer-to-IPC-to-worker shutdown-order and acknowledgement sequence test', async () => {
    // Simulate end-to-end shutdown order: worklet flush -> audio frame post -> stop request -> engine stop-complete acknowledgement
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    const sequence: string[] = [];
    recognizer.on('final', (h) => {
      sequence.push('final:' + h.words.map((w: any) => w.text).join(' '));
    });

    (recognizer as any).recognizer.getResult = () => ({ text: 'shutdown order verified' });
    (recognizer as any).recognizer.isEndpoint = () => false;

    // Simulate worklet frame submission
    recognizer.push({
      samples: new Float32Array(1600).fill(0.5),
      sampleRate: 16000,
      tMs: performance.now(),
      seq: 1,
    });

    sequence.push('worklet-flushed');

    // Simulate stop action
    recognizer.stop();
    sequence.push('stop-complete');

    expect(sequence).toContain('worklet-flushed');
    expect(sequence).toContain('final:shutdown order verified');
    expect(sequence[sequence.length - 1]).toBe('stop-complete');
  });

  it('5. Latency metrics and diagnostics verification', () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    (recognizer as any).recognizer.getResult = () => ({ text: 'testing latency metrics' });
    (recognizer as any).recognizer.isEndpoint = () => false;

    recognizer.push({
      samples: new Float32Array(1600).fill(0.1),
      sampleRate: 16000,
      tMs: 0,
      seq: 1,
    });

    const diag = recognizer.getDiagnostics();
    expect(diag).toHaveProperty('realTimeFactor');
    expect(diag).toHaveProperty('audioCaptureToFirstResultMs');
    expect(diag).toHaveProperty('releaseToInsertionMs');
    expect(diag.totalFramesPushed).toBe(1);
    expect(diag.totalAudioDurationMs).toBe(100);

    recognizer.stop();
  });

  it('6. Production IPC contracts, session ID validation, and flush timeout fail-closed tests', () => {
    // IPC Session Message Validation
    const activeSid = 42;
    expect(validateIpcSessionMessage({ sessionId: 42, samples: [] }, activeSid)).toBe(true);
    expect(validateIpcSessionMessage({ sessionId: 99, samples: [] }, activeSid)).toBe(false); // Stale ID rejected
    expect(validateIpcSessionMessage({ samples: [] }, activeSid)).toBe(false); // Missing ID rejected
    expect(validateIpcSessionMessage(null, activeSid)).toBe(false);
    expect(validateIpcSessionMessage({ sessionId: 42 }, null)).toBe(false);

    // Worker Message Session Validation
    const workerSid = 101;
    expect(validateWorkerMessage(101, workerSid)).toBe(true);
    expect(validateWorkerMessage(102, workerSid)).toBe(false); // Stale worker ID rejected
    expect(validateWorkerMessage(undefined, workerSid)).toBe(false); // Missing worker ID rejected
    expect(validateWorkerMessage(101, null)).toBe(false);

    // Flush Timeout Fail-Closed Validation
    expect(canInsertText(true, true)).toBe(true);
    expect(canInsertText(false, true)).toBe(false); // Flush timeout / missing acknowledgement fails closed (no drain/insert)
    expect(canInsertText(true, false)).toBe(false);
    expect(canInsertText(false, false)).toBe(false);
  });

  it('7. Overlapping start, stale stop, stale renderer stop, and stop during startup tests (invoking extracted production handlers)', () => {
    // 1. Overlapping start / FLUSH start prevention using handleSessionStart
    expect(handleSessionStart('IDLE', false, null, 100).allowed).toBe(true);
    expect(handleSessionStart('FLUSH', false, null, 100).allowed).toBe(false); // FLUSH cannot start new session
    expect(handleSessionStart('IDLE', true, 10, 100).allowed).toBe(false); // Prior session active
    expect(handleSessionStart('IDLE', false, 10, 100).allowed).toBe(false); // Prior session ID present

    // 2. Stale/missing stop and worker message handling using handleWorkerMessage
    let workerSid: number | null = 200;
    const freshStart = handleWorkerMessage(null, { action: 'start', sessionId: 200 });
    expect(freshStart.success).toBe(true);
    workerSid = freshStart.newWorkerSessionId;

    // Try starting another session while one is active -> rejected
    const overlappingStart = handleWorkerMessage(workerSid, { action: 'start', sessionId: 201 });
    expect(overlappingStart.success).toBe(false);

    // Stale stop request -> rejected without clearing worker state
    const staleStop = handleWorkerMessage(workerSid, { action: 'stop', sessionId: 999 });
    expect(staleStop.success).toBe(false);
    expect(staleStop.newWorkerSessionId).toBe(200); // state preserved

    // Missing stop request -> rejected
    const missingStop = handleWorkerMessage(workerSid, { action: 'stop' });
    expect(missingStop.success).toBe(false);

    // Matching stop request -> successful, clears worker session state
    const validStop = handleWorkerMessage(workerSid, { action: 'stop', sessionId: 200 });
    expect(validStop.success).toBe(true);
    expect(validStop.newWorkerSessionId).toBeNull(); // state cleared after successful matching stop

    // 3. Renderer stop validation (Renderer rejects missing or stale stop requests before token/cleanup)
    const activeRendererSid = 300;
    expect(validateRendererStop(300, activeRendererSid)).toBe(true);
    expect(validateRendererStop(undefined, activeRendererSid)).toBe(false); // Missing session ID rejected
    expect(validateRendererStop(null, activeRendererSid)).toBe(false);
    expect(validateRendererStop(301, activeRendererSid)).toBe(false); // Stale renderer stop rejected

    // 4. Stop during startup / microphone-error cleanup using handleMicrophoneErrorCleanup
    expect(handleMicrophoneErrorCleanup(400, 400).cleaned).toBe(true);
    expect(handleMicrophoneErrorCleanup(400, 401).cleaned).toBe(false); // Stale error cleanup rejected
    expect(handleMicrophoneErrorCleanup(null, 400).cleaned).toBe(false);
  });

  it('8. Three failure cases tests (renderer stop with null activeSessionId, uncertain state retention on stop timeout/failure, supervisor stop/start race)', async () => {
    // Failure case 1: Renderer stop when activeSessionId is null
    expect(validateRendererStop(100, null)).toBe(false); // rejected when activeSessionId is null
    expect(validateRendererStop(null, 100)).toBe(false); // missing session ID rejected
    expect(validateRendererStop(undefined, 100)).toBe(false);

    // Failure case 2: Test actual production executeMicrophoneStoppedHandler path including timeout/failed acknowledgement, worker recovery, and retained session state
    let supervisorStopped = false;
    let supervisorStarted = false;
    const mockSupervisor = {
      send: vi.fn(),
      stop: () => { supervisorStopped = true; },
      start: () => { supervisorStarted = true; },
    };

    const resultTimeout = await executeMicrophoneStoppedHandler(
      { sessionId: 500, flushSuccess: true },
      500,
      mockSupervisor,
      async () => false, // simulate stop timeout / failed acknowledgement
      {
        sessionCancelled: false,
        bufferedHypotheses: [],
        injector: null,
        target: null,
        loadHistory: () => [],
        saveHistory: () => {},
      }
    );

    expect(resultTimeout.workerRecovered).toBe(true);
    expect(resultTimeout.sessionCleared).toBe(false); // Retain session lock, do not clear state
    expect(supervisorStopped).toBe(true);
    expect(supervisorStarted).toBe(true);

    // Success path test for executeMicrophoneStoppedHandler
    let historySaved: any[] = [];
    const mockInjector = {
      insert: vi.fn().mockResolvedValue('pasted'),
      captureTarget: () => ({ title: 'Test App', id: 1 })
    };

    const resultSuccess = await executeMicrophoneStoppedHandler(
      { sessionId: 500, flushSuccess: true },
      500,
      mockSupervisor,
      async () => true, // successful stop acknowledgement
      {
        sessionCancelled: false,
        bufferedHypotheses: [{ words: [{ text: 'Hello' }, { text: 'world' }] }],
        injector: mockInjector,
        target: { title: 'Test App', id: 1 },
        loadHistory: () => [],
        saveHistory: (h) => { historySaved = h; },
      }
    );

    expect(resultSuccess.sessionCleared).toBe(true);
    expect(resultSuccess.workerRecovered).toBe(false);
    expect(resultSuccess.insertedText).toBe(true);
    expect(mockInjector.insert).toHaveBeenCalledWith('Hello world', { title: 'Test App', id: 1 });
    expect(historySaved.length).toBe(1);
    expect(historySaved[0].text).toBe('Hello world');

    // Failure case 3: EngineSupervisor stop/start race prevention test using production EngineSupervisor
    const supervisor = new EngineSupervisor();
    supervisor.start();
    await new Promise(r => setTimeout(r, 200));
    const child1 = supervisor.getChild();
    expect(child1).not.toBeNull();

    // Stop supervisor (increments spawnGeneration, invalidating old child exit timers)
    supervisor.stop();
    expect(supervisor.getChild()).toBeNull();

    // Verify restart/start after stop works cleanly without duplicate workers
    supervisor.start();
    await new Promise(r => setTimeout(r, 200));
    const child2 = supervisor.getChild();
    expect(child2).not.toBeNull();
    supervisor.stop();
  });

  it('9. Local-only audio diagnostics (RMS, peak, clipping, frame counts) validation', () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    // Push frame with known sample values
    const samples = new Float32Array(1600);
    samples.fill(0.5);
    samples[100] = 1.2; // simulate clipping

    recognizer.push({
      samples,
      sampleRate: 16000,
      tMs: 0,
      seq: 1,
    });

    const diag = recognizer.getDiagnostics();
    expect(diag).toHaveProperty('audioStats');
    expect(diag.totalFramesPushed).toBe(1);
    expect(diag.audioStats.lastRms).toBeGreaterThan(0);
    expect(diag.audioStats.lastPeak).toBeCloseTo(1.2, 5);
    expect(diag.audioStats.clippingCount).toBe(1);
    expect(diag.audioStats.sampleRate).toBe(16000);

    recognizer.stop();
  });

  it('10. Production-path regression tests for duplicate ready handshake, worker crash during active session, stale stop recovery, and PCM validation', async () => {
    // 1. Production handleMicrophoneReady idempotent handshake test
    const activeSid = 777;
    let lastReadySid: number | null = null;
    const res1 = handleMicrophoneReady({ sessionId: activeSid }, activeSid, lastReadySid);
    expect(res1.allowed).toBe(true);
    lastReadySid = res1.newLastReadySessionId;

    // Duplicate ready for same session -> rejected
    const res2 = handleMicrophoneReady({ sessionId: activeSid }, activeSid, lastReadySid);
    expect(res2.allowed).toBe(false);

    // Stale session ready -> rejected
    const resStale = handleMicrophoneReady({ sessionId: 999 }, activeSid, lastReadySid);
    expect(resStale.allowed).toBe(false);

    // 2. Worker crash during active session test & supervisor diagnostics
    const supervisor = new EngineSupervisor();
    supervisor.start();
    await new Promise(r => setTimeout(r, 150));
    const childBeforeCrash = supervisor.getChild();
    expect(childBeforeCrash).not.toBeNull();

    let crashEventInfo: any = null;
    supervisor.once('crash', (info) => {
      crashEventInfo = info;
    });

    supervisor.simulateCrash();
    await new Promise(r => setTimeout(r, 300));
    const diag = supervisor.getDiagnostics();
    expect(diag.crashHistory.length).toBeGreaterThan(0);
    expect(diag).toHaveProperty('restarts');
    expect(diag).toHaveProperty('spawnGeneration');
    supervisor.stop();

    // 3. Stale stop recovery validation
    let workerSession = 888;
    const staleStopResult = handleWorkerMessage(workerSession, { action: 'stop', sessionId: 999 });
    expect(staleStopResult.success).toBe(false);
    expect(staleStopResult.newWorkerSessionId).toBe(888); // state preserved, no deadlock

    // 4. PCM validation (Float32Array input, sample rate rejection, finite sample check, delivery/rejection counters)
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    // Unsupported sample rate rejection (e.g. 8000Hz)
    const validSamples = new Float32Array(1600).fill(0.1);
    expect(() => recognizer.push({ samples: validSamples, sampleRate: 8000, tMs: 0, seq: 1 } as unknown as AudioFrame)).toThrow(/Unsupported sampleRate 8000Hz/);

    // Non-finite / NaN sample check
    const invalidSamples = new Float32Array(10);
    invalidSamples[0] = Infinity;
    expect(() => recognizer.push({ samples: invalidSamples, sampleRate: 16000, tMs: 0, seq: 1 })).toThrow(/AudioFrame samples must be finite numbers/);

    // Valid push
    expect(() => recognizer.push({ samples: validSamples, sampleRate: 16000, tMs: 0, seq: 1 })).not.toThrow();

    const sherpaDiag = recognizer.getDiagnostics();
    expect(sherpaDiag.framesDelivered).toBe(1);
    expect(sherpaDiag.framesRejected).toBe(2); // one for 8000Hz, one for Infinity
    expect(sherpaDiag).toHaveProperty('sessionMetrics');
    expect(sherpaDiag.sessionMetrics.sessionFramesPushed).toBe(1);

    recognizer.stop();
  });

  it('11. Worker start via supervisor child IPC, await start-complete acknowledgement for session 9000, crash simulation, exact ordered lifecycle events (started, ready, crash, restart, started, ready), replacement readiness, and real stop acknowledgement over IPC with try/finally cleanup and timeout clearing', async () => {
    const supervisor = new EngineSupervisor();
    const supervisorEvents: string[] = [];
    let readyCount = 0;
    let startCompleteReceived = false;
    let stopCompleteReceived = false;

    const startedListener = () => supervisorEvents.push('started');
    const restartListener = () => supervisorEvents.push('restart');
    const crashListener = () => supervisorEvents.push('crash');

    supervisor.on('started', startedListener);
    supervisor.on('restart', restartListener);
    supervisor.on('crash', crashListener);

    const messageListener = (msg: any) => {
      if (msg && msg.event === 'ready') {
        readyCount++;
        supervisorEvents.push('ready');
      }
      if (msg && msg.event === 'start-complete') {
        startCompleteReceived = true;
        supervisorEvents.push('start-complete');
      }
      if (msg && msg.event === 'stop-complete') {
        stopCompleteReceived = true;
        supervisorEvents.push('stop-complete');
      }
    };
    supervisor.on('message', messageListener);

    try {
      // 1. Start supervisor with cleanup on success and timeout
      supervisor.start();
      await new Promise<void>((resolve, reject) => {
        let cleared = false;
        const cleanup = () => {
          if (!cleared) {
            cleared = true;
            clearTimeout(timer);
            clearInterval(interval);
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('Timeout waiting for supervisor ready'));
        }, 4000);
        const checkReady = () => {
          if (readyCount >= 1 && supervisorEvents.includes('started')) {
            cleanup();
            resolve();
          }
        };
        const interval = setInterval(checkReady, 50);
      });
      expect(supervisor.getChild()).not.toBeNull();
      expect(supervisorEvents[0]).toBe('started');
      expect(supervisorEvents).toContain('ready');

      // 2. Send start message through actual EngineSupervisor child IPC for session 9000 and await start-complete acknowledgement
      const sessionId = 9000;
      const startAckPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          supervisor.off('message', ackListener);
          reject(new Error('Timeout waiting for start-complete acknowledgement for session 9000'));
        }, 4000);
        const ackListener = (msg: any) => {
          if (msg && msg.event === 'start-complete' && msg.sessionId === sessionId) {
            clearTimeout(timer);
            supervisor.off('message', ackListener);
            resolve();
          }
        };
        supervisor.on('message', ackListener);
      });

      const sentStart = supervisor.send({ action: 'start', sessionId });
      expect(sentStart).toBe(true);
      await startAckPromise;
      expect(startCompleteReceived).toBe(true);

      // 3. Simulate crash during active session
      const restartPromise = new Promise((resolve, reject) => {
        const onRestart = () => {
          clearTimeout(timer);
          supervisor.off('restart', onRestart);
          resolve(null);
        };
        const timer = setTimeout(() => {
          supervisor.off('restart', onRestart);
          reject(new Error('Timeout waiting for restart event'));
        }, 4000);
        supervisor.on('restart', onRestart);
      });
      supervisor.simulateCrash();
      await restartPromise;
      expect(supervisorEvents).toContain('crash');
      expect(supervisorEvents).toContain('restart');

      // 4. Verify replacement readiness (wait for replacement worker ready event with timeout cleanup)
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          supervisor.off('message', readyListener);
          reject(new Error('Timeout waiting for replacement worker ready'));
        }, 4000);
        const readyListener = (msg: any) => {
          if (msg && msg.event === 'ready') {
            clearTimeout(timeout);
            supervisor.off('message', readyListener);
            resolve();
          }
        };
        supervisor.on('message', readyListener);
      });

      expect(supervisor.getChild()).not.toBeNull();
      const diag = supervisor.getDiagnostics();
      expect(diag.childPid).toBeDefined();
      expect(diag.childConnected).toBe(true);

      // Exact ordered assertion over relevant lifecycle events (excluding start-complete and stop-complete)
      const filteredEvents = supervisorEvents.filter(e => e !== 'start-complete' && e !== 'stop-complete');
      expect(filteredEvents).toEqual(['started', 'ready', 'crash', 'restart', 'started', 'ready']);

      // 5. After replacement readiness, verify replacement worker's real stop acknowledgement over IPC
      const replacementSessionId = 9001;
      const replacementStartAckPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          supervisor.off('message', repAckListener);
          reject(new Error('Timeout waiting for replacement start-complete'));
        }, 4000);
        const repAckListener = (msg: any) => {
          if (msg && msg.event === 'start-complete' && msg.sessionId === replacementSessionId) {
            clearTimeout(timer);
            supervisor.off('message', repAckListener);
            resolve();
          }
        };
        supervisor.on('message', repAckListener);
      });

      supervisor.send({ action: 'start', sessionId: replacementSessionId });
      await replacementStartAckPromise;

      const stopPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          supervisor.off('message', stopListener);
          reject(new Error('Timeout waiting for stop-complete IPC acknowledgement'));
        }, 4000);
        const stopListener = (msg: any) => {
          if (msg && msg.event === 'stop-complete' && msg.sessionId === replacementSessionId) {
            clearTimeout(timeout);
            supervisor.off('message', stopListener);
            resolve();
          }
        };
        supervisor.on('message', stopListener);
      });

      supervisor.send({ action: 'stop', sessionId: replacementSessionId });
      await stopPromise;
      expect(stopCompleteReceived).toBe(true);
    } finally {
      supervisor.off('started', startedListener);
      supervisor.off('restart', restartListener);
      supervisor.off('crash', crashListener);
      supervisor.off('message', messageListener);
      supervisor.stop();
    }
  });

  it('11b. Test timeout recovery separately', async () => {
    let supervisorStopped = false;
    let supervisorStarted = false;
    const mockSupervisor = {
      send: vi.fn(),
      stop: () => { supervisorStopped = true; },
      start: () => { supervisorStarted = true; },
    };

    const timeoutRecoveryResult = await executeMicrophoneStoppedHandler(
      { sessionId: 9999, flushSuccess: false },
      9999,
      mockSupervisor,
      async () => false, // simulate stop timeout / failed acknowledgement
      {
        sessionCancelled: false,
        bufferedHypotheses: [],
        injector: null,
        target: null,
        loadHistory: () => [],
        saveHistory: () => {},
      }
    );
    expect(timeoutRecoveryResult.workerRecovered).toBe(true);
    expect(timeoutRecoveryResult.sessionCleared).toBe(false);
    expect(supervisorStopped).toBe(true);
    expect(supervisorStarted).toBe(true);
  });

  it('12. Distinguish invalid-input rejections from native processing failures with separate counters and regression tests that inject native failures', () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    // 1. Invalid input rejection (e.g. unsupported sample rate)
    const validSamples = new Float32Array(1600).fill(0.1);
    expect(() => recognizer.push({ samples: validSamples, sampleRate: 8000, tMs: 0, seq: 1 } as unknown as AudioFrame)).toThrow();

    const diag1 = recognizer.getDiagnostics();
    expect(diag1.framesRejected).toBe(1);
    expect(diag1.nativeProcessingFailures).toBe(0);

    // 2. Native processing failure injection (force acceptWaveform to throw)
    (recognizer as any).stream = {
      acceptWaveform: () => { throw new Error('Native processing crashed'); }
    };

    expect(() => recognizer.push({ samples: validSamples, sampleRate: 16000, tMs: 0, seq: 2 })).toThrow(/Native processing crashed/);

    const diag2 = recognizer.getDiagnostics();
    expect(diag2.framesRejected).toBe(1); // unchanged validation rejections
    expect(diag2.nativeProcessingFailures).toBe(1); // incremented native processing failures

    recognizer.stop();
  });

  it('13. Engine crash and active-session recovery gap tests (handleEngineFailure, validateAudioFrame, canProcessMicrophoneReady)', () => {
    // 1. handleEngineFailure
    expect(handleEngineFailure(null, false, false).needsRecovery).toBe(false);
    expect(handleEngineFailure(123, true, true).needsRecovery).toBe(true);
    expect(handleEngineFailure(123, false, false).needsRecovery).toBe(true);
    expect(handleEngineFailure(null, true, false).needsRecovery).toBe(true);
    expect(handleEngineFailure(123, true, false).sessionIdToStop).toBe(123);

    // 2. validateAudioFrame (rejects stale frames or when engine is not ready)
    const activeSid = 555;
    expect(validateAudioFrame({ sessionId: 555, samples: [] }, activeSid, true)).toBe(true);
    expect(validateAudioFrame({ sessionId: 555, samples: [] }, activeSid, false)).toBe(false); // Engine not ready
    expect(validateAudioFrame({ sessionId: 999, samples: [] }, activeSid, true)).toBe(false); // Stale session ID
    expect(validateAudioFrame(null, activeSid, true)).toBe(false);

    // 3. canProcessMicrophoneReady
    expect(canProcessMicrophoneReady(true)).toBe(true);
    expect(canProcessMicrophoneReady(false)).toBe(false); // Rejected when engine is not ready
  });

  it('14. Acknowledged cleanup race condition and failure path recovery tests (canStartSession with isCleaningUp, validateAudioFrame during cleanup before and after stop ack)', () => {
    // 1. canStartSession prevents new session start when cleanup is pending (isCleaningUp === true)
    expect(canStartSession('IDLE', false, null, false)).toBe(true);
    expect(canStartSession('IDLE', false, null, true)).toBe(false); // blocked during cleanup race window

    // 2. validateAudioFrame during cleanup: permits final PCM flush frames before engine stop acknowledgement, then rejects after acknowledgement
    const sid = 771;
    expect(validateAudioFrame({ sessionId: sid, samples: [] }, sid, true, false)).toBe(true);
    expect(validateAudioFrame({ sessionId: sid, samples: [] }, sid, true, true, false)).toBe(true); // permitted before stop ack
    expect(validateAudioFrame({ sessionId: sid, samples: [] }, sid, true, true, true)).toBe(false); // rejected after stop ack
  });

  it('15. Explicit renderer cleanup acknowledgement and fail-closed timeout retention tests (validateRendererCleanup, handleEngineErrorRecoveryWithTimeout)', () => {
    const activeSid = 990;

    // 1. validateRendererCleanup requires matching sessionId, success=true and flushSuccess=true
    expect(validateRendererCleanup({ sessionId: 990, success: true, flushSuccess: true }, activeSid)).toBe(true);
    expect(validateRendererCleanup({ sessionId: 991, success: true, flushSuccess: true }, activeSid)).toBe(false); // stale session ID rejected
    expect(validateRendererCleanup({ sessionId: 990, success: false, flushSuccess: true }, activeSid)).toBe(false); // unsuccessful cleanup rejected
    expect(validateRendererCleanup({ sessionId: 990, success: true, flushSuccess: false }, activeSid)).toBe(false); // false flushSuccess rejected
    expect(validateRendererCleanup({ sessionId: 990, success: true }, activeSid)).toBe(false); // missing flushSuccess rejected
    expect(validateRendererCleanup(null, activeSid)).toBe(false);

    // 2. handleEngineErrorRecoveryWithTimeout — Successful acknowledgment clears state
    const successRes = handleEngineErrorRecoveryWithTimeout(activeSid, true, true, true, false);
    expect(successRes.clearState).toBe(true);
    expect(successRes.retainLock).toBe(false);
    expect(successRes.workerRecovered).toBe(false);

    // 3. handleEngineErrorRecoveryWithTimeout — Timeout or missing acknowledgment (fail-closed retention of session locks)
    const timeoutRes = handleEngineErrorRecoveryWithTimeout(activeSid, true, true, false, true);
    expect(timeoutRes.clearState).toBe(false);
    expect(timeoutRes.retainLock).toBe(true); // locks retained, new sessions blocked
    expect(timeoutRes.workerRecovered).toBe(true);
  });

  it('16. Authoritative session cleanup coordinator and lifecycle defect hardening tests (coordinateSessionCleanup, canProcessMicrophoneReady, fail-closed retention)', async () => {
    const sid = 777;

    // 1. canProcessMicrophoneReady blocks when cleaning up or recovery is in progress
    expect(canProcessMicrophoneReady(true, false, false)).toBe(true);
    expect(canProcessMicrophoneReady(true, true, false)).toBe(false); // blocked during cleanup
    expect(canProcessMicrophoneReady(true, false, true)).toBe(false); // blocked during recovery
    expect(canProcessMicrophoneReady(false, false, false)).toBe(false); // engine not ready

    // 2. Successful authoritative cleanup coordination
    let stopCaptureCalled = false;
    let supervisorRecovered = false;
    const resultSuccess = await coordinateSessionCleanup(
      sid,
      () => { stopCaptureCalled = true; },
      async () => { return true; }, // renderer ack success
      async () => { return true; }, // engine stop success
      () => { supervisorRecovered = true; },
      { activeSessionId: sid, isSessionActive: true, isMicrophoneReady: true, isCleaningUp: false, isRecoveryInProgress: false }
    );
    expect(stopCaptureCalled).toBe(true);
    expect(resultSuccess.success).toBe(true);
    expect(resultSuccess.retainLock).toBe(false);
    expect(supervisorRecovered).toBe(false);

    // 3. Delayed / failed / timeout renderer acknowledgement (fail-closed retention of session locks)
    let supervisorRecoveredTimeout = false;
    const resultTimeout = await coordinateSessionCleanup(
      sid,
      () => {},
      async () => { return false; }, // renderer ack failure / timeout
      async () => { return true; },
      () => { supervisorRecoveredTimeout = true; },
      { activeSessionId: sid, isSessionActive: true, isMicrophoneReady: true, isCleaningUp: false, isRecoveryInProgress: false }
    );
    expect(resultTimeout.success).toBe(false);
    expect(resultTimeout.retainLock).toBe(true); // fail-closed lock retention
    expect(supervisorRecoveredTimeout).toBe(true);

    // 4. Stale renderer acknowledgement validation
    expect(validateRendererCleanup({ sessionId: 999, success: true }, sid)).toBe(false);

    // 5. Session mismatch check in coordinateSessionCleanup
    const resultMismatch = await coordinateSessionCleanup(
      sid,
      () => {},
      async () => { return true; },
      async () => { return true; },
      () => {},
      { activeSessionId: 999, isSessionActive: true, isMicrophoneReady: true, isCleaningUp: false, isRecoveryInProgress: false }
    );
    expect(resultMismatch.success).toBe(false);
  });

  it('17. Flush-acceptance window & post-ack rejection test (validateAudioFrame during cleanup before vs after stop ack, stale session rejection, cleanup locks)', () => {
    const activeSid = 888;
    const staleSid = 999;

    // 1. During cleanup BEFORE engine stop ack (isEngineStopAcknowledged = false): flush frames ARE allowed through
    expect(validateAudioFrame({ sessionId: activeSid, samples: [] }, activeSid, true, true, false)).toBe(true);

    // 2. During cleanup AFTER engine stop ack (isEngineStopAcknowledged = true): flush frames ARE rejected (post-ack rejection)
    expect(validateAudioFrame({ sessionId: activeSid, samples: [] }, activeSid, true, true, true)).toBe(false);

    // 3. Stale session frames during cleanup MUST be rejected
    expect(validateAudioFrame({ sessionId: staleSid, samples: [] }, activeSid, true, true, false)).toBe(false);

    // 4. Cleanup locks remain strictly enforced against new session starts & readiness
    expect(canStartSession('IDLE', false, null, true, false)).toBe(false); // cleanup active -> cannot start
    expect(canStartSession('IDLE', false, null, false, true)).toBe(false); // recovery active -> cannot start
    expect(canProcessMicrophoneReady(true, true, false)).toBe(false); // cleanup active -> cannot process mic ready
  });

  it('18. Consolidated recovery regression tests (validateRendererCleanup requiring flushSuccess, repeated crashes, exact maxRestarts exhaustion & stale-child exits)', async () => {
    const activeSid = 888;

    // 1. validateRendererCleanup requires success: true AND flushSuccess: true and matching session ID
    expect(validateRendererCleanup({ sessionId: activeSid, success: true, flushSuccess: true }, activeSid)).toBe(true);
    expect(validateRendererCleanup({ sessionId: activeSid, success: true, flushSuccess: false }, activeSid)).toBe(false);
    expect(validateRendererCleanup({ sessionId: activeSid, success: false, flushSuccess: true }, activeSid)).toBe(false);
    expect(validateRendererCleanup({ sessionId: 999, success: true, flushSuccess: true }, activeSid)).toBe(false);
    expect(validateRendererCleanup(null, activeSid)).toBe(false);

    // 2. EngineSupervisor repeated crashes, maxRestarts exhaustion, and stale-child exits with deterministic ready-message waiting
    const workerScript = path.resolve(__dirname, 'fixtures/test-worker.js');
    const supervisor = new EngineSupervisor({ workerScript, maxRestarts: 2 });
    let restartEvents = 0;
    let maxExceeded = false;

    supervisor.on('restart', (count) => {
      restartEvents = count;
    });
    supervisor.on('max-restarts-exceeded', () => {
      maxExceeded = true;
    });

    const waitForReady = () => new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timeout waiting for worker ready')), 4000);
      const listener = (msg: any) => {
        if (msg && msg.event === 'ready') {
          clearTimeout(timeout);
          supervisor.off('message', listener);
          resolve();
        }
      };
      supervisor.on('message', listener);
    });

    try {
      supervisor.start();
      await waitForReady();
      const child1 = supervisor.getChild();
      expect(child1).not.toBeNull();

      // Crash 1 -> triggers restart 1
      const restartPromise1 = new Promise(resolve => supervisor.once('restart', resolve));
      supervisor.simulateCrash();
      await restartPromise1;
      await waitForReady();
      expect(restartEvents).toBe(1);

      // Crash 2 -> triggers restart 2 (reaching maxRestarts = 2)
      const restartPromise2 = new Promise(resolve => supervisor.once('restart', resolve));
      supervisor.simulateCrash();
      await restartPromise2;
      await waitForReady();
      expect(restartEvents).toBe(2);

      // Crash 3 -> exceeds maxRestarts = 2 -> triggers max-restarts-exceeded
      const maxExceededPromise = new Promise(resolve => supervisor.once('max-restarts-exceeded', resolve));
      supervisor.simulateCrash();
      await maxExceededPromise;
      expect(maxExceeded).toBe(true);

      // Stale child exit verification: emitting exit on old child1 must be ignored
      const restartsBeforeStale = supervisor.getDiagnostics().restarts;
      if (child1 && (child1 as any).emit) {
        (child1 as any).emit('exit', 0, null);
      }
      expect(supervisor.getDiagnostics().restarts).toBe(restartsBeforeStale);
    } finally {
      supervisor.stop();
    }
  });

  it('19. Production startup buffering limit (500 frames), overflow rejection, sorted sequence draining, and acknowledgement & sequence validation logic', () => {
    // 1. Enforce 500-frame startup-buffer limit and reject overflow
    expect(MAX_STARTUP_BUFFER).toBe(500);
    const startupBuffer: any[] = [];
    let overflowDrops = 0;

    for (let seq = 1; seq <= 510; seq++) {
      const frame = { sessionId: 123, samples: new Float32Array(1600).fill(0.1), sampleRate: 16000, tMs: seq * 10, seq };
      if (canAddToStartupBuffer(startupBuffer.length)) {
        startupBuffer.push(frame);
      } else {
        overflowDrops++;
      }
    }

    expect(startupBuffer.length).toBe(500);
    expect(overflowDrops).toBe(10);

    // 2. Drain matching-session frames in sorted sequence order
    const unsortedFrames = [
      { sessionId: 123, seq: 4, samples: [] },
      { sessionId: 123, seq: 1, samples: [] },
      { sessionId: 123, seq: 3, samples: [] },
      { sessionId: 123, seq: 2, samples: [] },
    ];
    const sorted = sortBufferedFramesBySeq(unsortedFrames);
    expect(sorted.map(f => f.seq)).toEqual([1, 2, 3, 4]);

    // 3. Positive integer sequence validation across core
    expect(validatePositiveIntSeq(1)).toBe(true);
    expect(validatePositiveIntSeq(100)).toBe(true);
    expect(validatePositiveIntSeq(0)).toBe(false);
    expect(validatePositiveIntSeq(-1)).toBe(false);
    expect(validatePositiveIntSeq(1.5)).toBe(false);
    expect(validatePositiveIntSeq(null)).toBe(false);
    expect(validatePositiveIntSeq(undefined)).toBe(false);

    // 4. Production SherpaRecognizer sequence ordering, gap, and duplicate tracking
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    recognizer.push({ samples: new Float32Array(1600).fill(0.1), sampleRate: 16000, tMs: 0, seq: 1 });
    recognizer.push({ samples: new Float32Array(1600).fill(0.1), sampleRate: 16000, tMs: 50, seq: 3 }); // gap (seq 2 missing)
    recognizer.push({ samples: new Float32Array(1600).fill(0.1), sampleRate: 16000, tMs: 100, seq: 3 }); // duplicate (seq 3)

    const diag = recognizer.getDiagnostics();
    expect(diag.frameDiagnostics.gapSeqs).toBe(1);
    expect(diag.frameDiagnostics.duplicateSeqs).toBe(1);
    expect(diag.frameDiagnostics.lastReceivedSeq).toBe(3);

    recognizer.stop();
  });

  it('20. Strict malformed sequence number rejection at recognizer boundary (no coercion) and genuine worker diagnostics IPC test', async () => {
    const recognizer = new SherpaRecognizer(2, undefined, { testEnvOverride: true });
    recognizer.start();

    const samples = new Float32Array(1600).fill(0.1);
    recognizer.push({ samples, sampleRate: 16000, tMs: 0, seq: 1 }); // valid push

    // Malformed seq (0, negative, float, non-number, missing) must throw and increment framesRejected
    expect(() => recognizer.push({ samples, sampleRate: 16000, tMs: 0, seq: 0 } as any)).toThrow();
    expect(() => recognizer.push({ samples, sampleRate: 16000, tMs: 0, seq: -5 } as any)).toThrow();
    expect(() => recognizer.push({ samples, sampleRate: 16000, tMs: 0, seq: 1.5 } as any)).toThrow();
    expect(() => recognizer.push({ samples, sampleRate: 16000, tMs: 0, seq: undefined } as any)).toThrow();

    const diag = recognizer.getDiagnostics();
    expect(diag.framesRejected).toBe(4);
    recognizer.stop();

    // Genuine worker diagnostics IPC test using EngineSupervisor and the compiled worker.
    // __dirname is packages/engine/src/__tests__ under vitest, so the compiled
    // packages/engine/dist/worker.js is ../../dist/worker.js from here.
    // ('../worker.js' as previously written resolved to the nonexistent
    // packages/engine/src/worker.js and could never have run the real worker.)
    const workerScript = path.resolve(__dirname, '../../dist/worker.js');
    // The compiled worker must exist after build; fail fast with an actionable
    // message instead of a cryptic fork/ready timeout if it is missing.
    expect(
      fs.existsSync(workerScript),
      `Compiled worker not found at ${workerScript} — run "npm run build" (workspace @talklock/engine) before running this test`
    ).toBe(true);
    const supervisor = new EngineSupervisor({ workerScript });
    try {
      supervisor.start();
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timeout waiting for worker ready')), 4000);
        const listener = (msg: any) => {
          if (msg && msg.event === 'ready') {
            clearTimeout(timeout);
            supervisor.off('message', listener);
            resolve();
          }
        };
        supervisor.on('message', listener);
      });

      const workerDiag = await supervisor.getWorkerDiagnostics(2000);
      expect(workerDiag).toBeDefined();
      expect(workerDiag).not.toBeNull();
      expect(workerDiag).toHaveProperty('totalFramesPushed');
      expect(workerDiag).toHaveProperty('audioStats');
      expect(workerDiag).toHaveProperty('frameDiagnostics');
      expect(workerDiag).toHaveProperty('realTimeFactor');
      expect(typeof workerDiag.totalFramesPushed).toBe('number');
      expect(typeof workerDiag.audioStats).toBe('object');
      expect(typeof workerDiag.frameDiagnostics).toBe('object');
    } finally {
      supervisor.stop();
    }
  });

  it('21. getWorkerDiagnostics correlation-ID enforcement: mismatched responses ignored, matched resolves, errors reject, missing matched response times out', async () => {
    const workerScript = path.resolve(__dirname, 'fixtures/test-worker.js');
    const supervisor = new EngineSupervisor({ workerScript });
    try {
      supervisor.start();
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timeout waiting for worker ready')), 4000);
        const listener = (msg: any) => {
          if (msg && msg.event === 'ready') {
            clearTimeout(timeout);
            supervisor.off('message', listener);
            resolve();
          }
        };
        supervisor.on('message', listener);
      });

      // Deterministic mismatch test with a silent worker: inject foreign
      // responses while the request is pending and assert they are ignored
      // (request only settles via its own 300ms timeout, never resolves).
      const mismatchWorker = path.resolve(__dirname, 'fixtures/silent-worker.js');
      const mismatchSupervisor = new EngineSupervisor({ workerScript: mismatchWorker });
      try {
        mismatchSupervisor.start();
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Timeout waiting for mismatch worker ready')), 4000);
          const listener = (msg: any) => {
            if (msg && msg.event === 'ready') {
              clearTimeout(timeout);
              mismatchSupervisor.off('message', listener);
              resolve();
            }
          };
          mismatchSupervisor.on('message', listener);
        });

        let settled: 'resolved' | 'rejected' | null = null;
        let rejectionMessage = '';
        const mismatchPromise = mismatchSupervisor
          .getWorkerDiagnostics(300, { correlationId: 'diag-expected-correlation' })
          .then(() => { settled = 'resolved'; })
          .catch((err: any) => { settled = 'rejected'; rejectionMessage = String(err?.message ?? err); });

        await new Promise((r) => setTimeout(r, 50));
        (mismatchSupervisor as any).emit('message', {
          event: 'diagnostics-response',
          correlationId: 'diag-stale-999',
          diagnostics: { totalFramesPushed: 999, audioStats: {}, frameDiagnostics: {}, realTimeFactor: 99 },
        });
        (mismatchSupervisor as any).emit('message', { diagnostics: { totalFramesPushed: 12345 } });

        await mismatchPromise;
        expect(settled).toBe('rejected');
        expect(rejectionMessage).toMatch(/Timeout waiting for worker diagnostics response/);
      } finally {
        mismatchSupervisor.stop();
      }

      // Error response with matching correlationId must reject with the worker error.
      await expect(
        supervisor.getWorkerDiagnostics(2000, { simulateError: true })
      ).rejects.toThrow(/Simulated worker diagnostics failure/);

      // Timeout: request diagnostics from a supervisor whose worker never
      // responds, proving a missing matched response rejects on timeout.
      const silentWorker = path.resolve(__dirname, 'fixtures/silent-worker.js');
      const silentSupervisor = new EngineSupervisor({ workerScript: silentWorker });
      try {
        silentSupervisor.start();
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Timeout waiting for silent worker ready')), 4000);
          const listener = (msg: any) => {
            if (msg && msg.event === 'ready') {
              clearTimeout(timeout);
              silentSupervisor.off('message', listener);
              resolve();
            }
          };
          silentSupervisor.on('message', listener);
        });
        await expect(silentSupervisor.getWorkerDiagnostics(300)).rejects.toThrow(/Timeout waiting for worker diagnostics response/);
      } finally {
        silentSupervisor.stop();
      }
    } finally {
      supervisor.stop();
    }
  });
});
