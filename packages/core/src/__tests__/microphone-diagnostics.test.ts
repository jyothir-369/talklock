import { describe, it, expect } from 'vitest';
import {
  handleMicrophoneFrameDiagnostics,
  handleMicrophoneReady,
} from '../session-validator.js';

// Phase 2 live microphone diagnostics: renderer frame-gap/duplicate
// counters must travel over validated, session-correlated preload IPC and
// be reported accurately. These tests cover the pure core validator that
// main uses before storing any snapshot. (Source only in this pass — not
// executed; run later via `npm test` during the Phase 2 rerun.)

describe('Microphone frame diagnostics correlation', () => {
  const activeSessionId = 42;

  it('accepts a well-formed snapshot for the active session and normalizes it', () => {
    const snapshot = handleMicrophoneFrameDiagnostics(
      { sessionId: 42, frameGaps: 3, frameDuplicates: 1, lastFrameSeq: 120, framesReceived: 118 },
      activeSessionId
    );
    expect(snapshot).toEqual({
      sessionId: 42,
      frameGaps: 3,
      frameDuplicates: 1,
      lastFrameSeq: 120,
      framesReceived: 118,
    });
  });

  it('accepts zero counters for a clean session (values, not absence, are reported)', () => {
    const snapshot = handleMicrophoneFrameDiagnostics(
      { sessionId: 42, frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 10, framesReceived: 10 },
      activeSessionId
    );
    expect(snapshot).not.toBeNull();
    expect(snapshot?.frameGaps).toBe(0);
    expect(snapshot?.frameDuplicates).toBe(0);
  });

  it('rejects a stale session snapshot (previous session counters must not be stored)', () => {
    expect(
      handleMicrophoneFrameDiagnostics(
        { sessionId: 41, frameGaps: 9, frameDuplicates: 2, lastFrameSeq: 500, framesReceived: 491 },
        activeSessionId
      )
    ).toBeNull();
  });

  it('rejects when there is no active session', () => {
    expect(
      handleMicrophoneFrameDiagnostics(
        { sessionId: 42, frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 1, framesReceived: 1 },
        null
      )
    ).toBeNull();
  });

  it('rejects missing or non-integer sessionId', () => {
    expect(
      handleMicrophoneFrameDiagnostics(
        { frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 1, framesReceived: 1 },
        activeSessionId
      )
    ).toBeNull();
    expect(
      handleMicrophoneFrameDiagnostics(
        { sessionId: 42.5, frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 1, framesReceived: 1 },
        activeSessionId
      )
    ).toBeNull();
    expect(
      handleMicrophoneFrameDiagnostics(
        { sessionId: '42', frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 1, framesReceived: 1 },
        activeSessionId
      )
    ).toBeNull();
  });

  it('rejects negative, fractional, NaN, or unbounded counters', () => {
    const base = { sessionId: 42, frameGaps: 0, frameDuplicates: 0, lastFrameSeq: 5, framesReceived: 5 };
    expect(handleMicrophoneFrameDiagnostics({ ...base, frameGaps: -1 }, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics({ ...base, frameDuplicates: 1.5 }, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics({ ...base, lastFrameSeq: Number.NaN }, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics({ ...base, framesReceived: 10_000_001 }, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics({ ...base, frameGaps: '3' }, activeSessionId)).toBeNull();
  });

  it('rejects null, non-object, and array payloads', () => {
    expect(handleMicrophoneFrameDiagnostics(null, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics(undefined, activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics('snapshot', activeSessionId)).toBeNull();
    expect(handleMicrophoneFrameDiagnostics([1, 2, 3], activeSessionId)).toBeNull();
  });

  it('does not leak extra payload fields into the stored snapshot', () => {
    const snapshot = handleMicrophoneFrameDiagnostics(
      { sessionId: 42, frameGaps: 1, frameDuplicates: 0, lastFrameSeq: 7, framesReceived: 6, injected: 'x' },
      activeSessionId
    );
    expect(snapshot).toEqual({
      sessionId: 42,
      frameGaps: 1,
      frameDuplicates: 0,
      lastFrameSeq: 7,
      framesReceived: 6,
    });
    expect((snapshot as any)?.injected).toBeUndefined();
  });
});

describe('Microphone identity passthrough via handleMicrophoneReady', () => {
  it('returns deviceId/label/sampleRate for the active session', () => {
    const res = handleMicrophoneReady(
      { sessionId: 7, microphoneDeviceId: 'dev-1', microphoneLabel: 'USB Mic', sampleRate: 16000 },
      7,
      null
    );
    expect(res.allowed).toBe(true);
    expect(res.microphone).toEqual({ deviceId: 'dev-1', label: 'USB Mic', sampleRate: 16000 });
  });

  it('returns null identity fields when the renderer omits them (never fabricates)', () => {
    const res = handleMicrophoneReady({ sessionId: 7 }, 7, null);
    expect(res.allowed).toBe(true);
    expect(res.microphone).toEqual({ deviceId: null, label: null, sampleRate: 16000 });
  });

  it('does not return identity for a stale session', () => {
    const res = handleMicrophoneReady(
      { sessionId: 6, microphoneDeviceId: 'dev-1', microphoneLabel: 'USB Mic', sampleRate: 16000 },
      7,
      null
    );
    expect(res.allowed).toBe(false);
    expect(res.microphone).toBeUndefined();
  });
});
