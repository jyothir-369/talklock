import { AudioFrame, Slot } from '@talklock/core';

export class NoiseCleanerSlot implements Slot<AudioFrame, AudioFrame> {
  id = 'noise-cleaner';
  enabled: boolean;
  private latencyMs: number = 0;
  private killSwitch: boolean = false;

  constructor(enabled: boolean = false) {
    this.enabled = enabled;
  }

  public process(input: AudioFrame): AudioFrame {
    if (!this.enabled || this.killSwitch) {
      return input;
    }
    const startTime = performance.now();
    const samples = new Float32Array(input.samples.length);
    const threshold = 0.01; // spectral noise gate threshold
    for (let i = 0; i < input.samples.length; i++) {
      const val = input.samples[i];
      samples[i] = Math.abs(val) < threshold ? 0 : val;
    }
    this.latencyMs = performance.now() - startTime;
    return {
      ...input,
      samples,
    };
  }

  public setKillSwitch(active: boolean): void {
    this.killSwitch = active;
  }

  public getLatencyMs(): number {
    return this.latencyMs;
  }
}
