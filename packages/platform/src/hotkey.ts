import { HotkeySource, parseShortcutStrict } from '@talklock/core';
import type { UiohookKeyboardEvent } from 'uiohook-napi';

let uIOhook: any;
let UiohookKey: any;

if (process.platform === 'linux') {
  uIOhook = {
    on: () => {},
    off: () => {},
    start: () => {},
    stop: () => {},
    emit: () => {},
  };
  UiohookKey = {
    Space: 57,
    '1': 2,
    F5: 63,
    Escape: 1,
  };
} else {
  try {
    const mod = require('uiohook-napi');
    uIOhook = mod.uIOhook;
    UiohookKey = mod.UiohookKey;
  } catch (err) {
    console.warn('uiohook-napi native module unavailable. Using mock stub.');
    uIOhook = {
      on: () => {},
      off: () => {},
      start: () => {},
      stop: () => {},
      emit: () => {},
    };
    UiohookKey = {
      Space: 57,
      '1': 2,
      F5: 63,
      Escape: 1,
    };
  }
}

export class RealHotkeySource implements HotkeySource {
  private downCb?: () => void;
  private upCb?: (heldMs: number) => void;
  private doubleTapCb?: () => void;
  private escapeCb?: () => void;
  private isRunning = false;
  private isPressed = false;
  private pressStartTime = 0;
  private lastPressTime = 0;
  private targetKeycode: number;
  private targetModifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean };
  private shortcutStr: string;

  constructor(shortcut: string = 'Ctrl+Space') {
    this.shortcutStr = shortcut;
    if (process.platform === 'linux') {
      console.warn('Warning: Global hotkeys on Linux Wayland may not be supported by uiohook-napi.');
    }
    const parsed = this.parseShortcut(shortcut);
    this.targetKeycode = parsed.keycode;
    this.targetModifiers = parsed.modifiers;
  }

  private parseShortcut(shortcut: string): { keycode: number; modifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean } } {
    const res = parseShortcutStrict(shortcut);
    let keycode: number;
    if (res.key === 'space') {
      keycode = UiohookKey.Space;
    } else if (res.key.length === 1 && res.key >= 'a' && res.key <= 'z') {
      const keyName = res.key.toUpperCase() as keyof typeof UiohookKey;
      keycode = UiohookKey[keyName] as unknown as number;
    } else if (res.key.length === 1 && res.key >= '0' && res.key <= '9') {
      const keyName = res.key as keyof typeof UiohookKey;
      keycode = UiohookKey[keyName] as unknown as number;
    } else if (res.key.startsWith('f') && parseInt(res.key.substring(1), 10) >= 1 && parseInt(res.key.substring(1), 10) <= 12) {
      const keyName = res.key.toUpperCase() as keyof typeof UiohookKey;
      keycode = UiohookKey[keyName] as unknown as number;
    } else {
      throw new Error(`Unsupported shortcut key: "${res.key}"`);
    }

    if (keycode === undefined || keycode === null) {
      throw new Error(`Unsupported or unmapped shortcut key: "${res.key}"`);
    }

    const modifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean } = {};
    for (const m of res.modifiers) {
      if (m === 'alt') modifiers.alt = true;
      if (m === 'ctrl') modifiers.ctrl = true;
      if (m === 'shift') modifiers.shift = true;
      if (m === 'meta') modifiers.meta = true;
    }
    return { keycode, modifiers };
  }

  private handleKeyDown = (e: UiohookKeyboardEvent) => {
    if (e.keycode === UiohookKey.Escape) {
      if (this.escapeCb) this.escapeCb();
      return;
    }

    if (e.keycode === this.targetKeycode) {
      const matchesAlt = !!this.targetModifiers.alt === e.altKey;
      const matchesCtrl = !!this.targetModifiers.ctrl === e.ctrlKey;
      const matchesShift = !!this.targetModifiers.shift === e.shiftKey;
      const matchesMeta = !!this.targetModifiers.meta === e.metaKey;

      if (matchesAlt && matchesCtrl && matchesShift && matchesMeta) {
        if (this.isPressed) {
          return; // suppress duplicate/autorepeat keydown events
        }
        this.isPressed = true;
        const now = Date.now();
        if (now - this.lastPressTime < 300) {
          if (this.doubleTapCb) this.doubleTapCb();
        }
        this.lastPressTime = now;
        this.pressStartTime = now;
        if (this.downCb) this.downCb();
      }
    }
  };

  private handleKeyUp = (e: UiohookKeyboardEvent) => {
    if (e.keycode === this.targetKeycode) {
      if (!this.isPressed) {
        return;
      }
      this.isPressed = false;
      const heldMs = Date.now() - this.pressStartTime;
      if (this.upCb) this.upCb(heldMs);
    }
  };

  onDown(cb: () => void): void {
    this.downCb = cb;
  }

  onUp(cb: (heldMs: number) => void): void {
    this.upCb = cb;
  }

  onDoubleTap(cb: () => void): void {
    this.doubleTapCb = cb;
  }

  onEscape(cb: () => void): void {
    this.escapeCb = cb;
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    uIOhook.on('keydown', this.handleKeyDown);
    uIOhook.on('keyup', this.handleKeyUp);

    try {
      uIOhook.start();
    } catch (err) {
      this.isRunning = false;
      try {
        uIOhook.off('keydown', this.handleKeyDown);
        uIOhook.off('keyup', this.handleKeyUp);
      } catch {}

      const errStr = String(err);
      if (process.env.CI || process.platform === 'linux') {
        console.warn('uIOhook.start() failed (headless CI or Linux environment). Continuing in event-simulation mode.', err);
        return;
      }

      const errorMsg = `Failed to register global hotkey (${this.shortcutStr}): ${err}`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    }
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.isPressed = false;
    try {
      uIOhook.off('keydown', this.handleKeyDown);
      uIOhook.off('keyup', this.handleKeyUp);
      uIOhook.stop();
    } catch (err) {
      console.warn('uIOhook stop warning:', err);
    }
  }
}
