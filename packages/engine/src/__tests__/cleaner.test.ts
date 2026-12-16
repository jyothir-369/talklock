import { describe, it, expect } from 'vitest';
import { NoiseCleanerSlot } from '../cleaner.js';

describe('NoiseCleanerSlot', () => {
  it('should pass frames unchanged when disabled', () => {
    const cleaner = new NoiseCleanerSlot(false);
    const frame = { samples: new Float32Array([0.005, 0.05, -0.002]), sampleRate: 16000 as const, tMs: 100, seq: 1 };
    const processed = cleaner.process(frame);
    expect(processed.samples).toEqual(frame.samples);
  });

  it('should gate low-amplitude noise when enabled', () => {
    const cleaner = new NoiseCleanerSlot(true);
    const frame = { samples: new Float32Array([0.005, 0.05, -0.002, -0.05]), sampleRate: 16000 as const, tMs: 100, seq: 1 };
    const processed = cleaner.process(frame);
    expect(processed.samples[0]).toBe(0);
    expect(processed.samples[1]).toBeCloseTo(0.05);
    expect(processed.samples[2]).toBe(0);
    expect(processed.samples[3]).toBeCloseTo(-0.05);
    expect(cleaner.getLatencyMs()).toBeGreaterThanOrEqual(0);
  });

  it('should respect kill switch', () => {
    const cleaner = new NoiseCleanerSlot(true);
    cleaner.setKillSwitch(true);
    const frame = { samples: new Float32Array([0.005, 0.05]), sampleRate: 16000 as const, tMs: 100, seq: 1 };
    const processed = cleaner.process(frame);
    expect(processed.samples).toEqual(frame.samples);
  });
});
