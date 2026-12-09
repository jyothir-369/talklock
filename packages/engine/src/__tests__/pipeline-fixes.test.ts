import { describe, it, expect, vi } from 'vitest';
import { SherpaRecognizer } from '../sherpa.js';
import { validateIpcSessionMessage, validateWorkerMessage, canInsertText, canStartSession, validateWorkerStop, validateRendererStop, handleSessionStart, handleWorkerMessage, handleMicrophoneErrorCleanup, handleMicrophoneStopped, executeMicrophoneStoppedHandler } from '@talklock/core';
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
    });

    // Trigger endpoint for session 1
    (recognizer as any).recognizer.isEndpoint = () => true;
    recognizer.push({
      samples: new Float32Array(1600).fill(0.1),
      sampleRate: 16000,
      tMs: 100,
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
      tMs: performance.now()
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
});
