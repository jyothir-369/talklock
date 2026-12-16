import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Focused tests for the preload `getLatencyDiagnostics` API (Phase 3
 * latency-evidence access gap): main already returns the real
 * `latencyReport` from `get-diagnostics`, but only `microphoneDiagnostics`
 * was exposed to renderers. These tests prove:
 *  - the report is passed through UNCHANGED (same object values);
 *  - unavailable data stays explicit (`null` when the slice/channel is
 *    unavailable; the insufficient-data report itself is untouched);
 *  - unrelated diagnostics are NOT forwarded (narrow slice only);
 *  - no mutation capability is exposed (invoke-only, read-only surface);
 *  - context isolation is preserved (single-key exposeInMainWorld).
 * Electron is mocked; the REAL preload module is loaded and its exposed
 * API captured from the mock contextBridge.
 */

const mockInvoke = vi.fn();
const mockSend = vi.fn();
let exposedApi: any = null;
let exposedKey: string | null = null;

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, api: any) => {
      exposedKey = key;
      exposedApi = api;
    }),
  },
  ipcRenderer: {
    invoke: (...args: any[]) => mockInvoke(...args),
    send: (...args: any[]) => mockSend(...args),
    on: vi.fn(),
  },
}));

const realReport = {
  count: 3,
  t0ToT1: { median: 612.5, slowest5Percent: 640, samples: 3 },
  t0ToT2: { median: null, slowest5Percent: null, samples: 0 },
  t1ToT2: { median: null, slowest5Percent: null, samples: 0 },
  t0ToT4: { median: 1900, slowest5Percent: 2100, samples: 3 },
  gate: {
    minUtterances: 30,
    sufficientData: false,
    t0ToT1MedianLe700: 'insufficient-data',
    t0ToT1Slowest5Le1500: 'insufficient-data',
    t1ToT2MedianLe1200: 'insufficient-data',
    passed: false,
  },
};

const insufficientReport = {
  count: 0,
  t0ToT1: { median: null, slowest5Percent: null, samples: 0 },
  t0ToT2: { median: null, slowest5Percent: null, samples: 0 },
  t1ToT2: { median: null, slowest5Percent: null, samples: 0 },
  t0ToT4: { median: null, slowest5Percent: null, samples: 0 },
  gate: {
    minUtterances: 30,
    sufficientData: false,
    t0ToT1MedianLe700: 'insufficient-data',
    t0ToT1Slowest5Le1500: 'insufficient-data',
    t1ToT2MedianLe1200: 'insufficient-data',
    passed: false,
  },
};

describe('preload getLatencyDiagnostics (read-only latency-evidence access)', () => {
  beforeEach(async () => {
    vi.resetModules();
    mockInvoke.mockReset();
    mockSend.mockReset();
    exposedApi = null;
    exposedKey = null;
    await import('../preload.js');
  });

  it('exposes exactly one bridge key (context isolation preserved)', () => {
    expect(exposedKey).toBe('talklockAPI');
    expect(exposedApi).not.toBeNull();
    expect(typeof exposedApi.getLatencyDiagnostics).toBe('function');
  });

  it('passes the real latencyReport through unchanged', async () => {
    mockInvoke.mockResolvedValue({
      latencyReport: realReport,
      microphoneDiagnostics: { secret: 'mic-only' },
      engineDiagnostics: { secret: 'engine-only' },
      recognizerDiagnostics: { secret: 'recognizer-only' },
    });
    const out = await exposedApi.getLatencyDiagnostics();
    expect(out).toBe(realReport); // identical object, unmodified
    expect(mockInvoke).toHaveBeenCalledWith('get-diagnostics');
  });

  it('does not forward unrelated diagnostics slices', async () => {
    mockInvoke.mockResolvedValue({
      latencyReport: realReport,
      microphoneDiagnostics: { frameDiagnostics: { frameGaps: 0 } },
      engineDiagnostics: { restarts: 1 },
      recognizerDiagnostics: { modelDir: 'C:\\private' },
      mainDiagnostics: { timeouts: 7 },
    });
    const out = await exposedApi.getLatencyDiagnostics();
    expect(Object.keys(out).sort()).toEqual(Object.keys(realReport).sort());
    expect(JSON.stringify(out)).not.toContain('frameGaps');
    expect(JSON.stringify(out)).not.toContain('private');
  });

  it('passes the explicit insufficient-data report through untouched (no fabricated numbers)', async () => {
    mockInvoke.mockResolvedValue({ latencyReport: insufficientReport });
    const out = await exposedApi.getLatencyDiagnostics();
    expect(out).toBe(insufficientReport);
    expect(out.count).toBe(0);
    expect(out.t0ToT1.median).toBeNull();
    expect(out.gate.passed).toBe(false);
    expect(out.gate.t0ToT1MedianLe700).toBe('insufficient-data');
  });

  it('returns explicit null when the slice is unavailable or the channel fails', async () => {
    mockInvoke.mockResolvedValue({ microphoneDiagnostics: {} }); // no latencyReport key
    expect(await exposedApi.getLatencyDiagnostics()).toBeNull();
    mockInvoke.mockResolvedValue(null);
    expect(await exposedApi.getLatencyDiagnostics()).toBeNull();
    mockInvoke.mockResolvedValue(undefined);
    expect(await exposedApi.getLatencyDiagnostics()).toBeNull();
    mockInvoke.mockRejectedValue(new Error('invoke failed'));
    expect(await exposedApi.getLatencyDiagnostics()).toBeNull();
  });

  it('exposes no mutation capability: read-only invoke, never send, no setters', async () => {
    mockInvoke.mockResolvedValue({ latencyReport: realReport });
    await exposedApi.getLatencyDiagnostics();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled(); // read path never sends
    // The exposed surface offers no latency-mutating member.
    const names = Object.keys(exposedApi);
    expect(names.filter((n) => /latency/i.test(n) && !/^get/i.test(n))).toEqual([]);
    expect(exposedApi.setLatencyDiagnostics).toBeUndefined();
    expect(exposedApi.recordLatency).toBeUndefined();
    expect(exposedApi.resetLatency).toBeUndefined();
    // getMicrophoneDiagnostics remains narrow too (existing behavior kept).
    expect(names).toContain('getMicrophoneDiagnostics');
  });

  it('extractDiagnosticsSlice unit contract: null-safe, slice-only', async () => {
    const { extractDiagnosticsSlice } = await import('../preload.js');
    expect(extractDiagnosticsSlice(null, 'latencyReport')).toBeNull();
    expect(extractDiagnosticsSlice(undefined, 'latencyReport')).toBeNull();
    expect(extractDiagnosticsSlice('nope', 'latencyReport')).toBeNull();
    expect(extractDiagnosticsSlice({}, 'latencyReport')).toBeNull();
    expect(extractDiagnosticsSlice({ latencyReport: realReport, other: 1 }, 'latencyReport')).toBe(realReport);
    expect(extractDiagnosticsSlice({ latencyReport: null }, 'latencyReport')).toBeNull();
  });
});
