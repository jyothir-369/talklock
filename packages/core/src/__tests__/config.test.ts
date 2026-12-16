import { describe, it, expect } from 'vitest';
import { ConfigSchema, validateConfig, parseShortcutStrict } from '../config.js';

describe('Config Validation', () => {
  it('validates and applies defaults to empty config', () => {
    const res = validateConfig({});
    expect(res.success).toBe(true);
    if (res.success && res.data) {
      expect(res.data.shortcut).toBe('Ctrl+Space');
      expect(res.data.noiseCleanerEnabled).toBe(false);
      expect(res.data.voiceLockEnabled).toBe(false);
      expect(res.data.punctuationModelEnabled).toBe(false);
      expect(res.data.handsFreeLongPauseMs).toBe(3000);
      // Phase 3 additive defaults.
      expect(res.data.liveStreamingEnabled).toBe(true);
      expect(res.data.liveMinIntervalMs).toBe(250);
      expect(res.data.liveSnapshotMinAudioMs).toBe(1200);
      expect(res.data.liveSnapshotGrowthMs).toBe(800);
      expect(res.data.latencyGateMinUtterances).toBe(30);
    }
  });

  it('rejects invalid config types', () => {
    const res = validateConfig({ handsFreeLongPauseMs: 'not-a-number' });
    expect(res.success).toBe(false);
  });

  it('validates custom valid configuration', () => {
    const res = validateConfig({
      shortcut: 'Ctrl+Shift+D',
      handsFreeLongPauseMs: 5000,
      noiseCleanerEnabled: true,
    });
    expect(res.success).toBe(true);
    if (res.success && res.data) {
      expect(res.data.shortcut).toBe('Ctrl+Shift+D');
      expect(res.data.handsFreeLongPauseMs).toBe(5000);
      expect(res.data.noiseCleanerEnabled).toBe(true);
    }
  });

  it('rejects invalid or conflicting shortcuts', () => {
    const res1 = validateConfig({ shortcut: 'InvalidShortcutWithoutKey' });
    expect(res1.success).toBe(false);

    if (process.platform === 'win32') {
      const res2 = validateConfig({ shortcut: 'Alt + Space' });
      expect(res2.success).toBe(false);
    }
  });

  it('enforces strict shortcut whitelist', () => {
    expect(() => parseShortcutStrict('Ctrl+Tab')).toThrow();
    expect(() => parseShortcutStrict('Ctrl+Enter')).toThrow();
    expect(() => parseShortcutStrict('Space')).toThrow();
    expect(() => parseShortcutStrict('Ctrl+Shift+F1')).not.toThrow();
    expect(() => parseShortcutStrict('Ctrl+A')).not.toThrow();
  });
});
