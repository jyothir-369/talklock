import { Injector, TargetWindow } from '@talklock/core';
import activeWindow from 'active-win';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import { clipboard } from 'electron';

export class RealInjector implements Injector {
  captureTarget(): TargetWindow {
    const res = activeWindow.sync();
    return {
      title: res?.title ?? 'Unknown Window',
      id: res?.id ?? 0,
    };
  }

  async insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'> {
    // Re-check focus
    const currentRes = activeWindow.sync();
    const currentId = currentRes?.id ?? 0;

    if (currentId !== target.id && target.id !== 0) {
      // Focus changed! Refuse injection.
      return 'refused';
    }

    try {
      const originalClipboard = clipboard.readText();
      clipboard.writeText(text);

      // Wait settle time
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Simulate paste (Cmd+V on macos, Ctrl+V on win/linux)
      const isMac = process.platform === 'darwin';
      const modifierKey = isMac ? UiohookKey.Meta : UiohookKey.Ctrl;

      uIOhook.keyToggle(modifierKey, 'down');
      uIOhook.keyTap(UiohookKey.V);
      uIOhook.keyToggle(modifierKey, 'up');

      // Wait for target app to read clipboard
      await new Promise((resolve) => setTimeout(resolve, 200));

      // Restore clipboard
      clipboard.writeText(originalClipboard);

      return 'pasted';
    } catch (err) {
      console.error('Injection failed:', err);
      return 'clipboard-only';
    }
  }
}
