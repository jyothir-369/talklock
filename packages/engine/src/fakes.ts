import { Recognizer, AudioFrame, Hypothesis } from '@talklock/core';

export class FakeRecognizer implements Recognizer {
  private callbacks: { partial: ((h: Hypothesis) => void)[]; final: ((h: Hypothesis) => void)[] } = {
    partial: [],
    final: [],
  };
  private running = false;

  start(): void {
    this.running = true;
  }

  push(frame: AudioFrame): void {
    if (!this.running) return;
    // Emit a script-driven partial hypothesis
    const hypothesis: Hypothesis = {
      words: [
        { text: 'Hello', startMs: 0, endMs: 200 },
        { text: 'world', startMs: 200, endMs: 400 },
      ],
      endpoint: frame.tMs > 1000,
    };

    if (hypothesis.endpoint) {
      this.callbacks.final.forEach((cb) => cb(hypothesis));
    } else {
      this.callbacks.partial.forEach((cb) => cb(hypothesis));
    }
  }

  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void {
    this.callbacks[event].push(cb);
  }

  stop(): void {
    this.running = false;
  }

  describe(): { kind: string; model: string; version: string; threads: number } {
    return {
      kind: 'fake',
      model: 'test-model',
      version: '1.0.0',
      threads: 1,
    };
  }
}
