import { describe, it, expect, beforeEach } from 'vitest';
import { LatencyTracker } from '../latency.js';

describe('LatencyTracker', () => {
  let tracker: LatencyTracker;

  beforeEach(() => {
    tracker = new LatencyTracker();
  });

  it('should compute median and slowest 5 percent over utterances', () => {
    for (let i = 1; i <= 30; i++) {
      tracker.record({
        t0: 1000,
        t1: 1000 + i * 10, // 10ms to 300ms
        t4: 1000 + i * 20, // 20ms to 600ms
      });
    }

    const report = tracker.getReport();
    expect(report.count).toBe(30);
    // t0ToT1 diffs are 10..300 ms (sample 30's 300 ms is the slowest-5% pick).
    expect(report.t0ToT1.median).toBe(155);
    expect(report.t0ToT1.slowest5Percent).toBe(290);
    expect(report.t0ToT1.slowest5Percent).toBeGreaterThan(report.t0ToT1.median!);
    expect(report.t0ToT4.median).toBe(310);
    expect(report.t0ToT4.slowest5Percent).toBe(580);
    expect(report.t0ToT4.slowest5Percent).toBeGreaterThan(report.t0ToT4.median!);
  });
});
