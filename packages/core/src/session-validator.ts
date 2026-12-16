export function validateIpcSessionMessage(payload: any, activeSessionId: number | null): boolean {
  if (activeSessionId === null) return false;
  if (!payload || typeof payload !== 'object') return false;
  const sid = (payload as any).sessionId;
  return sid !== undefined && sid !== null && sid === activeSessionId;
}

export function validateWorkerMessage(msgSessionId: number | null | undefined, currentWorkerSessionId: number | null): boolean {
  if (currentWorkerSessionId === null) return false;
  if (msgSessionId === undefined || msgSessionId === null) return false;
  return msgSessionId === currentWorkerSessionId;
}

export function canInsertText(flushSuccess: boolean, stopSuccess: boolean): boolean {
  return flushSuccess === true && stopSuccess === true;
}

export function canStartSession(
  currentState: string,
  isSessionActive: boolean,
  activeSessionId: number | null,
  isCleaningUp: boolean = false,
  isRecoveryInProgress: boolean = false
): boolean {
  if (currentState !== 'IDLE') return false;
  if (isSessionActive || activeSessionId !== null || isCleaningUp || isRecoveryInProgress) return false;
  return true;
}

export function validateWorkerStop(msgSessionId: number | null | undefined, currentWorkerSessionId: number | null): boolean {
  if (currentWorkerSessionId === null) return false;
  if (msgSessionId === undefined || msgSessionId === null) return false;
  return msgSessionId === currentWorkerSessionId;
}

export function validateRendererStop(stopSessionId: number | undefined | null, activeSessionId: number | null): boolean {
  if (stopSessionId === undefined || stopSessionId === null) {
    return false; // reject missing session IDs in renderer stop requests
  }
  if (activeSessionId === null) {
    return false; // if activeSessionId is null, cannot stop
  }
  return stopSessionId === activeSessionId;
}

export function handleSessionStart(
  currentState: string,
  isSessionActive: boolean,
  activeSessionId: number | null,
  nextSessionId: number,
  isCleaningUp: boolean = false,
  isRecoveryInProgress: boolean = false
): { allowed: boolean; sessionId?: number } {
  if (!canStartSession(currentState, isSessionActive, activeSessionId, isCleaningUp, isRecoveryInProgress)) {
    return { allowed: false };
  }
  return { allowed: true, sessionId: nextSessionId };
}

export function handleWorkerMessage(currentWorkerSessionId: number | null, msg: { action: string; sessionId?: number }, lastFinalizedSessionId: number | null = null): { success: boolean; newWorkerSessionId: number | null } {
  if (msg.action === 'start') {
    if (msg.sessionId === undefined || msg.sessionId === null || currentWorkerSessionId !== null) {
      return { success: false, newWorkerSessionId: currentWorkerSessionId };
    }
    return { success: true, newWorkerSessionId: msg.sessionId };
  }
  if (msg.action === 'stop') {
    // Idempotent stop (mirrors worker.ts): with no active session, a stop
    // for the just-finalized session replays success, and a stop for a
    // never-started (newer) session is a no-op success — neither clears or
    // fabricates state. Genuinely stale stops (older than the last
    // finalized session, or any mismatch while a session is active) and
    // missing ids still fail without clearing state.
    if (currentWorkerSessionId === null) {
      if (msg.sessionId === undefined || msg.sessionId === null) {
        return { success: false, newWorkerSessionId: null };
      }
      if (msg.sessionId === lastFinalizedSessionId) {
        return { success: true, newWorkerSessionId: null }; // duplicate stop: replay
      }
      if (lastFinalizedSessionId === null || msg.sessionId > lastFinalizedSessionId) {
        return { success: true, newWorkerSessionId: null }; // never started: no-op ack
      }
      return { success: false, newWorkerSessionId: null }; // superseded/stale
    }
    if (!validateWorkerStop(msg.sessionId, currentWorkerSessionId)) {
      return { success: false, newWorkerSessionId: currentWorkerSessionId }; // reject stale/missing without clearing state
    }
    return { success: true, newWorkerSessionId: null }; // clear worker session state only after successful matching stop
  }
  return { success: false, newWorkerSessionId: currentWorkerSessionId };
}

export function handleMicrophoneErrorCleanup(activeSessionId: number | null, errorSessionId: number | undefined): { cleaned: boolean } {
  if (activeSessionId === null || errorSessionId === undefined || errorSessionId !== activeSessionId) {
    return { cleaned: false };
  }
  return { cleaned: true };
}

