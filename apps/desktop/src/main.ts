import { app, BrowserWindow, Tray, Menu, ipcMain } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { SessionStateMachine, validateConfig, Config } from '@talklock/core';
import { EngineSupervisor } from '@talklock/engine';
import { FakeHotkeySource, FakeInjector } from '@talklock/platform';

let mainWindow: BrowserWindow | null = null;
let debugWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let historyWindow: BrowserWindow | null = null;
let setupWindow: BrowserWindow | null = null;
let audioRendererWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

const fsm = new SessionStateMachine();
const engineSupervisor = new EngineSupervisor();
const hotkey = new FakeHotkeySource();
const injector = new FakeInjector();

let isHandsFreeActive = false;

// Data paths
function getUserDataPath() {
  return app.getPath('userData');
}

function getConfigPath() {
  return path.join(getUserDataPath(), 'config.json');
}

function getWordListPath() {
  return path.join(getUserDataPath(), 'wordlist.json');
}

function getHistoryPath() {
  return path.join(getUserDataPath(), 'history.json');
}

function loadConfig(): Config {
  try {
    if (fs.existsSync(getConfigPath())) {
      const raw = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
      const res = validateConfig(raw);
      if (res.success && res.data) {
        return res.data;
      }
    }
  } catch (err) {
    console.error('Failed to load config, using defaults', err);
  }
  return validateConfig({}).data!;
}

function saveConfig(config: Config) {
  try {
    if (!fs.existsSync(getUserDataPath())) {
      fs.mkdirSync(getUserDataPath(), { recursive: true });
    }
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf8');
    app.setLoginItemSettings({
      openAtLogin: !!(config as any).autostart,
    });
  } catch (err) {
    console.error('Failed to save config', err);
  }
}

