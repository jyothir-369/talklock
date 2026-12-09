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

export function canStartSession(currentState: string, isSessionActive: boolean, activeSessionId: number | null): boolean {
  if (currentState !== 'IDLE') return false;
  if (isSessionActive || activeSessionId !== null) return false;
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

export function handleSessionStart(currentState: string, isSessionActive: boolean, activeSessionId: number | null, nextSessionId: number): { allowed: boolean; sessionId?: number } {
  if (!canStartSession(currentState, isSessionActive, activeSessionId)) {
    return { allowed: false };
  }
  return { allowed: true, sessionId: nextSessionId };
}

export function handleWorkerMessage(currentWorkerSessionId: number | null, msg: { action: string; sessionId?: number }): { success: boolean; newWorkerSessionId: number | null } {
  if (msg.action === 'start') {
    if (msg.sessionId === undefined || msg.sessionId === null || currentWorkerSessionId !== null) {
      return { success: false, newWorkerSessionId: currentWorkerSessionId };
    }
    return { success: true, newWorkerSessionId: msg.sessionId };
  }
  if (msg.action === 'stop') {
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
  supervisor: { send: (msg: any) => void; stop: () => void; start: () => void },
  waitForStopAck: () => Promise<boolean>,
  options: { sessionCancelled: boolean; bufferedHypotheses: any[]; injector: any; target: any; loadHistory: () => any[]; saveHistory: (h: any[]) => void }
): Promise<{ sessionCleared: boolean; workerRecovered: boolean; insertedText: boolean }> {
  const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
  if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
    return { sessionCleared: false, workerRecovered: false, insertedText: false };
  }

  supervisor.send({ action: 'stop', sessionId: activeSessionId });
  const stopSuccess = await waitForStopAck();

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
