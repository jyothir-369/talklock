import { Hypothesis, AudioFrame } from '@talklock/core';
import { SherpaRecognizer } from './sherpa.js';

console.log('[Worker] Starting worker process, pid:', process.pid);

let recognizer: SherpaRecognizer;
let currentWorkerSessionId: number | null = null;

try {
  recognizer = new SherpaRecognizer();
  console.log('[Worker] SherpaRecognizer initialized successfully');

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

  process.on('message', (msg: { action: string; sessionId?: number; frame?: AudioFrame }) => {
    if (msg.action === 'start') {
      if (msg.sessionId === undefined || msg.sessionId === null) {
        console.error('[Worker] Rejecting start action with missing sessionId');
        return;
      }
      if (currentWorkerSessionId !== null) {
        console.error('[Worker] Rejecting start action while another session is active:', currentWorkerSessionId);
        return;
      }
      currentWorkerSessionId = msg.sessionId;
      recognizer.start();
    } else if (msg.action === 'stop') {
      const targetSid = msg.sessionId;
      if (targetSid === undefined || targetSid === null || currentWorkerSessionId === null || targetSid !== currentWorkerSessionId) {
        console.warn('[Worker] Rejecting stale or missing stop action sessionId:', targetSid, 'current:', currentWorkerSessionId);
        return; // reject stale stop without stopping or acknowledging success
      }
      recognizer.stop();
      if (process.send) {
        process.send({ event: 'stop-complete', sessionId: targetSid, success: true });
      }
      currentWorkerSessionId = null; // clear worker session state only after a successful matching stop
    } else if (msg.action === 'push' && msg.frame) {
      if (msg.sessionId === undefined || msg.sessionId === null || currentWorkerSessionId === null || msg.sessionId !== currentWorkerSessionId) {
        return; // reject missing or stale frames from older/other sessions
      }
      const samples = new Float32Array(msg.frame.samples);
      recognizer.push({ ...msg.frame, samples });
    }
  });

  if (process.send) {
    console.log('[Worker] Sending ready event');
    process.send({ event: 'ready' });
  }
} catch (err) {
  console.error('[Worker] Initialization error:', err);
  if (process.send) {
    process.send({ event: 'error', error: String(err) });
  }
  process.exit(1);
}
