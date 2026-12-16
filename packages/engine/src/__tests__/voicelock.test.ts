import { describe, it, expect } from 'vitest';
import { VoiceLockSlot } from '../voicelock.js';

describe('VoiceLockSlot', () => {
  it('should allow frames when voiceprint is enrolled and matches', () => {
    const voiceLock = new VoiceLockSlot(true);
    // Enroll with a sample voice frame embedding
    const sampleFrame = { samples: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]), sampleRate: 16000 as const, tMs: 100, seq: 1 };
    // We can test enrollment by passing a mock embedding or letting it compute from a sample
    voiceLock.enroll(new Float32Array([0.5, 0.5, 0.5, 0.5]));

    const frame = { samples: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]), sampleRate: 16000 as const, tMs: 200, seq: 1 };
    const processed = voiceLock.process(frame);
    expect(processed.samples).toBeDefined();
    expect(voiceLock.hasVoiceprint()).toBe(true);
  });

  it('should delete voiceprint successfully', () => {
    const voiceLock = new VoiceLockSlot(true);
    voiceLock.enroll(new Float32Array([0.5, 0.5, 0.5, 0.5]));
    expect(voiceLock.hasVoiceprint()).toBe(true);
    voiceLock.deleteVoiceprint();
    expect(voiceLock.hasVoiceprint()).toBe(false);
  });

  it('should respect kill switch', () => {
    const voiceLock = new VoiceLockSlot(true);
    voiceLock.setKillSwitch(true);
    voiceLock.enroll(new Float32Array([0.5, 0.5, 0.5, 0.5]));
    const frame = { samples: new Float32Array([0.1, 0.2, 0.3]), sampleRate: 16000 as const, tMs: 100, seq: 1 };
    const processed = voiceLock.process(frame);
    expect(processed.samples).toEqual(frame.samples);
  });
});