export function handleMicrophoneReady(
  payload: any,
  activeSessionId: number | null,
  lastReadySessionId: number | null
): { allowed: boolean; newLastReadySessionId: number | null; microphone?: { deviceId: string | null; label: string | null; sampleRate: number } } {
  const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
  if (activeSessionId === null || sid === undefined || sid === null || sid !== activeSessionId) {
    return { allowed: false, newLastReadySessionId: lastReadySessionId };
  }
  if (lastReadySessionId === activeSessionId) {
    return { allowed: false, newLastReadySessionId: lastReadySessionId }; // idempotent duplicate ready rejected
  }
  const micInfo = {
    deviceId: typeof payload === 'object' && payload !== null && typeof payload.microphoneDeviceId === 'string' ? payload.microphoneDeviceId : null,
    label: typeof payload === 'object' && payload !== null && typeof payload.microphoneLabel === 'string' ? payload.microphoneLabel : null,
    sampleRate: typeof payload === 'object' && payload !== null && typeof payload.sampleRate === 'number' ? payload.sampleRate : 16000,
  };
  return { allowed: true, newLastReadySessionId: activeSessionId, microphone: micInfo };
}

export function handleMicrophoneStopped(payload: { sessionId: number; flushSuccess: boolean }, activeSessionId: number | null, stopSuccess: boolean): { clearState: boolean; recoverWorker: boolean } {
  const sid = payload?.sessionId;
  if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
    return { clearState: false, recoverWorker: false };
  }
  const flushSuccess = payload?.flushSuccess === true;
  if (!flushSuccess || !stopSuccess) {
    return { clearState: false, recoverWorker: true }; // retain session lock, recover worker safely
  }
  return { clearState: true, recoverWorker: false };
}

export async function executeMicrophoneStoppedHandler(
  payload: any,
  activeSessionId: number | null,
  supervisor: { send: (msg: any) => any; stop: () => void; start: () => void },
  waitForStopAck: () => Promise<boolean>,
  options: { sessionCancelled: boolean; bufferedHypotheses: any[]; injector: any; target: any; loadHistory: () => any[]; saveHistory: (h: any[]) => void }
): Promise<{ sessionCleared: boolean; workerRecovered: boolean; insertedText: boolean }> {
  const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
  if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
    return { sessionCleared: false, workerRecovered: false, insertedText: false };
  }

  // Error propagation: if the stop request cannot even be sent (worker not
  // connected), there is no acknowledgement to wait for — fail fast into the
  // recover-worker decision instead of hanging until an outer timeout.
  const sent = supervisor.send({ action: 'stop', sessionId: activeSessionId });
  const stopSuccess = sent === false ? false : await waitForStopAck();

  const decision = handleMicrophoneStopped(payload, activeSessionId, stopSuccess);
  if (decision.recoverWorker) {
    supervisor.stop();
    supervisor.start();
    return { sessionCleared: false, workerRecovered: true, insertedText: false };
  }

  if (options.sessionCancelled) {
    return { sessionCleared: true, workerRecovered: false, insertedText: false };
  }

  let inserted = false;
  const flushSuccess = payload?.flushSuccess === true;
  if (stopSuccess && flushSuccess && options.bufferedHypotheses.length > 0) {
    const allWords = options.bufferedHypotheses.flatMap(h => h.words || []);
    const text = allWords.map((w: any) => w.text).join(' ');
    if (text.trim().length > 0) {
      const target = options.target || options.injector.captureTarget();
      const insertResult = await options.injector.insert(text, target);
      if (insertResult === 'pasted' || insertResult === 'typed') {
        inserted = true;
        const history = options.loadHistory();
        history.push({
          id: Date.now().toString(),
          timestamp: Date.now(),
          text,
          targetApp: target.title || 'Active Window',
          words: allWords
        });
        options.saveHistory(history);
      }
    }
  }

  return { sessionCleared: true, workerRecovered: false, insertedText: inserted };
}

export function handleEngineFailure(activeSessionId: number | null, isSessionActive: boolean, isMicrophoneReady: boolean): { needsRecovery: boolean; sessionIdToStop: number | null } {
  const needsRecovery = activeSessionId !== null || isSessionActive || isMicrophoneReady;
  return {
    needsRecovery,
    sessionIdToStop: activeSessionId
  };
}

