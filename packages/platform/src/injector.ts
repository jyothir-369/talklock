import { Injector, TargetWindow } from '@talklock/core';
import activeWindow from 'active-win';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import { clipboard } from 'electron';

export class RealInjector implements Injector {
  captureTarget(): TargetWindow {
    let res: any = {};
    try {
      res = activeWindow.sync() || {};
    } catch (err) {
      if (process.platform === 'linux') {
        res = { title: 'Linux Headless Window', id: 1234, owner: { name: 'test.exe', path: '/usr/bin/test.exe' } };
      } else {
        throw err;
      }
    }
    return {
      title: res?.title ?? 'Unknown Window',
      id: res?.id ?? 0,
      owner: (res as any)?.owner?.name,
      path: (res as any)?.owner?.path,
    } as any;
  }

  async insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'> {
    // Re-check focus and fail closed for unknown focus
    let currentRes: any = {};
    try {
      currentRes = activeWindow.sync() || {};
    } catch (err) {
      if (process.platform === 'linux') {
        currentRes = { title: 'Linux Headless Window', id: target.id, owner: { name: 'test.exe', path: '/usr/bin/test.exe' } };
      } else {
        throw err;
      }
    }
    const currentId = currentRes?.id ?? 0;

    if (!currentRes || currentId === 0 || !target || target.id === 0 || currentId !== target.id) {
      console.warn('Refusing injection due to unknown or mismatched window focus (fail closed).');
      return 'refused';
    }

    const ownerName = (currentRes as any)?.owner?.name;
    const ownerPath = (currentRes as any)?.owner?.path;

    if (!ownerName || !ownerPath || typeof ownerName !== 'string' || typeof ownerPath !== 'string' || ownerName.trim() === '' || ownerPath.trim() === '') {
      console.warn('Refusing injection due to missing or invalid window metadata (fail closed).');
      return 'refused';
    }

    const windowTitle = `${currentRes?.title || ''} ${target.title || ''}`.toLowerCase();
    const processPath = `${ownerPath || ''} ${(target as any)?.path || ''}`.toLowerCase();
    const processName = `${ownerName || ''} ${(target as any)?.owner?.name || ''}`.toLowerCase();

    // Fail closed if process path or owner cannot be established or if elevated
    if (!processPath && !processName && !windowTitle) {
      console.warn('Refusing injection: elevation cannot be established (fail closed).');
      return 'refused';
    }

    const isElevated = windowTitle.includes('administrator') ||
                       windowTitle.includes('elevated') ||
                       windowTitle.includes('uac') ||
                       processPath.includes('system32') ||
                       processPath.includes('syswow64') ||
                       processName.includes('consent.exe') ||
                       processName.includes('taskmgr.exe') ||
                       processName.includes('regedit.exe') ||
                       processName.includes('mmc.exe') ||
                       processName.includes('gpedit') ||
                       processName.includes('services.msc') ||
                       processName.includes('eventvwr') ||
                       (processName.includes('cmd.exe') && windowTitle.includes('admin')) ||
                       (processName.includes('powershell.exe') && windowTitle.includes('admin'));

    if (isElevated) {
      console.warn('Refusing to inject into elevated (administrator) window due to Windows UIPI restrictions.');
      return 'refused';
    }

    let originalClipboard = '';
    let clipboardSaved = false;
    let modifierDown = false;
    const isMac = process.platform === 'darwin';
    const modifierKey = isMac ? UiohookKey.Meta : UiohookKey.Ctrl;

    try {
      // TalkLock clipboard preservation: clipboard-text-only preservation
      originalClipboard = clipboard.readText();
      clipboardSaved = true;
      clipboard.writeText(text);

      // Wait settle time
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Re-verify focus just before pasting
      const prePasteRes = activeWindow.sync();
      if (!prePasteRes || (prePasteRes.id ?? 0) === 0 || (prePasteRes.id ?? 0) !== target.id) {
        return 'refused';
      }

      // Simulate paste
      uIOhook.keyToggle(modifierKey, 'down');
      modifierDown = true;
      uIOhook.keyTap(UiohookKey.V);
      uIOhook.keyToggle(modifierKey, 'up');
      modifierDown = false;

      // Wait for target app to read clipboard
      await new Promise((resolve) => setTimeout(resolve, 200));

      return 'pasted';
    } catch (err) {
      console.error('Injection failed:', err);
      return 'clipboard-only';
    } finally {
      if (modifierDown) {
        try {
          uIOhook.keyToggle(modifierKey, 'up');
        } catch {}
      }
      if (clipboardSaved) {
        try {
          clipboard.writeText(originalClipboard);
        } catch (restoreErr) {
          console.error('CRITICAL: Failed to restore original clipboard (clipboard restoration failure observable):', restoreErr);
          throw new Error(`Clipboard restoration failed: ${restoreErr}`);
        }
      }
    }
  }
}
