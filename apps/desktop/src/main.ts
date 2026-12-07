import { app, BrowserWindow, Tray, Menu, ipcMain } from 'electron';
import * as path from 'path';
import { SessionStateMachine } from '@talklock/core';
import { FakeRecognizer } from '@talklock/engine';
import { FakeHotkeySource, FakeInjector } from '@talklock/platform';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
const fsm = new SessionStateMachine();
const recognizer = new FakeRecognizer();
const hotkey = new FakeHotkeySource();
const injector = new FakeInjector();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 220,
    height: 48,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  mainWindow.setFocusable(false);
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.showInactive();
}

app.whenReady().then(() => {
  createWindow();

  // Create tray icon placeholder
  // tray = new Tray(path.join(__dirname, '../assets/icon.png'));
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Status: IDLE', enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  // tray?.setContextMenu(contextMenu);

  // Simulate fake pipeline transitions for verification
  setInterval(() => {
    const current = fsm.getState();
    if (current === 'IDLE') {
      fsm.transition({ type: 'KEY_DOWN' });
    } else if (current === 'ARMED') {
      fsm.transition({ type: 'KEY_UP', heldMs: 500 });
    } else if (current === 'LISTENING') {
      fsm.transition({ type: 'SPEECH_END' });
    } else if (current === 'FLUSH') {
      fsm.transition({ type: 'KEY_DOWN' }); // or back to IDLE
    }
    const newState = fsm.getState();
    mainWindow?.webContents.send('state-update', newState);
  }, 3000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
