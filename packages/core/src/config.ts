import { z } from 'zod';

export function parseShortcutStrict(shortcut: string): { key: string; modifiers: string[] } {
  if (!shortcut || typeof shortcut !== 'string') {
    throw new Error('Shortcut must be a non-empty string');
  }
  const parts = shortcut.split('+').map(p => p.trim().toLowerCase());
  if (parts.length === 0 || parts.some(p => p === '')) {
    throw new Error(`Malformed shortcut string: "${shortcut}"`);
  }

  const seenModifiers = new Set<string>();
  let nonModifierKeyCount = 0;
  let key: string | undefined;
  const modifiers: string[] = [];

  for (const part of parts) {
    if (part === 'alt' || part === 'ctrl' || part === 'control' || part === 'shift' || part === 'meta' || part === 'win' || part === 'cmd') {
      const modName = part === 'control' ? 'ctrl' : (part === 'win' || part === 'cmd' ? 'meta' : part);
      if (seenModifiers.has(modName)) {
        throw new Error(`Duplicate modifier in shortcut: ${part}`);
      }
      seenModifiers.add(modName);
      modifiers.push(modName);
    } else {
      nonModifierKeyCount++;
      if (nonModifierKeyCount > 1) {
        throw new Error('Shortcut cannot have multiple non-modifier keys');
      }
      key = part;
    }
  }

  if (!key || nonModifierKeyCount !== 1) {
    throw new Error('Shortcut must include exactly one non-modifier key');
  }

  const ALLOWED_NON_MODIFIER_KEYS = new Set([
    'space',
    ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)), // a-z
    ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`), // f1-f12
    ...Array.from({ length: 10 }, (_, i) => String.fromCharCode(48 + i)) // 0-9
  ]);

  if (!ALLOWED_NON_MODIFIER_KEYS.has(key)) {
    throw new Error(`Non-modifier key "${key}" is not in the strict shortcut whitelist (allowed: space, a-z, f1-f12, 0-9)`);
  }

  if (modifiers.length === 0) {
    throw new Error('Shortcut must include at least one modifier');
  }

  const norm = shortcut.replace(/\s+/g, '').toLowerCase();
  if (process.platform === 'win32' && norm === 'alt+space') {
    throw new Error('Alt+Space conflicts with Windows system window menu');
  }

  return { key, modifiers };
}

export const ConfigSchema = z.object({
  shortcut: z.string().min(1).refine((val) => {
    try {
      parseShortcutStrict(val);
      return true;
    } catch {
      return false;
    }
  }, { message: 'Invalid shortcut format: must have exactly one non-modifier key, valid modifiers, and no conflicts (Alt+Space on Windows)' }).default('Ctrl+Space'),
  handsFreeLongPauseMs: z.number().int().positive().default(3000),
  // Phase 3 (Live Flow) additive settings. All optional with safe defaults.
  liveStreamingEnabled: z.boolean().default(true),
  liveMinIntervalMs: z.number().int().positive().default(250),
  liveSnapshotMinAudioMs: z.number().int().positive().default(1200),
  liveSnapshotGrowthMs: z.number().int().positive().default(800),
  latencyGateMinUtterances: z.number().int().positive().default(30),
  microphone: z.string().default('default'),
  modelPath: z.string().default('./models/streaming-zipformer'),
  noiseCleanerEnabled: z.boolean().default(false),
  voiceLockEnabled: z.boolean().default(false),
  punctuationModelEnabled: z.boolean().default(false),
});

export type Config = z.infer<typeof ConfigSchema>;

export function validateConfig(raw: unknown): { success: boolean; data?: Config; error?: string } {
  const result = ConfigSchema.safeParse(raw);
  if (result.success) {
    return { success: true, data: result.data };
  } else {
    return { success: false, error: result.error.message };
  }
}
