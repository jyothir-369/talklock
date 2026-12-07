export function checkShortcutConflict(shortcut: string): string | undefined {
  const normalized = shortcut.replace(/\s+/g, '').toLowerCase();
  if (process.platform === 'win32' && normalized === 'alt+space') {
    return 'Warning: Alt + Space conflicts with the Windows system window menu. Consider using Ctrl + Space or another shortcut.';
  }
  return undefined;
}
