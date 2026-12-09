import { app, BrowserWindow, Tray, Menu, ipcMain, session, dialog } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { z } from 'zod';
import { SessionStateMachine, validateConfig, Config, handleMicrophoneStopped, executeMicrophoneStoppedHandler } from '@talklock/core';
import { EngineSupervisor } from '@talklock/engine';
import { RealHotkeySource, RealInjector, checkShortcutConflict } from '@talklock/platform';

let mainWindow: BrowserWindow | null = null;
let debugWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let historyWindow: BrowserWindow | null = null;
let setupWindow: BrowserWindow | null = null;
let audioRendererWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

const fsm = new SessionStateMachine();
const engineSupervisor = new EngineSupervisor();
let hotkey: RealHotkeySource;
const injector = new RealInjector();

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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  debugWindow.loadFile(path.join(__dirname, 'debug.html'));

  audioRendererWindow = new BrowserWindow({
    width: 100,
    height: 100,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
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
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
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
  // Security Gates: restrict permissions to audioCapture/media only for audioRendererWindow
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media' || (permission as string) === 'audioCapture') {
      if (audioRendererWindow && webContents.id === audioRendererWindow.webContents.id) {
        callback(true);
      } else {
        console.warn('Refusing microphone permission request from unauthorized webContents ID:', webContents.id);
        callback(false);
      }
    } else {
      callback(false);
    }
  });

  // Security Gates: block external window opening and navigation
  app.on('web-contents-created', (event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => {
      event.preventDefault();
    });
  });

  createWindows();

  const trayIconPath = path.join(__dirname, "assets", "icon.png");
  if (fs.existsSync(trayIconPath)) {
    tray = new Tray(trayIconPath);
    updateTrayMenu();
  } else {
    console.warn("TalkLock tray icon not found; continuing without tray.");
  }

  engineSupervisor.start();
  let bufferedHypotheses: any[] = [];
  let isEngineReady = false;
  let engineStartupError: string | null = null;
  let sessionCancelled = false;
  let currentSessionId = 0;
  let activeSessionId: number | null = null;
  let isSessionActive = false;

  engineSupervisor.on('message', async (msg: any) => {
    if (msg.event === 'ready') {
      isEngineReady = true;
      engineStartupError = null;
      console.log('[Main] Engine worker ready event received.');
    } else if (msg.event === 'error') {
      engineStartupError = msg.error;
      isEngineReady = false;
      console.error('[Main] Engine worker startup error:', msg.error);
    } else if (msg.event === 'partial' || msg.event === 'final') {
      if (activeSessionId === null || msg.sessionId === undefined || msg.sessionId !== activeSessionId) {
        return;
      }
      mainWindow?.webContents.send('engine-hypothesis', msg.hypothesis);
      debugWindow?.webContents.send('engine-hypothesis', msg.hypothesis);

      if (msg.event === 'final' && msg.hypothesis && msg.hypothesis.words) {
        bufferedHypotheses.push(msg.hypothesis);
      }
    }
  });

  engineSupervisor.on('crash', (info: any) => {
    console.warn('Engine process crashed, supervisor restarting...', info);
  });

  const AudioFrameSchema = z.object({
    sessionId: z.number().int(),
    samples: z.array(z.number()),
    sampleRate: z.number().int(),
    tMs: z.number(),
  });
  const WordListSchema = z.array(z.string());
  const WordSchema = z.string().min(1);

  ipcMain.on('audio-frame', (event, payload) => {
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : undefined;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      return;
    }
    const parseRes = AudioFrameSchema.safeParse(payload);
    if (!parseRes.success) {
      console.error('Invalid audio-frame payload received:', parseRes.error);
      return;
    }
    engineSupervisor.send({ action: 'push', sessionId: activeSessionId, frame: parseRes.data });
  });

  let isAudioRendererReady = false;
  let isMicrophoneReady = false;

  ipcMain.on('audio-renderer-ready', () => {
    if (!isAudioRendererReady) {
      isAudioRendererReady = true;
      console.log('Audio renderer readiness confirmed via IPC. Registering hotkey.');
      const initialConfig = loadConfig();
      registerHotkey(initialConfig.shortcut);
    }
  });

  ipcMain.on('microphone-ready', (_, payload) => {
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      console.warn('Rejecting missing or stale microphone-ready session ID:', sid);
      return;
    }
    isMicrophoneReady = true;
    console.log('Microphone capture ready and active (handshake confirmed). Starting engine session.');
    engineSupervisor.send({ action: 'start', sessionId: activeSessionId });
  });

  ipcMain.on('microphone-stopped', async (_, payload) => {
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      console.warn('Rejecting missing or stale microphone-stopped session ID:', sid);
      return;
    }
    isMicrophoneReady = false;

    const waitForStopAck = async () => {
      let stopAck = false;
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          engineSupervisor.removeListener('message', messageHandler);
          resolve();
        }, 1500);
        const messageHandler = (msg: any) => {
          if (msg && msg.event === 'stop-complete' && msg.sessionId === activeSessionId) {
            clearTimeout(timeout);
            engineSupervisor.removeListener('message', messageHandler);
            stopAck = msg.success !== false;
            resolve();
          }
        };
        engineSupervisor.on('message', messageHandler);
      });
      return stopAck;
    };

    const result = await executeMicrophoneStoppedHandler(
      payload,
      activeSessionId,
      engineSupervisor,
      waitForStopAck,
      {
        sessionCancelled,
        bufferedHypotheses,
        injector,
        target: activeTarget,
        loadHistory,
        saveHistory,
      }
    );

    if (result.workerRecovered) {
      console.error('Microphone stop timeout, failed acknowledgement, or flush failed. Retaining session lock and safely recovering worker...');
      isEngineReady = false;
      engineStartupError = 'Microphone stop timeout / uncertain state recovery required';
      dialog.showErrorBox('TalkLock Error', 'Microphone stop timed out or failed. Worker is recovering. Session lock retained.');
      return; // Never clear state while status is uncertain
    }

    if (result.sessionCleared) {
      activeSessionId = null;
      isSessionActive = false;
      sessionCancelled = false;
      bufferedHypotheses = [];
      isMicrophoneReady = false;
      isHandsFreeActive = false;
      while (fsm.getState() !== 'IDLE') {
        try {
          fsm.transition({ type: 'ESCAPE' });
        } catch {
          break;
        }
      }
      const newState = fsm.getState();
      mainWindow?.webContents.send('state-update', newState);
      updateTrayMenu();
    }
  });

  ipcMain.on('microphone-error', async (_, payload) => {
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      console.warn('Rejecting missing or stale microphone-error session ID:', sid);
      return;
    }
    const msg = typeof payload === 'object' && payload !== null ? (payload as any).error || JSON.stringify(payload) : payload;
    console.error('Microphone error from renderer:', msg);

    let stopSuccess = false;
    const stopCompletePromise = new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        engineSupervisor.removeListener('message', handler);
        resolve();
      }, 1500);
      const handler = (m: any) => {
        if (m && m.event === 'stop-complete' && m.sessionId === activeSessionId) {
          clearTimeout(timeout);
          engineSupervisor.removeListener('message', handler);
          stopSuccess = m.success !== false;
          resolve();
        }
      };
      engineSupervisor.on('message', handler);
    });

    engineSupervisor.send({ action: 'stop', sessionId: activeSessionId });
    await stopCompletePromise;
    console.log('Microphone error cleanup stop-complete acknowledgement received. Success:', stopSuccess);

    if (!stopSuccess) {
      console.error('Microphone error stop timeout or unsuccessful acknowledgement. Retaining session state and safely recovering worker...');
      engineSupervisor.stop();
      engineSupervisor.start();
      isEngineReady = false;
      engineStartupError = 'Microphone error stop timeout / recovery required';
      dialog.showErrorBox('TalkLock Error', `Microphone error stop timed out or failed. Worker is recovering. Please wait.`);
      return;
    }

    activeSessionId = null;
    isSessionActive = false;
    sessionCancelled = false;
    bufferedHypotheses = [];
    isMicrophoneReady = false;
    isHandsFreeActive = false;
    while (fsm.getState() !== 'IDLE') {
      try {
        fsm.transition({ type: 'ESCAPE' });
      } catch {
        break;
      }
    }
    const newState = fsm.getState();
    mainWindow?.webContents.send('state-update', newState);
    updateTrayMenu();
    mainWindow?.webContents.send('hands-free-toggle', false);
    dialog.showErrorBox('TalkLock Microphone Error', `Could not access microphone: ${msg}`);
  });

  ipcMain.handle('get-config', () => loadConfig());

  ipcMain.handle('save-config', (event, newConfig) => {
    const res = validateConfig(newConfig);
    if (res.success && res.data) {
      const conflictWarning = checkShortcutConflict(res.data.shortcut);
      if (conflictWarning) {
        console.warn(conflictWarning);
      }
      const oldConfig = loadConfig();
      saveConfig(res.data);
      if (oldConfig.shortcut !== res.data.shortcut) {
        registerHotkey(res.data.shortcut);
      }
      return { success: true, warning: conflictWarning };
    }
    return { success: false, error: res.error };
  });

  ipcMain.handle('get-wordlist', () => loadWordList());
  ipcMain.handle('save-wordlist', (event, words) => {
    const parseRes = WordListSchema.safeParse(words);
    if (!parseRes.success) {
      return { success: false, error: parseRes.error.message };
    }
    saveWordList(parseRes.data);
    return { success: true };
  });

  ipcMain.handle('add-word-to-list', (event, word) => {
    const parseRes = WordSchema.safeParse(word);
    if (!parseRes.success) {
      return { success: false, error: parseRes.error.message };
    }
    const words = loadWordList();
    if (!words.includes(parseRes.data)) {
      words.push(parseRes.data);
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

  let activeTarget: any = null;

  function registerHotkey(shortcut: string) {
    if (hotkey) {
      hotkey.stop();
    }
    hotkey = new RealHotkeySource(shortcut);

    hotkey.onDown(() => {
      try {
        if (!isEngineReady) {
          console.warn('Cannot start capture: Engine worker is not ready.');
          if (engineStartupError) {
            dialog.showErrorBox('TalkLock Engine Error', `Engine failed to start: ${engineStartupError}`);
          } else {
            dialog.showErrorBox('TalkLock Engine Error', 'Engine worker is still initializing. Please wait a moment.');
          }
          return;
        }
        const current = fsm.getState();
        if (current === 'IDLE' && !isSessionActive && activeSessionId === null) {
          sessionCancelled = false;
          fsm.transition({ type: 'KEY_DOWN' });
          activeTarget = injector.captureTarget();
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();

          currentSessionId++;
          activeSessionId = currentSessionId;
          isSessionActive = true;
          audioRendererWindow?.webContents.send('start-capture', activeSessionId);
          // Engine start is readiness-gated upon 'microphone-ready' IPC handshake
        } else if (current === 'LISTENING' && isHandsFreeActive) {
          isHandsFreeActive = false;
          fsm.transition({ type: 'KEY_DOWN' });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', false);

          audioRendererWindow?.webContents.send('stop-capture', activeSessionId);
        }
      } catch (err) {
        console.error('Error on hotkey down:', err);
      }
    });

    hotkey.onUp((heldMs) => {
      try {
        const current = fsm.getState();
        if (current === 'LISTENING' && !isHandsFreeActive) {
          fsm.transition({ type: 'KEY_UP', heldMs });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();

          audioRendererWindow?.webContents.send('stop-capture', activeSessionId);
        }
      } catch (err) {
        console.error('Error on hotkey up:', err);
      }
    });

    hotkey.onDoubleTap(() => {
      try {
        const current = fsm.getState();
        if (current === 'IDLE' && !isSessionActive && activeSessionId === null) {
          sessionCancelled = false;
          fsm.transition({ type: 'DOUBLE_TAP' });
          activeTarget = injector.captureTarget();
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', true);

          currentSessionId++;
          activeSessionId = currentSessionId;
          isSessionActive = true;
          audioRendererWindow?.webContents.send('start-capture', activeSessionId);
          // Engine start is readiness-gated upon 'microphone-ready' IPC handshake
        }
      } catch (err) {
        console.error('Error on double tap:', err);
      }
    });

    hotkey.onEscape(() => {
      try {
        sessionCancelled = true;
        bufferedHypotheses = [];
        const current = fsm.getState();
        if (current === 'LISTENING' || current === 'ARMED' || current === 'LOCKED') {
          fsm.transition({ type: 'ESCAPE' });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', false);

          audioRendererWindow?.webContents.send('stop-capture', activeSessionId);

          try {
            fsm.transition({ type: 'ESCAPE' });
          } catch {}
        }
      } catch (err) {
        console.error('Error on escape:', err);
      }
    });

    try {
      hotkey.start();
    } catch (err) {
      console.error('Failed to register global hotkey:', err);
      dialog.showErrorBox('TalkLock Hotkey Error', `Failed to register hotkey "${shortcut}": ${err}`);
    }
  }

});

app.on('window-all-closed', () => {
  engineSupervisor.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