export function validateAudioFrame(
  payload: any,
  activeSessionId: number | null,
  isEngineReady: boolean,
  isCleaningUp: boolean = false,
  isEngineStopAcknowledged: boolean = false,
  workerStartedSessionId: number | null | undefined = undefined
): boolean {
  if (!isEngineReady) return false;
  if (isCleaningUp && isEngineStopAcknowledged) {
    return false; // Reject frames after engine stop acknowledgement during cleanup
  }
  if (!validateIpcSessionMessage(payload, activeSessionId)) return false;
  // Worker-session gate (three-state, when main supplies the value):
  //  - undefined (legacy callers/tests): correlate to active session only.
  //  - null: worker start-complete still pending for this session. The
  //    frame is ACCEPTED FOR BUFFERING (main buffers it and flushes on
  //    start-complete; it must not deliver it directly — main branches on
  //    workerStartedSessionId === activeSessionId for direct delivery).
  //  - a session id: must equal the active session (worker confirmed this
  //    session); any other id is stale and rejected.
  // Previously main passed activeSessionId here, making this gate vacuous:
  // frames for a session the worker had not started (or had rejected)
  // were treated as confirmed.
  if (workerStartedSessionId !== undefined && workerStartedSessionId !== null && workerStartedSessionId !== activeSessionId) {
    return false;
  }
  return true;
}

/**
 * Bounded duration-aware timeout (ms) for awaiting worker acknowledgements
 * that include inference work (Whisper stop finalize, worker start-complete
 * incl. model load). Pure helper so the arithmetic is unit-testable outside
 * Electron `main`.
 *
 * - Basis is the utterance length for THIS session when known, else the
 *   recognizer's last inference (processing) time, else a fixed floor.
 *   Callers must pass per-session / per-inference figures; cumulative
 *   totals must not be used (they grow unboundedly and inflate the bound).
 * - Result is clamped to [floorMs, ceilingMs]; non-finite/negative bases
 *   degrade to the floor (fail-closed: never below the floor, never above
 *   the ceiling).
 */
export function computeBoundedAckTimeoutMs(opts: {
  audioDurationMs?: number;
  lastProcessingMs?: number;
  estimatedRtf?: number;
  floorMs?: number;
  ceilingMs?: number;
  slackMs?: number;
}): number {
  const floorMs = opts.floorMs ?? 2000;
  const ceilingMs = opts.ceilingMs ?? 180000;
  const slackMs = opts.slackMs ?? 5000;
  const audio = typeof opts.audioDurationMs === 'number' && Number.isFinite(opts.audioDurationMs) && opts.audioDurationMs > 0
    ? opts.audioDurationMs : 0;
  const last = typeof opts.lastProcessingMs === 'number' && Number.isFinite(opts.lastProcessingMs) && opts.lastProcessingMs > 0
    ? opts.lastProcessingMs : 0;
  const rtf = typeof opts.estimatedRtf === 'number' && Number.isFinite(opts.estimatedRtf) && opts.estimatedRtf > 0
    ? opts.estimatedRtf : 1;
  const basis = Math.max(last, audio * rtf);
  const want = basis > 0 ? basis * 2 + slackMs : floorMs;
  return Math.max(floorMs, Math.min(ceilingMs, want));
}

export function handleEngineErrorRecovery(activeSessionId: number | null, isSessionActive: boolean, isMicrophoneReady: boolean): { needsCleanup: boolean; sessionIdToStop: number | null } {
  const needsCleanup = activeSessionId !== null || isSessionActive || isMicrophoneReady;
  return {
    needsCleanup,
    sessionIdToStop: activeSessionId
  };
}

export function validateRendererCleanup(payload: any, activeSessionId: number | null): boolean {
  if (activeSessionId === null) return false;
  if (!payload || typeof payload !== 'object') return false;
  const sid = (payload as any).sessionId;
  return sid !== undefined && sid !== null && sid === activeSessionId && (payload as any).success === true && (payload as any).flushSuccess === true;
}

export function handleEngineErrorRecoveryWithTimeout(
  activeSessionId: number | null,
  isSessionActive: boolean,
  isMicrophoneReady: boolean,
  rendererAckReceived: boolean,
  timeoutFired: boolean
): { clearState: boolean; retainLock: boolean; workerRecovered: boolean } {
  if (activeSessionId === null && !isSessionActive && !isMicrophoneReady) {
    return { clearState: false, retainLock: false, workerRecovered: false };
  }
  if (!rendererAckReceived || timeoutFired) {
    // Fail-closed: timeout or missing acknowledgment keeps locks stuck / retains session lock
    return { clearState: false, retainLock: true, workerRecovered: true };
  }
  return { clearState: true, retainLock: false, workerRecovered: false };
}

export function canProcessMicrophoneReady(isEngineReady: boolean, isCleaningUp: boolean = false, isRecoveryInProgress: boolean = false): boolean {
  return isEngineReady && !isCleaningUp && !isRecoveryInProgress;
}

