/**
 * Phase 3 latency instrumentation (t0..t4), per the Benchmark Specification
 * and plan section 6.
 *
 * Definitions (all in-call wall-clock milliseconds from the same clock —
 * performance.now() in production; tests inject synthetic values):
 *   t0  key press / session start (hold-to-talk key-down or double-tap latch)
 *   t1  first partial hypothesis received
 *   t2  first stable word released (two-update rule)
 *   t3  first insertion START (focus re-check passed, paste begun)
 *   t4  insertion completion (first inserted batch confirmed)
 *
 * Reports: median and slowest-5% for t0->t1 (first partial) and t0->t4
 * (start to inserted), plus the section 6 gate evaluation:
 *   - first partial: median <= 700 ms, slowest 5% <= 1500 ms
 *   - stable-word delay (first stable word after first partial, t2-t1):
 *     median <= 1200 ms
 *   - require >= `latencyGateMinUtterances` utterances (default 30) before a
 *     PASS may be claimed; fewer utterances is always INSUFFICIENT DATA.
 *
 * Nothing here fabricates measurements: an utterance with no t1/t4 simply
 * contributes no sample to that statistic, and an empty tracker reports
 * count 0 with null statistics (never 0 ms "measurements").
 */

export interface UtteranceLatency {
  t0: number; // key press / start
  t1?: number; // first partial
  t2?: number; // first stable word
  t3?: number; // insertion start
  t4?: number; // insertion complete
}

export interface LatencyStat {
  median: number | null;
  slowest5Percent: number | null;
  samples: number;
}

export interface LatencyReport {
  count: number;
  t0ToT1: LatencyStat;
  t0ToT2: LatencyStat;
  t1ToT2: LatencyStat;
  t0ToT4: LatencyStat;
  gate: {
    minUtterances: number;
    sufficientData: boolean;
    /** Section 6 evaluation; 'insufficient-data' until enough utterances exist. */
    t0ToT1MedianLe700: boolean | 'insufficient-data';
    t0ToT1Slowest5Le1500: boolean | 'insufficient-data';
    t1ToT2MedianLe1200: boolean | 'insufficient-data';
    passed: boolean;
  };
}

export class LatencyTracker {
  private utterances: UtteranceLatency[] = [];
  private minUtterances: number;

  constructor(minUtterances = 30) {
    this.minUtterances = minUtterances > 0 ? minUtterances : 30;
  }

  public record(latency: UtteranceLatency): void {
    this.utterances.push({ ...latency });
  }

  public getReport(): LatencyReport {
    const t0ToT1 = stat(
      this.utterances.filter((u) => u.t1 !== undefined).map((u) => u.t1! - u.t0)
    );
    const t0ToT2 = stat(
      this.utterances.filter((u) => u.t2 !== undefined).map((u) => u.t2! - u.t0)
    );
    const t1ToT2 = stat(
      this.utterances
        .filter((u) => u.t1 !== undefined && u.t2 !== undefined)
        .map((u) => u.t2! - u.t1!)
    );
    const t0ToT4 = stat(
      this.utterances.filter((u) => u.t4 !== undefined).map((u) => u.t4! - u.t0)
    );

    const sufficientData = this.utterances.length >= this.minUtterances;
    const gate: LatencyReport['gate'] = {
      minUtterances: this.minUtterances,
      sufficientData,
      t0ToT1MedianLe700: !sufficientData
        ? 'insufficient-data'
        : t0ToT1.median !== null && t0ToT1.median <= 700,
      t0ToT1Slowest5Le1500: !sufficientData
        ? 'insufficient-data'
        : t0ToT1.slowest5Percent !== null && t0ToT1.slowest5Percent <= 1500,
      t1ToT2MedianLe1200: !sufficientData
        ? 'insufficient-data'
        : t1ToT2.median !== null && t1ToT2.median <= 1200,
      passed: false,
    };
    gate.passed =
      sufficientData &&
      gate.t0ToT1MedianLe700 === true &&
      gate.t0ToT1Slowest5Le1500 === true &&
      gate.t1ToT2MedianLe1200 === true;

    return { count: this.utterances.length, t0ToT1, t0ToT2, t1ToT2, t0ToT4, gate };
  }

  /** Raw utterance count (gate requires >= minUtterances). */
  public getCount(): number {
    return this.utterances.length;
  }

  public reset(): void {
    this.utterances = [];
  }
}

function stat(values: number[]): LatencyStat {
  if (values.length === 0) {
    return { median: null, slowest5Percent: null, samples: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: getMedian(sorted),
    slowest5Percent: getSlowest5Percent(sorted),
    samples: sorted.length,
  };
}

function getMedian(arr: number[]): number {
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 !== 0 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function getSlowest5Percent(arr: number[]): number {
  // 95th-percentile style: index floor(n * 0.95), clamped to the last element.
  const index = Math.floor(arr.length * 0.95);
  return arr[Math.min(index, arr.length - 1)];
}
