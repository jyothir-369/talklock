import { Hypothesis, AudioFrame } from '@talklock/core';
import { SherpaRecognizer } from './sherpa.js';

console.log('[Worker] Starting worker process, pid:', process.pid);

let recognizer: SherpaRecognizer;
try {
  recognizer = new SherpaRecognizer();
  console.log('[Worker] SherpaRecognizer initialized successfully');

  recognizer.on('partial', (h: Hypothesis) => {
    console.log('[Worker] partial event fired:', h);
    if (process.send) {
      console.log('[Worker] sending partial event to parent');
      process.send({ event: 'partial', hypothesis: h });
    }
  });

  recognizer.on('final', (h: Hypothesis) => {
    console.log('[Worker] final event fired:', h);
    if (process.send) {
      console.log('[Worker] sending final event to parent');
      process.send({ event: 'final', hypothesis: h });
    }
  });

  process.on('message', (msg: { action: string; frame?: AudioFrame }) => {
    console.log('[Worker] Received message:', msg.action);
    if (msg.action === 'start') {
      recognizer.start();
    } else if (msg.action === 'stop') {
      recognizer.stop();
    } else if (msg.action === 'push' && msg.frame) {
      const samples = new Float32Array(msg.frame.samples);
      recognizer.push({ ...msg.frame, samples });
    }
  });
} catch (err) {
  console.error('[Worker] Initialization error:', err);
  if (process.send) {
    process.send({ event: 'error', error: String(err) });
  }
}

if (process.send) {
  console.log('[Worker] Sending ready event');
  process.send({ event: 'ready' });
}
