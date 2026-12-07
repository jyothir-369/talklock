import { app, BrowserWindow, Tray, Menu, ipcMain } from 'electron';
import * as path from 'path';
import { SessionStateMachine } from '@talklock/core';
import { EngineSupervisor } from '@talklock/engine';
import { FakeHotkeySource, FakeInjector } from '@talklock/platform';

let mainWindow: BrowserWindow | null = null;
let debugWindow: BrowserWindow | null = null;
let audioRendererWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

const fsm = new SessionStateMachine();
const engineSupervisor = new EngineSupervisor();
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

  debugWindow = new BrowserWindow({
    width: 500,
    height: 400,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  debugWindow.loadFile(path.join(__dirname, 'debug.html'));

  audioRendererWindow = new BrowserWindow({
    width: 100,
    height: 100,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  audioRendererWindow.loadFile(path.join(__dirname, 'audio-renderer.html'));
}

app.whenReady().then(() => {
  createWindow();

  engineSupervisor.start();
  engineSupervisor.on('message', (msg) => {
    if (msg.event === 'partial' || msg.event === 'final') {
      mainWindow?.webContents.send('engine-hypothesis', msg.hypothesis);
      debugWindow?.webContents.send('engine-hypothesis', msg.hypothesis);
    }
  });

  engineSupervisor.on('crash', (info) => {
    console.warn('Engine process crashed, supervisor restarting...', info);
  });

  ipcMain.on('audio-frame', (event, frame) => {
    engineSupervisor.send({ action: 'push', frame });
  });

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Status: IDLE', enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);

  setInterval(() => {
    const current = fsm.getState();
    if (current === 'IDLE') {
      fsm.transition({ type: 'KEY_DOWN' });
      engineSupervisor.send({ action: 'start' });
    } else if (current === 'ARMED') {
      fsm.transition({ type: 'KEY_UP', heldMs: 500 });
    } else if (current === 'LISTENING') {
      fsm.transition({ type: 'SPEECH_END' });
      engineSupervisor.send({ action: 'stop' });
    } else if (current === 'FLUSH') {
      fsm.transition({ type: 'KEY_DOWN' });
    }
    const newState = fsm.getState();
    mainWindow?.webContents.send('state-update', newState);
  }, 3000);
});

app.on('window-all-closed', () => {
  engineSupervisor.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
