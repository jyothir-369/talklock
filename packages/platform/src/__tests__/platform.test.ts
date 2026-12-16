import { describe, it, expect, vi } from 'vitest';
import { FakeHotkeySource, FakeInjector, RealHotkeySource, RealInjector, checkShortcutConflict } from '../index.js';
import { uIOhook, UiohookKey, loadUiohook, isExplicitTestOrCIEnvironment } from '../uiohook.js';
import { clipboard } from 'electron';

vi.mock('electron', () => ({
  clipboard: {
    readText: () => (global as any).__mockReadText ? (global as any).__mockReadText() : 'original',
    writeText: vi.fn((text) => {
      if ((global as any).__mockWriteText) {
        (global as any).__mockWriteText(text);
        return;
      }
      if (text === 'original' && (global as any).__failRestore) {
        throw new Error('Clipboard restoration failure simulated');
      }
    })
  }
}));

describe('Platform Package - Phase 2 Hardening & Regression Tests', () => {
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

  it('RealHotkeySource instantiates with Ctrl+Space default and cleans up listeners on stop', () => {
    const hotkey = new RealHotkeySource();
    expect(hotkey).toBeDefined();
    hotkey.start();
    hotkey.start(); // idempotent start
    expect(() => hotkey.stop()).not.toThrow();
    expect(() => hotkey.stop()).not.toThrow(); // idempotent stop
  });

  it('RealHotkeySource rejects malformed, duplicate, or unknown shortcut components, and supports valid digit/function keys', () => {
    expect(() => new RealHotkeySource('Ctrl+Ctrl+Space')).toThrow();
    expect(() => new RealHotkeySource('unknownkey+space')).toThrow();
    expect(() => new RealHotkeySource('Space')).toThrow(); // missing modifier
    expect(() => new RealHotkeySource('')).toThrow();
    expect(() => new RealHotkeySource('Ctrl+Tab')).toThrow(); // unsupported key not in whitelist
    expect(() => new RealHotkeySource('Ctrl+1')).not.toThrow();
    expect(() => new RealHotkeySource('Ctrl+F5')).not.toThrow();
  });

  it('RealHotkeySource handles double-tap events within 300ms threshold', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');
    let doubleTapCount = 0;
    hotkey.onDoubleTap(() => { doubleTapCount++; });
    hotkey.start();

    // First press
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    (uIOhook as any).emit('keyup', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });

    // Second press immediately (within 300ms)
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    expect(doubleTapCount).toBe(1);

    hotkey.stop();
  });

  it('RealHotkeySource handles Escape key events', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');
    let escapeFired = false;
    hotkey.onEscape(() => { escapeFired = true; });
    hotkey.start();

    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Escape, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
    expect(escapeFired).toBe(true);

    hotkey.stop();
  });

  it('RealHotkeySource suppresses duplicate/autorepeat keydown events when already pressed', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');
    let downCount = 0;
    hotkey.onDown(() => { downCount++; });
    hotkey.start();

    // Send multiple keydown events without keyup in between
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    expect(downCount).toBe(1);

    // Release key
    (uIOhook as any).emit('keyup', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });

    // Next press should fire again
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.Space, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    expect(downCount).toBe(2);

    hotkey.stop();
  });

  it('RealHotkeySource registers and cleans up event listeners cleanly on repeated start/stop without listener leaks', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');
    const initialKeydownCount = uIOhook.listenerCount('keydown');
    const initialKeyupCount = uIOhook.listenerCount('keyup');

    hotkey.start();
    expect(uIOhook.listenerCount('keydown')).toBe(initialKeydownCount + 1);
    expect(uIOhook.listenerCount('keyup')).toBe(initialKeyupCount + 1);

    hotkey.start(); // idempotent start
    expect(uIOhook.listenerCount('keydown')).toBe(initialKeydownCount + 1);

    hotkey.stop();
    expect(uIOhook.listenerCount('keydown')).toBe(initialKeydownCount);
    expect(uIOhook.listenerCount('keyup')).toBe(initialKeyupCount);

    hotkey.stop(); // idempotent stop
    expect(uIOhook.listenerCount('keydown')).toBe(initialKeydownCount);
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

  it('RealInjector refuses injection if focus changes (mismatched window id)', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValueOnce({
      title: 'Notepad',
      id: 1234,
      owner: { name: 'notepad.exe', path: 'C:/Windows/notepad.exe' }
    } as any).mockReturnValueOnce({
      title: 'Other Window',
      id: 5678,
      owner: { name: 'other.exe', path: 'C:/Windows/other.exe' }
    } as any);

    try {
      const injector = new RealInjector();
      const target = injector.captureTarget();
      const result = await injector.insert('test text', target);
      expect(result).toBe('refused');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('RealInjector fails closed for unknown focus (id 0 or undefined)', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Zero',
      id: 0,
      owner: { name: 'app.exe', path: 'C:/app.exe' }
    } as any);

    try {
      const injector = new RealInjector();
      const targetZero = { title: 'Zero', id: 0, owner: { name: 'app.exe', path: 'C:/app.exe' } };
      const res = await injector.insert('test', targetZero);
      expect(res).toBe('refused');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('RealInjector refuses injection into elevated system32 paths or consent.exe', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'System Prompt',
      id: 1234,
      owner: { name: 'consent.exe', path: 'C:/Windows/System32/consent.exe' }
    } as any);

    try {
      const injector = new RealInjector();
      const currentTarget = injector.captureTarget();
      const elevatedTarget = {
        ...currentTarget,
        title: 'System Prompt',
        owner: { name: 'consent.exe', path: 'C:/Windows/System32/consent.exe' }
      };
      const res = await injector.insert('elevated', elevatedTarget);
      expect(res).toBe('refused');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('checkShortcutConflict warns about Alt+Space on Windows and approves Ctrl+Space', () => {
    const warning = checkShortcutConflict('Alt + Space');
    if (process.platform === 'win32') {
      expect(warning).toBeDefined();
    }
    const safeWarning = checkShortcutConflict('Ctrl + Space');
    expect(safeWarning).toBeUndefined();
    const otherWarning = checkShortcutConflict('Ctrl + Shift + S');
    expect(otherWarning).toBeUndefined();
  });

  it('RealHotkeySource correctly maps digits and F-keys with exact uIOhook enum assertion and event simulation', () => {
    const hkDigit = new RealHotkeySource('Ctrl+1');
    expect(hkDigit).toBeDefined();
    let digitDownFired = false;
    hkDigit.onDown(() => { digitDownFired = true; });
    hkDigit.start();
    (uIOhook as any).emit('keydown', { keycode: UiohookKey['1'], ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    expect(digitDownFired).toBe(true);
    hkDigit.stop();

    const hkFKey = new RealHotkeySource('Ctrl+F5');
    expect(hkFKey).toBeDefined();
    let fDownFired = false;
    hkFKey.onDown(() => { fDownFired = true; });
    hkFKey.start();
    (uIOhook as any).emit('keydown', { keycode: UiohookKey.F5, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
    expect(fDownFired).toBe(true);
    hkFKey.stop();
  });

  it('RealInjector 50-run clipboard preservation and restoration test maintaining and verifying state after every call', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Notepad',
      id: 1234,
      owner: { name: 'notepad.exe', path: 'C:/Windows/notepad.exe' }
    } as any);

    let currentClipboard = 'user-initial-clipboard';
    (global as any).__mockReadText = () => currentClipboard;
    (global as any).__mockWriteText = (text: string) => {
      currentClipboard = text;
    };

    const injector = new RealInjector();
    const target = injector.captureTarget();

    for (let i = 0; i < 50; i++) {
      const originalBefore = `clipboard-state-${i}`;
      currentClipboard = originalBefore;
      const res = await injector.insert(`injected-text-${i}`, target);
      expect(res).toBe('pasted');
      expect(currentClipboard).toBe(originalBefore);
    }

    delete (global as any).__mockReadText;
    delete (global as any).__mockWriteText;
    syncSpy.mockRestore();
  }, 30000);

  it('RealInjector refuses injection into strengthened elevated window targets (mmc.exe, admin powershell)', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Computer Management',
      id: 1234,
      owner: { name: 'mmc.exe', path: 'C:/Windows/System32/mmc.exe' }
    } as any);

    try {
      const injector = new RealInjector();
      const currentTarget = injector.captureTarget();
      const elevatedMmc = {
        ...currentTarget,
        title: 'Computer Management',
        owner: { name: 'mmc.exe', path: 'C:/Windows/System32/mmc.exe' }
      };
      const resMmc = await injector.insert('elevated', elevatedMmc);
      expect(resMmc).toBe('refused');

      syncSpy.mockReturnValue({
        title: 'Administrator: Windows PowerShell',
        id: 1234,
        owner: { name: 'powershell.exe', path: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' }
      } as any);

      const adminPs = {
        ...currentTarget,
        title: 'Administrator: Windows PowerShell',
        owner: { name: 'powershell.exe', path: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' }
      };
      const resPs = await injector.insert('elevated', adminPs);
      expect(resPs).toBe('refused');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('RealHotkeySource handles startup failure and supports retry', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');
    if (process.platform === 'linux' || process.env.CI) {
      expect(() => hotkey.start()).not.toThrow();
      hotkey.stop();
    } else {
      const startSpy = vi.spyOn(uIOhook, 'start').mockImplementationOnce(() => {
        throw new Error('uIOhook hook initialization failed');
      });

      expect(() => hotkey.start()).toThrow(/Failed to register global hotkey/);
      expect(startSpy).toHaveBeenCalledTimes(1);

      startSpy.mockRestore();
      expect(() => hotkey.start()).not.toThrow();
      hotkey.stop();
    }
  });

  it('RealInjector fails closed when window metadata is missing or invalid', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValueOnce({
      title: 'Valid Window',
      id: 1234,
      owner: { name: 'app.exe', path: 'C:/app.exe' }
    } as any).mockReturnValueOnce({
      title: 'Missing Owner',
      id: 1234,
      owner: { name: '', path: '' }
    } as any);

    try {
      const injector = new RealInjector();
      const target = injector.captureTarget();

      const res = await injector.insert('test missing metadata', target);
      expect(res).toBe('refused');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('RealInjector throws on clipboard restoration failure', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Notepad',
      id: 1234,
      owner: { name: 'notepad.exe', path: 'C:/Windows/notepad.exe' }
    } as any);

    try {
      (global as any).__failRestore = true;
      const injector = new RealInjector();
      const target = injector.captureTarget();

      await expect(injector.insert('test restore fail', target)).rejects.toThrow(/Clipboard restoration failed/);
    } finally {
      (global as any).__failRestore = false;
      syncSpy.mockRestore();
    }
  });

  it('loadUiohook permits the stub only in explicit test/CI environments', () => {
    const failingLoader = () => { throw new Error('dlopen failed'); };

    for (const env of [{ VITEST: 'true' }, { NODE_ENV: 'test' }, { CI: 'true' }, { CI: '1' }]) {
      expect(isExplicitTestOrCIEnvironment(env)).toBe(true);
      const loaded = loadUiohook(env, failingLoader);
      expect(loaded.uIOhook).toBeDefined();
      expect(loaded.UiohookKey.Space).toBeDefined();
      expect(() => loaded.uIOhook.start()).not.toThrow();
    }

    expect(isExplicitTestOrCIEnvironment({})).toBe(false);
    expect(isExplicitTestOrCIEnvironment({ NODE_ENV: 'production' })).toBe(false);
    expect(isExplicitTestOrCIEnvironment({ CI: '' })).toBe(false);
  });

  it('loadUiohook fails clearly in production when the native module cannot load', () => {
    const failingLoader = () => { throw new Error('dlopen failed'); };

    expect(() => loadUiohook({}, failingLoader)).toThrow(/Fatal: Failed to load native module 'uiohook-napi'/);
    expect(() => loadUiohook({ NODE_ENV: 'production' }, failingLoader)).toThrow(/Stub substitution is forbidden in production runtime/);

    expect(() => loadUiohook({}, () => ({}))).toThrow(/does not expose uIOhook\/UiohookKey/);
  });

  it('RealInjector.removeText refuses when focus changed (fail closed, no deletion)', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValueOnce({
      title: 'Notepad', id: 1234, owner: { name: 'notepad.exe', path: 'C:/Windows/notepad.exe' }
    } as any).mockReturnValueOnce({
      title: 'Other Window', id: 5678, owner: { name: 'other.exe', path: 'C:/Windows/other.exe' }
    } as any);

    try {
      const injector = new RealInjector();
      const target = injector.captureTarget();
      const result = await injector.removeText('hello', target);
      expect(result).toBe(false);
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('RealInjector.removeText sends backspaces and never touches the clipboard', async () => {
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Notepad', id: 1234, owner: { name: 'notepad.exe', path: 'C:/Windows/notepad.exe' }
    } as any);

    let currentClipboard = 'user-sentinel';
    (global as any).__mockReadText = () => currentClipboard;
    (global as any).__mockWriteText = (text: string) => { currentClipboard = text; };

    // Count Backspace key taps delivered to the (test-stub) uIOhook.
    const { uIOhook: hook, UiohookKey: keys } = await import('../uiohook.js');
    const taps: number[] = [];
    const origTap = (hook as any).keyTap?.bind(hook);
    (hook as any).keyTap = (code: number) => { taps.push(code); void origTap?.(code); };

    try {
      const injector = new RealInjector();
      const target = injector.captureTarget();
      const ok = await injector.removeText('abcde', target);
      expect(ok).toBe(true);
      expect(taps).toHaveLength(5);
      expect(taps.every((c) => c === keys.Backspace)).toBe(true);
      // Clipboard untouched by deletion.
      expect(currentClipboard).toBe('user-sentinel');
    } finally {
      if (origTap) (hook as any).keyTap = origTap;
      delete (global as any).__mockReadText;
      delete (global as any).__mockWriteText;
      syncSpy.mockRestore();
    }
  });

  it('loadUiohook returns the real module in production when it loads successfully', () => {
    const fakeReal = { uIOhook: { start: vi.fn(), stop: vi.fn(), on: vi.fn(), off: vi.fn() }, UiohookKey: { Space: 57, Ctrl: 29 } };
    const loaded = loadUiohook({}, () => fakeReal);
    expect(loaded.uIOhook).toBe(fakeReal.uIOhook);
    expect(loaded.UiohookKey).toBe(fakeReal.UiohookKey);
  });
});
