import { Recognizer, AudioFrame, Hypothesis } from '@talklock/core';

export class ReplayRecognizer implements Recognizer {
  private callbacks: { partial: ((h: Hypothesis) => void)[]; final: ((h: Hypothesis) => void)[] } = {
    partial: [],
    final: [],
  };
  private running = false;
  private frames: AudioFrame[] = [];

  constructor(presetFrames?: AudioFrame[]) {
    if (presetFrames) {
      this.frames = presetFrames;
    }
  }

  public setFrames(frames: AudioFrame[]): void {
    this.frames = frames;
  }

  start(): void {
    this.running = true;
  }

  push(frame: AudioFrame): void {
    if (!this.running) return;
    this.processFrame(frame);
  }

  public playReplay(): void {
    if (!this.running) return;
    for (let i = 0; i < this.frames.length; i++) {
      const frame = this.frames[i];
      const isLast = i === this.frames.length - 1;
      const hypothesis: Hypothesis = {
        words: [
          { text: 'Replay', startMs: frame.tMs, endMs: frame.tMs + 150 },
          { text: `Word${i + 1}`, startMs: frame.tMs + 150, endMs: frame.tMs + 300 },
        ],
        endpoint: isLast || frame.tMs > 2000,
      };

      if (hypothesis.endpoint) {
        this.callbacks.final.forEach((cb) => cb(hypothesis));
      } else {
        this.callbacks.partial.forEach((cb) => cb(hypothesis));
      }
    }
  }

  private processFrame(frame: AudioFrame): void {
    const hypothesis: Hypothesis = {
      words: [
        { text: 'Replay', startMs: frame.tMs, endMs: frame.tMs + 150 },
      ],
      endpoint: frame.tMs > 1500,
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
      kind: 'streaming-zipformer',
      model: 'en-2023-06-26-int8',
      version: '2.0.0',
      threads: 2,
    };
  }
}
