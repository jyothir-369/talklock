import { Hypothesis, AudioFrame } from '@talklock/core';
import { SherpaRecognizer } from './sherpa.js';

const recognizer = new SherpaRecognizer();

recognizer.on('partial', (h: Hypothesis) => {
  if (process.send) {
    process.send({ event: 'partial', hypothesis: h });
  }
});

recognizer.on('final', (h: Hypothesis) => {
  if (process.send) {
    process.send({ event: 'final', hypothesis: h });
  }
});

process.on('message', (msg: { action: string; frame?: AudioFrame }) => {
  if (msg.action === 'start') {
    recognizer.start();
  } else if (msg.action === 'stop') {
    recognizer.stop();
  } else if (msg.action === 'push' && msg.frame) {
    const samples = new Float32Array(msg.frame.samples);
    recognizer.push({ ...msg.frame, samples });
  }
});

if (process.send) {
  process.send({ event: 'ready' });
}
