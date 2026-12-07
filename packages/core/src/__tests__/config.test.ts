import { describe, it, expect } from 'vitest';
import { ConfigSchema, validateConfig } from '../config.js';

describe('Config Validation', () => {
  it('validates and applies defaults to empty config', () => {
    const res = validateConfig({});
    expect(res.success).toBe(true);
    if (res.success && res.data) {
      expect(res.data.shortcut).toBe('Alt+Space');
      expect(res.data.noiseCleanerEnabled).toBe(false);
      expect(res.data.voiceLockEnabled).toBe(false);
      expect(res.data.punctuationModelEnabled).toBe(false);
      expect(res.data.handsFreeLongPauseMs).toBe(3000);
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
});
