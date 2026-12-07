import { HotkeySource } from '@talklock/core';
import { uIOhook, UiohookKey, UiohookKeyboardEvent } from 'uiohook-napi';

export class RealHotkeySource implements HotkeySource {
  private downCb?: () => void;
  private upCb?: (heldMs: number) => void;
  private doubleTapCb?: () => void;
  private escapeCb?: () => void;
  private isRunning = false;
  private pressStartTime = 0;
  private lastPressTime = 0;
  private targetKeycode: number;
  private targetModifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean };

  constructor(shortcut: string = 'Alt+Space') {
    if (process.platform === 'linux') {
      console.warn('Warning: Global hotkeys on Linux Wayland may not be supported by uiohook-napi.');
    }
    const parsed = this.parseShortcut(shortcut);
    this.targetKeycode = parsed.keycode;
    this.targetModifiers = parsed.modifiers;
  }

  private parseShortcut(shortcut: string): { keycode: number; modifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean } } {
    const parts = shortcut.split('+').map(p => p.trim().toLowerCase());
    let keycode: number = UiohookKey.Space;
    const modifiers: { alt?: boolean; ctrl?: boolean; shift?: boolean; meta?: boolean } = {};

    for (const part of parts) {
      if (part === 'alt') modifiers.alt = true;
      else if (part === 'ctrl' || part === 'control') modifiers.ctrl = true;
      else if (part === 'shift') modifiers.shift = true;
      else if (part === 'meta' || part === 'win' || part === 'cmd') modifiers.meta = true;
      else if (part === 'space') keycode = UiohookKey.Space;
      else if (part === 'a') keycode = UiohookKey.A;
      else if (part === 'b') keycode = UiohookKey.B;
      else if (part === 'c') keycode = UiohookKey.C;
      else if (part === 'd') keycode = UiohookKey.D;
      else if (part === 'e') keycode = UiohookKey.E;
      else if (part === 'f') keycode = UiohookKey.F;
      else if (part === 'g') keycode = UiohookKey.G;
      else if (part === 'h') keycode = UiohookKey.H;
      else if (part === 'i') keycode = UiohookKey.I;
      else if (part === 'j') keycode = UiohookKey.J;
      else if (part === 'k') keycode = UiohookKey.K;
      else if (part === 'l') keycode = UiohookKey.L;
      else if (part === 'm') keycode = UiohookKey.M;
      else if (part === 'n') keycode = UiohookKey.N;
      else if (part === 'o') keycode = UiohookKey.O;
      else if (part === 'p') keycode = UiohookKey.P;
      else if (part === 'q') keycode = UiohookKey.Q;
      else if (part === 'r') keycode = UiohookKey.R;
      else if (part === 's') keycode = UiohookKey.S;
      else if (part === 't') keycode = UiohookKey.T;
      else if (part === 'u') keycode = UiohookKey.U;
      else if (part === 'v') keycode = UiohookKey.V;
      else if (part === 'w') keycode = UiohookKey.W;
      else if (part === 'x') keycode = UiohookKey.X;
      else if (part === 'y') keycode = UiohookKey.Y;
      else if (part === 'z') keycode = UiohookKey.Z;
    }

    if (!parts.includes('alt') && !parts.includes('ctrl') && !parts.includes('shift') && !parts.includes('meta')) {
      modifiers.alt = true;
    }

    return { keycode, modifiers };
  }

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

    uIOhook.on('keydown', (e: UiohookKeyboardEvent) => {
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
          const now = Date.now();
          if (now - this.lastPressTime < 300) {
            if (this.doubleTapCb) this.doubleTapCb();
          }
          this.lastPressTime = now;
          this.pressStartTime = now;
          if (this.downCb) this.downCb();
        }
      }
    });

    uIOhook.on('keyup', (e: UiohookKeyboardEvent) => {
      if (e.keycode === this.targetKeycode) {
        const heldMs = Date.now() - this.pressStartTime;
        if (this.upCb) this.upCb(heldMs);
      }
    });

    uIOhook.start();
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    uIOhook.stop();
  }
}