function loadWordList(): string[] {
  try {
    if (fs.existsSync(getWordListPath())) {
      return JSON.parse(fs.readFileSync(getWordListPath(), 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load word list', err);
  }
  return ['TalkLock', 'TypeScript', 'Electron', 'SherpaONNX', 'GitHub'];
}

function saveWordList(words: string[]) {
  try {
    if (!fs.existsSync(getUserDataPath())) {
      fs.mkdirSync(getUserDataPath(), { recursive: true });
    }
    fs.writeFileSync(getWordListPath(), JSON.stringify(words, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save word list', err);
  }
}

function loadHistory(): any[] {
  try {
    if (fs.existsSync(getHistoryPath())) {
      return JSON.parse(fs.readFileSync(getHistoryPath(), 'utf8'));
    }
  } catch (err) {
    console.error('Failed to load history', err);
  }
  return [
    {
      id: '1',
      timestamp: Date.now() - 3600000,
      text: 'Hello TalkLock test dictation with TypeScript and Electron.',
      targetApp: 'VS Code',
      words: [
        { text: 'Hello', tier: 'sure' },
        { text: 'TalkLock', tier: 'sure' },
        { text: 'test', tier: 'sure' },
        { text: 'dictation', tier: 'sure' },
        { text: 'with', tier: 'sure' },
        { text: 'TypeScript', tier: 'sure' },
        { text: 'and', tier: 'sure' },
        { text: 'Electron.', tier: 'unsure', conf: 0.5 },
      ]
    }
  ];
}

function saveHistory(history: any[]) {
  try {
    if (!fs.existsSync(getUserDataPath())) {
      fs.mkdirSync(getUserDataPath(), { recursive: true });
    }
    fs.writeFileSync(getHistoryPath(), JSON.stringify(history, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save history', err);
  }
}

function createWindows() {
  mainWindow = new BrowserWindow({
    width: 260,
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
    show: false,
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

  const config = loadConfig();
  if (!fs.existsSync(getConfigPath())) {
    openSetupWindow();
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 550,
    height: 650,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

function openHistoryWindow() {
  if (historyWindow && !historyWindow.isDestroyed()) {
    historyWindow.focus();
    return;
  }
  historyWindow = new BrowserWindow({
    width: 600,
    height: 500,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  historyWindow.loadFile(path.join(__dirname, 'history.html'));
}

function openSetupWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.focus();
    return;
  }
  setupWindow = new BrowserWindow({
    width: 550,
    height: 500,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  setupWindow.loadFile(path.join(__dirname, 'setup.html'));
}

function updateTrayMenu() {
  const contextMenu = Menu.buildFromTemplate([
    { label: `Status: ${fsm.getState()}${isHandsFreeActive ? ' [HF]' : ''}`, enabled: false },
    { type: 'separator' },
    {
      label: isHandsFreeActive ? 'Stop Hands-Free' : 'Start Hands-Free',
      click: () => {
        isHandsFreeActive = !isHandsFreeActive;
        mainWindow?.webContents.send('hands-free-toggle', isHandsFreeActive);
        updateTrayMenu();
      }
    },
    { label: 'Open Settings...', click: () => openSettingsWindow() },
    { label: 'Open History & Corrections...', click: () => openHistoryWindow() },
    { type: 'separator' },
    { label: 'Quit TalkLock', click: () => app.quit() },
  ]);
  tray?.setContextMenu(contextMenu);
  tray?.setToolTip(`TalkLock (${fsm.getState()})`);
}

app.whenReady().then(() => {
  createWindows();

  tray = new Tray(path.join(__dirname, '../../apps/desktop/src/assets/icon.png').replace('dist/../../', '')); // fallback or empty tray icon
  updateTrayMenu();

  engineSupervisor.start();
  engineSupervisor.on('message', (msg) => {
    if (msg.event === 'partial' || msg.event === 'final') {
      mainWindow?.webContents.send('engine-hypothesis', msg.hypothesis);
      debugWindow?.webContents.send('engine-hypothesis', msg.hypothesis);

      if (msg.event === 'final' && msg.hypothesis && msg.hypothesis.words) {
        const text = msg.hypothesis.words.map((w: any) => w.text).join(' ');
        const history = loadHistory();
        history.push({
          id: Date.now().toString(),
          timestamp: Date.now(),
          text,
          targetApp: 'Active Window',
          words: msg.hypothesis.words
        });
        saveHistory(history);
      }
    }
  });

  engineSupervisor.on('crash', (info) => {
    console.warn('Engine process crashed, supervisor restarting...', info);
  });

  ipcMain.on('audio-frame', (event, frame) => {
    engineSupervisor.send({ action: 'push', frame });
  });

  ipcMain.handle('get-config', () => loadConfig());

  ipcMain.handle('save-config', (event, newConfig) => {
    const res = validateConfig(newConfig);
    if (res.success && res.data) {
      saveConfig(res.data);
      return { success: true };
    }
    return { success: false, error: res.error };
  });

  ipcMain.handle('get-wordlist', () => loadWordList());
  ipcMain.handle('save-wordlist', (event, words) => {
    saveWordList(words);
    return { success: true };
  });

  ipcMain.handle('add-word-to-list', (event, word) => {
    const words = loadWordList();
    if (!words.includes(word)) {
      words.push(word);
      saveWordList(words);
    }
    return { success: true };
  });

  ipcMain.handle('get-history', () => loadHistory());

  ipcMain.handle('delete-local-data', () => {
    try {
      if (fs.existsSync(getConfigPath())) fs.unlinkSync(getConfigPath());
      if (fs.existsSync(getWordListPath())) fs.unlinkSync(getWordListPath());
      if (fs.existsSync(getHistoryPath())) fs.unlinkSync(getHistoryPath());
    } catch (err) {
      console.error('Failed to delete local data', err);
    }
    return { success: true };
  });

  ipcMain.on('finish-setup', () => {
    setupWindow?.close();
    saveConfig(loadConfig()); // saves defaults and login item
  });

  // Simulation timer for testing pill state updates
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
    updateTrayMenu();
  }, 3000);
});

app.on('window-all-closed', () => {
  engineSupervisor.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
