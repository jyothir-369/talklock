export interface UtteranceLatency {
  t0: number; // key press / start
  t1?: number; // first partial
  t2?: number; // first stable word
  t3?: number; // insertion start
  t4?: number; // insertion complete
}

export class LatencyTracker {
  private utterances: UtteranceLatency[] = [];

  public record(latency: UtteranceLatency): void {
    this.utterances.push(latency);
  }

  public getReport(): {
    count: number;
    t0ToT1: { median: number; slowest5Percent: number };
    t0ToT4: { median: number; slowest5Percent: number };
  } {
    if (this.utterances.length === 0) {
      return {
        count: 0,
        t0ToT1: { median: 0, slowest5Percent: 0 },
        t0ToT4: { median: 0, slowest5Percent: 0 },
      };
    }

    const t1Diffs = this.utterances
      .filter((u) => u.t1 !== undefined)
      .map((u) => u.t1! - u.t0)
      .sort((a, b) => a - b);

    const t4Diffs = this.utterances
      .filter((u) => u.t4 !== undefined)
      .map((u) => u.t4! - u.t0)
      .sort((a, b) => a - b);

    return {
      count: this.utterances.length,
      t0ToT1: {
        median: getMedian(t1Diffs),
        slowest5Percent: getSlowest5Percent(t1Diffs),
      },
      t0ToT4: {
        median: getMedian(t4Diffs),
        slowest5Percent: getSlowest5Percent(t4Diffs),
      },
    };
  }
}

function getMedian(arr: number[]): number {
  if (arr.length === 0) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 !== 0 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function getSlowest5Percent(arr: number[]): number {
  if (arr.length === 0) return 0;
  const index = Math.floor(arr.length * 0.95);
  return arr[Math.min(index, arr.length - 1)];
}
