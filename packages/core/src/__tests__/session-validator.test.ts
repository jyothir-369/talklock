import { describe, it, expect } from 'vitest';
import {
  validateIpcSessionMessage,
  validateWorkerMessage,
  handleWorkerMessage,
  canStartSession,
  validateRendererStop,
  handleMicrophoneReady,
  handleMicrophoneStopped,
  validateAudioFrame,
  handleEngineErrorRecoveryWithTimeout,
  canProcessMicrophoneReady,
  computeBoundedAckTimeoutMs,
  canAddToPushBuffer,
  canAddToStartupBuffer,
  MAX_PUSH_BUFFER,
  MAX_STARTUP_BUFFER,
  sortBufferedFramesBySeq,
} from '../session-validator.js';

describe('SessionValidator & Cleanup Logic', () => {
  it('should validate IPC session message with correct activeSessionId', () => {
    expect(validateIpcSessionMessage({ sessionId: 1 }, 1)).toBe(true);
    expect(validateIpcSessionMessage({ sessionId: 2 }, 1)).toBe(false);
    expect(validateIpcSessionMessage({ sessionId: 1 }, null)).toBe(false);
    expect(validateIpcSessionMessage(null, 1)).toBe(false);
  });

  it('should validate worker message session ID', () => {
    expect(validateWorkerMessage(1, 1)).toBe(true);
    expect(validateWorkerMessage(2, 1)).toBe(false);
    expect(validateWorkerMessage(null, 1)).toBe(false);
    expect(validateWorkerMessage(1, null)).toBe(false);
  });

  it('should check if session can start based on state and locks', () => {
    expect(canStartSession('IDLE', false, null, false, false)).toBe(true);
    expect(canStartSession('LISTENING', false, null, false, false)).toBe(false);
    expect(canStartSession('IDLE', true, 1, false, false)).toBe(false);
    expect(canStartSession('IDLE', false, null, true, false)).toBe(false);
    expect(canStartSession('IDLE', false, null, false, true)).toBe(false);
  });

  it('should validate renderer stop session ID', () => {
    expect(validateRendererStop(1, 1)).toBe(true);
    expect(validateRendererStop(2, 1)).toBe(false);
    expect(validateRendererStop(null, 1)).toBe(false);
    expect(validateRendererStop(1, null)).toBe(false);
  });

  it('should handle microphone ready idempotently and correctly', () => {
    const res1 = handleMicrophoneReady({ sessionId: 1 }, 1, null);
    expect(res1.allowed).toBe(true);
    expect(res1.newLastReadySessionId).toBe(1);

    // Duplicate ready for same session ID should be rejected
    const res2 = handleMicrophoneReady({ sessionId: 1 }, 1, 1);
    expect(res2.allowed).toBe(false);
    expect(res2.newLastReadySessionId).toBe(1);

    // Mismatched session ID rejected
    const res3 = handleMicrophoneReady({ sessionId: 2 }, 1, null);
    expect(res3.allowed).toBe(false);
  });

  it('should handle microphone stopped and evaluate flush/stop success', () => {
    const dec1 = handleMicrophoneStopped({ sessionId: 1, flushSuccess: true }, 1, true);
    expect(dec1.clearState).toBe(true);
    expect(dec1.recoverWorker).toBe(false);

    const dec2 = handleMicrophoneStopped({ sessionId: 1, flushSuccess: false }, 1, true);
    expect(dec2.clearState).toBe(false);
    expect(dec2.recoverWorker).toBe(true);
  });

  it('should validate audio frame delivery against engine ready and cleanup locks', () => {
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, false, false)).toBe(true);
    expect(validateAudioFrame({ sessionId: 1 }, 1, false, false, false)).toBe(false); // engine not ready
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, true, true)).toBe(false); // cleaning up & stop ack received
  });

  it('should handle engine error recovery with timeout (fail-closed behavior)', () => {
    const decTimeout = handleEngineErrorRecoveryWithTimeout(1, true, true, false, true);
    expect(decTimeout.clearState).toBe(false);
    expect(decTimeout.retainLock).toBe(true);
    expect(decTimeout.workerRecovered).toBe(true);

    const decSuccess = handleEngineErrorRecoveryWithTimeout(1, true, true, true, false);
    expect(decSuccess.clearState).toBe(true);
    expect(decSuccess.retainLock).toBe(false);
    expect(decSuccess.workerRecovered).toBe(false);
  });

  it('should check if microphone ready can be processed', () => {
    expect(canProcessMicrophoneReady(true, false, false)).toBe(true);
    expect(canProcessMicrophoneReady(false, false, false)).toBe(false);
    expect(canProcessMicrophoneReady(true, true, false)).toBe(false);
    expect(canProcessMicrophoneReady(true, false, true)).toBe(false);
  });

  it('validateAudioFrame: supplied worker session must match active (never bypassed by active match)', () => {
    // Regression: main previously passed activeSessionId as the
    // worker-started argument, making the start-complete gate vacuous
    // (frames accepted before the worker confirmed start). Main now passes
    // the real worker session; the validator enforces equality whenever a
    // value is supplied (null = no start-complete yet).
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, false, false, 1)).toBe(true);
    // null = start-complete pending: accepted FOR BUFFERING (main buffers
    // pre-start frames and flushes on start-complete; direct delivery is
    // gated separately on workerStartedSessionId === activeSessionId).
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, false, false, null)).toBe(true);
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, false, false, 2)).toBe(false);
    // Legacy omission (undefined) keeps session-correlation-only behavior
    // relied on by existing tests.
    expect(validateAudioFrame({ sessionId: 1 }, 1, true, false, false)).toBe(true);
  });

  describe('handleWorkerMessage stop idempotency (live session-1 failure regression)', () => {
    it('duplicate stop for the just-finalized session replays success without state change', () => {
      // Worker finalized session 1 (current=null, lastFinalized=1): a second
      // stop(1) — the exact live failure — must succeed idempotently.
      expect(handleWorkerMessage(null, { action: 'stop', sessionId: 1 }, 1)).toEqual({ success: true, newWorkerSessionId: null });
    });
    it('stop for a never-started session (stop raced ahead of start) is a no-op success', () => {
      expect(handleWorkerMessage(null, { action: 'stop', sessionId: 5 }).success).toBe(true);
      expect(handleWorkerMessage(null, { action: 'stop', sessionId: 5 }, 3).success).toBe(true);
    });
    it('superseded stop (older than last finalized) still fails', () => {
      expect(handleWorkerMessage(null, { action: 'stop', sessionId: 7 }, 8)).toEqual({ success: false, newWorkerSessionId: null });
    });
    it('missing-id stop with no active session still fails', () => {
      expect(handleWorkerMessage(null, { action: 'stop' }, 1).success).toBe(false);
      expect(handleWorkerMessage(null, { action: 'stop' }).success).toBe(false);
    });
    it('any stop mismatch while a session is active still fails and preserves state', () => {
      expect(handleWorkerMessage(8, { action: 'stop', sessionId: 7 }, 7)).toEqual({ success: false, newWorkerSessionId: 8 });
      expect(handleWorkerMessage(8, { action: 'stop' }, 7).success).toBe(false);
    });
    it('matching active stop still clears state (legacy behavior preserved)', () => {
      expect(handleWorkerMessage(8, { action: 'stop', sessionId: 8 }, 7)).toEqual({ success: true, newWorkerSessionId: null });
    });
  });

  describe('computeBoundedAckTimeoutMs (bounded duration-aware)', () => {
    it('floors when no basis is known', () => {
      expect(computeBoundedAckTimeoutMs({})).toBe(2000);
      expect(computeBoundedAckTimeoutMs({ floorMs: 30000, ceilingMs: 60000 })).toBe(30000);
    });
    it('scales with audio duration at RTF and last inference', () => {
      // 60s audio at RTF 0.311 ~ 18.7s inference; bound = 2*basis + slack.
      const t = computeBoundedAckTimeoutMs({ audioDurationMs: 60000, estimatedRtf: 0.311, floorMs: 2000, ceilingMs: 120000, slackMs: 5000 });
      expect(t).toBeGreaterThan(18660 * 2);
      expect(t).toBeLessThanOrEqual(120000);
      const t2 = computeBoundedAckTimeoutMs({ lastProcessingMs: 3000, floorMs: 2000, ceilingMs: 120000, slackMs: 5000 });
      expect(t2).toBe(11000);
    });
    it('clamps to ceiling and ignores non-finite/negative bases', () => {
      expect(computeBoundedAckTimeoutMs({ audioDurationMs: 3600000, ceilingMs: 120000 })).toBe(120000);
      expect(computeBoundedAckTimeoutMs({ audioDurationMs: NaN, lastProcessingMs: -5 })).toBe(2000);
      expect(computeBoundedAckTimeoutMs({ audioDurationMs: Infinity })).toBe(2000);
    });
  });

  describe('bounded push buffer (supervisor disconnect recovery)', () => {
    it('bounds the push buffer at MAX_PUSH_BUFFER', () => {
      expect(canAddToPushBuffer(0)).toBe(true);
      expect(canAddToPushBuffer(MAX_PUSH_BUFFER - 1)).toBe(true);
      expect(canAddToPushBuffer(MAX_PUSH_BUFFER)).toBe(false);
      expect(canAddToPushBuffer(MAX_PUSH_BUFFER + 1)).toBe(false);
    });
    it('keeps the startup buffer bounded at MAX_STARTUP_BUFFER', () => {
      expect(canAddToStartupBuffer(0)).toBe(true);
      expect(canAddToStartupBuffer(MAX_STARTUP_BUFFER - 1)).toBe(true);
      expect(canAddToStartupBuffer(MAX_STARTUP_BUFFER)).toBe(false);
    });
    it('sorts buffered frames by seq without mutating the input', () => {
      const frames = [{ seq: 3 }, { seq: 1 }, { seq: 2 }];
      const sorted = sortBufferedFramesBySeq(frames);
      expect(sorted.map((f) => f.seq)).toEqual([1, 2, 3]);
      expect(frames.map((f) => f.seq)).toEqual([3, 1, 2]); // input untouched
    });
  });
});
