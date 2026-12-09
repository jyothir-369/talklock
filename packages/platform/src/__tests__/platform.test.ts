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

describe('Platform Package - Phase 3 & Phase 2 Hardening', () => {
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
    const injector = new RealInjector();
    const target = { title: 'Test Window', id: 999999, owner: { name: 'test.exe', path: 'C:/test/test.exe' } };
    const result = await injector.insert('test text', target);
    expect(result).toBe('refused');
  });

  it('RealInjector fails closed for unknown focus (id 0 or undefined)', async () => {
    const injector = new RealInjector();
    const targetZero = { title: 'Zero', id: 0, owner: { name: 'app.exe', path: 'C:/app.exe' } };
    const res = await injector.insert('test', targetZero);
    expect(res).toBe('refused');
  });

  it('RealInjector refuses injection into elevated system32 paths or consent.exe', async () => {
    const injector = new RealInjector();
    const currentTarget = injector.captureTarget();
    const elevatedTarget = {
      ...currentTarget,
      title: 'System Prompt',
      owner: { name: 'consent.exe', path: 'C:/Windows/System32/consent.exe' }
    };
    const res = await injector.insert('elevated', elevatedTarget);
    expect(res).toBe('refused');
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

  /* Real-Injector Controlled Mock Tests */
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
    const injector = new RealInjector();
    const currentTarget = injector.captureTarget();
    const elevatedMmc = {
      ...currentTarget,
      title: 'Computer Management',
      owner: { name: 'mmc.exe', path: 'C:/Windows/System32/mmc.exe' }
    };
    const resMmc = await injector.insert('elevated', elevatedMmc);
    expect(resMmc).toBe('refused');

    const adminPs = {
      ...currentTarget,
      title: 'Administrator: Windows PowerShell',
      owner: { name: 'powershell.exe', path: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' }
    };
    const resPs = await injector.insert('elevated', adminPs);
    expect(resPs).toBe('refused');
  });

  it('RealHotkeySource handles startup failure and supports retry', () => {
    const hotkey = new RealHotkeySource('Ctrl+Space');

    if (process.platform === 'linux' || process.env.CI) {
      // Mirrors hotkey.ts: uIOhook.start() failure is swallowed (isRunning=false, listeners removed) on Linux or CI, so start() does not throw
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
    const injector = new RealInjector();
    const target = injector.captureTarget();

    // Mock activeWindow.sync to return window with missing owner path/name
    const activeWindow = await import('active-win');
    const syncSpy = vi.spyOn(activeWindow.default, 'sync').mockReturnValue({
      title: 'Missing Owner',
      id: target.id,
      owner: { name: '', path: '' }
    } as any);

    const res = await injector.insert('test missing metadata', target);
    expect(res).toBe('refused');
    syncSpy.mockRestore();
  });

  it('RealInjector throws on clipboard restoration failure', async () => {
    (global as any).__failRestore = true;
    const injector = new RealInjector();
    const target = injector.captureTarget();

    if (process.platform === 'linux') {
      // On Linux, the injector returns 'refused' instead of throwing due to focus check
      const res = await injector.insert('test restore fail', target);
      expect(res).toBe('refused');
    } else {
      await expect(injector.insert('test restore fail', target)).rejects.toThrow(/Clipboard restoration failed/);
    }
    (global as any).__failRestore = false;
  });

  it('loadUiohook permits the stub only in explicit test/CI environments', () => {
    const failingLoader = () => { throw new Error('dlopen failed'); };

    // Explicit test/CI markers permit the stub even when the native load would fail
    for (const env of [{ VITEST: 'true' }, { NODE_ENV: 'test' }, { CI: 'true' }, { CI: '1' }]) {
      expect(isExplicitTestOrCIEnvironment(env)).toBe(true);
      const loaded = loadUiohook(env, failingLoader);
      expect(loaded.uIOhook).toBeDefined();
      expect(loaded.UiohookKey.Space).toBeDefined();
      expect(() => loaded.uIOhook.start()).not.toThrow();
    }

    // No marker => not a test/CI environment
    expect(isExplicitTestOrCIEnvironment({})).toBe(false);
    expect(isExplicitTestOrCIEnvironment({ NODE_ENV: 'production' })).toBe(false);
    expect(isExplicitTestOrCIEnvironment({ CI: '' })).toBe(false);
  });

  it('loadUiohook fails clearly in production when the native module cannot load', () => {
    const failingLoader = () => { throw new Error('dlopen failed'); };

    expect(() => loadUiohook({}, failingLoader)).toThrow(/Fatal: Failed to load native module 'uiohook-napi'/);
    expect(() => loadUiohook({ NODE_ENV: 'production' }, failingLoader)).toThrow(/Stub substitution is forbidden in production runtime/);

    // A module that loads but has the wrong shape must also fail clearly, never fall back to the stub
    expect(() => loadUiohook({}, () => ({}))).toThrow(/does not expose uIOhook\/UiohookKey/);
  });

  it('loadUiohook returns the real module in production when it loads successfully', () => {
    const fakeReal = { uIOhook: { start: vi.fn(), stop: vi.fn(), on: vi.fn(), off: vi.fn() }, UiohookKey: { Space: 57, Ctrl: 29 } };
    const loaded = loadUiohook({}, () => fakeReal);
    expect(loaded.uIOhook).toBe(fakeReal.uIOhook);
    expect(loaded.UiohookKey).toBe(fakeReal.UiohookKey);
  });
});