export interface CleanupCoordinatorOptions {
  activeSessionId: number | null;
  isSessionActive: boolean;
  isMicrophoneReady: boolean;
  isCleaningUp: boolean;
  isRecoveryInProgress: boolean;
}

export async function coordinateSessionCleanup(
  targetSessionId: number,
  sendStopCapture: (sessionId: number) => void,
  waitForRendererAck: (sessionId: number) => Promise<boolean>,
  executeEngineStop: (sessionId: number) => Promise<boolean>,
  supervisorRecovery: () => void,
  options: CleanupCoordinatorOptions
): Promise<{ success: boolean; workerRecovered: boolean; retainLock: boolean }> {
  if (options.activeSessionId === null || options.activeSessionId !== targetSessionId) {
    return { success: false, workerRecovered: false, retainLock: false };
  }

  sendStopCapture(targetSessionId);
  const rendererAckSuccess = await waitForRendererAck(targetSessionId);

  const recoveryDecision = handleEngineErrorRecoveryWithTimeout(
    options.activeSessionId,
    options.isSessionActive,
    options.isMicrophoneReady,
    rendererAckSuccess,
    !rendererAckSuccess
  );

  if (recoveryDecision.retainLock || !rendererAckSuccess) {
    supervisorRecovery();
    return { success: false, workerRecovered: true, retainLock: true };
  }

  const engineStopSuccess = await executeEngineStop(targetSessionId);
  if (!engineStopSuccess) {
    supervisorRecovery();
    return { success: false, workerRecovered: true, retainLock: true };
  }

  return { success: true, workerRecovered: false, retainLock: false };
}

export const MAX_STARTUP_BUFFER = 500;
export const MAX_PUSH_BUFFER = 200;

export function validatePositiveIntSeq(seq: any): boolean {
  return typeof seq === 'number' && Number.isInteger(seq) && seq > 0;
}

export function canAddToStartupBuffer(currentLength: number): boolean {
  return currentLength < MAX_STARTUP_BUFFER;
}

export function canAddToPushBuffer(currentLength: number): boolean {
  return currentLength < MAX_PUSH_BUFFER;
}

export function sortBufferedFramesBySeq(frames: any[]): any[] {
  return [...frames].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

export interface MainDiagnostics {
  acknowledgements: {
    startAcks: number;
    stopAcks: number;
    frameAcks: number;
  };
  gaps: number;
  duplicates: number;
  timeouts: number;
  startupBufferDrops: number;
  pushBufferDrops?: number;
}

/**
 * Renderer frame-sequence diagnostics snapshot (Phase 2 live diagnostics).
 * Sent by the audio renderer over validated, session-correlated preload IPC
 * (`microphone-frame-diagnostics`) and stored in main only when the payload
 * passes `handleMicrophoneFrameDiagnostics`. Counters are per-session
 * (renderer resets them at each `start-capture`).
 */
export interface MicrophoneFrameDiagnostics {
  sessionId: number;
  frameGaps: number;
  frameDuplicates: number;
  lastFrameSeq: number;
  framesReceived: number;
}

const MAX_FRAME_DIAGNOSTIC_COUNTER = 10_000_000;

function isBoundedCounter(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_FRAME_DIAGNOSTIC_COUNTER;
}

/**
 * Validate a renderer frame-diagnostics payload and correlate it to the
 * active session. Returns a normalized snapshot on success, `null` on any
 * failure (malformed payload, missing/stale/mismatched sessionId, invalid
 * counters). Fail-closed: main must not store anything when this returns null.
 */
export function handleMicrophoneFrameDiagnostics(
  payload: any,
  activeSessionId: number | null
): MicrophoneFrameDiagnostics | null {
  if (activeSessionId === null) return null;
  if (!payload || typeof payload !== 'object') return null;

  const sid = (payload as any).sessionId;
  if (typeof sid !== 'number' || !Number.isInteger(sid) || sid !== activeSessionId) {
    return null; // stale, missing, or mismatched session — reject
  }

  const frameGaps = (payload as any).frameGaps;
  const frameDuplicates = (payload as any).frameDuplicates;
  const lastFrameSeq = (payload as any).lastFrameSeq;
  const framesReceived = (payload as any).framesReceived;

  if (!isBoundedCounter(frameGaps) || !isBoundedCounter(frameDuplicates) ||
      !isBoundedCounter(lastFrameSeq) || !isBoundedCounter(framesReceived)) {
    return null; // malformed counters — reject
  }

  return { sessionId: sid, frameGaps, frameDuplicates, lastFrameSeq, framesReceived };
}

