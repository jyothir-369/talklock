import { describe, it, expect } from 'vitest';
import { FakeHotkeySource, FakeInjector, checkShortcutConflict } from '../index.js';

describe('Platform Package - Phase 3', () => {
  it('FakeHotkeySource fires down and up events', () => {
    const hotkey = new FakeHotkeySource();
    let downFired = false;
    let upHeldMs = 0;

    hotkey.onDown(() => { downFired = true; });
    hotkey.onUp((heldMs) => { upHeldMs = heldMs; });

    hotkey.simulatePress(450);
    expect(downFired).toBe(true);
    expect(upHeldMs).toBe(450);
  });

  it('FakeInjector records inserted history', async () => {
    const injector = new FakeInjector();
    const target = injector.captureTarget();
    expect(target).toHaveProperty('title');

    const result = await injector.insert('hello world', target);
    expect(result).toBe('pasted');
    expect(injector.insertedHistory).toHaveLength(1);
    expect(injector.insertedHistory[0].text).toBe('hello world');
  });

  it('checkShortcutConflict warns about Alt+Space on Windows', () => {
    const warning = checkShortcutConflict('Alt + Space');
    if (process.platform === 'win32') {
      expect(warning).toBeDefined();
    }
    const safeWarning = checkShortcutConflict('Ctrl + Shift + S');
    expect(safeWarning).toBeUndefined();
  });

  it('50-run clipboard safety test simulation', async () => {
    const injector = new FakeInjector();
    const target = injector.captureTarget();

    for (let i = 0; i < 50; i++) {
      const res = await injector.insert(`run ${i}`, target);
      expect(res).toBe('pasted');
    }
    expect(injector.insertedHistory).toHaveLength(50);
  });
});
