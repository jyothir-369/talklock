import { app, BrowserWindow, Tray, Menu, ipcMain, session, dialog } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { z } from 'zod';
import { SessionStateMachine, validateConfig, Config, handleMicrophoneStopped, executeMicrophoneStoppedHandler, handleMicrophoneReady, handleEngineFailure, validateAudioFrame, canProcessMicrophoneReady, canStartSession, validateRendererCleanup, handleEngineErrorRecoveryWithTimeout, coordinateSessionCleanup, handleMicrophoneFrameDiagnostics, MicrophoneFrameDiagnostics, TextPipeline, StreamingInsertionManager, ScratchThatManager, LatencyTracker, MAX_STARTUP_BUFFER, MAX_PUSH_BUFFER, canAddToStartupBuffer, canAddToPushBuffer, sortBufferedFramesBySeq, computeBoundedAckTimeoutMs } from '@talklock/core';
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

/**
 * Minimal tray/hands-free bridge. `updateTrayMenu` is called from session
 * code defined below inside `app.whenReady`; the mutable session state it
 * needs (active target, cleanup entry point) is registered there so this
 * top-level function never references not-yet-declared locals (the previous
 * file declared `activeTarget`/`executeAuthoritativeSessionCleanup` with
 * `let`/`const` AFTER this function, which would have been a TDZ/runtime
 * error in the tray click handler).
 */
interface HandsFreeTrayHooks {
  isSessionActive: () => boolean;
  getActiveSessionId: () => number | null;
  isCleaningUp: () => boolean;
  isRecoveryInProgress: () => boolean;
  /** Start a latched hands-free session (owns id increment, target capture, capture start). */
  startHandsFree: () => void;
  /** Stop the latched session via authoritative cleanup. */
  stopHandsFree: () => void;
}

let handsFreeTrayHooks: HandsFreeTrayHooks | null = null;

function setHandsFreeTrayHooks(hooks: HandsFreeTrayHooks): void {
  handsFreeTrayHooks = hooks;
}

function updateTrayMenu() {
  const contextMenu = Menu.buildFromTemplate([
    { label: `Status: ${fsm.getState()}${isHandsFreeActive ? ' [HF]' : ''}`, enabled: false },
    { type: 'separator' },
    {
      label: isHandsFreeActive ? 'Stop Hands-Free' : 'Start Hands-Free',
      click: () => {
        const hooks = handsFreeTrayHooks;
        if (!hooks) {
          console.warn('[Main] Hands-free tray hooks not registered yet; ignoring tray toggle.');
          return;
        }
        if (isHandsFreeActive) {
          // Stop: end the latched session properly (cleanup + final tail).
          hooks.stopHandsFree();
          return;
        }
        // Start: latch via the FSM exactly like a double-tap. Previously the
        // tray only flipped a boolean without starting capture, so
        // "Start Hands-Free" never actually listened.
        if (canStartSession(fsm.getState(), hooks.isSessionActive(), hooks.getActiveSessionId(), hooks.isCleaningUp(), hooks.isRecoveryInProgress())) {
          try {
            fsm.transition({ type: 'DOUBLE_TAP' });
          } catch {
            return;
          }
          isHandsFreeActive = true;
          hooks.startHandsFree();
          mainWindow?.webContents.send('state-update', fsm.getState());
          mainWindow?.webContents.send('hands-free-toggle', true);
          updateTrayMenu();
        }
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
  let isCleaningUp = false;
  let isRecoveryInProgress = false;
  let isEngineStopAcknowledged = false;
  let workerStartedSessionId: number | null = null;
  // Last SINGLE inference time (ms), refreshed from worker diagnostics.
  // Used only to size the bounded stop-ack timeout; never cumulative totals
  // (which grow without bound). 0 until first inference/diagnostics arrive
  // (timeout then falls back to the 2 s floor).
  let recognizerLastInferenceMs = 0;
  // Audio duration (ms) actually delivered to the engine this session:
  // counted on push (frame-ack path + startup-buffer flush), NOT derived
  // from frames still pending at stop time (normally empty by then).
  let sessionAudioDurationMs = 0;
  // True once the current session's FINAL tail insertion has happened
  // (exactly-once). Phase 3 stable batches inserted mid-session are tracked
  // separately by the streaming manager and never re-inserted.
  let sessionInserted = false;

  // ---- Phase 3 (Live Flow) state -------------------------------------------
  // Live streaming manager (stable-word batches + scratch records). Created
  // fresh per session in beginLiveSession() so no state leaks across sessions.
  const phase3Config = loadConfig();
  const latencyTracker = new LatencyTracker(phase3Config.latencyGateMinUtterances ?? 30);
  let streamingManager: StreamingInsertionManager | null = null;
  let sessionLatency: { t0: number; t1?: number; t2?: number; t3?: number; t4?: number } | null = null;
  // Text already inserted live this session (for incremental history).
  let liveInsertedText = '';
  // Insertion serialization: batches are inserted strictly in order; a batch
  // arriving while a previous insert is in flight waits its turn. This is an
  // ordering queue, NOT a state-driving timer.
  let insertionChain: Promise<unknown> = Promise.resolve();
  // Long-pause endpointing in hands-free mode: timestamp of the last
  // hypothesis activity; checked from real events (hypotheses), never a
  // free-running timer that invents state.
  let lastHypothesisActivityMs: number | null = null;

  function beginLiveSession(): void {
    const cfg = loadConfig();
    streamingManager = new StreamingInsertionManager(
      new TextPipeline(),
      cfg.liveMinIntervalMs ?? 250,
      new ScratchThatManager(),
    );
    sessionLatency = { t0: performance.now() };
    liveInsertedText = '';
    insertionChain = Promise.resolve();
    lastHypothesisActivityMs = performance.now();
  }

  function finishLiveSession(): void {
    // Record exactly one latency sample per utterance that produced audio.
    if (sessionLatency && (sessionLatency.t1 !== undefined || sessionLatency.t4 !== undefined)) {
      latencyTracker.record({ ...sessionLatency });
    }
    streamingManager = null;
    sessionLatency = null;
    lastHypothesisActivityMs = null;
  }

  // Tray hooks are registered further below, after
  // executeAuthoritativeSessionCleanup is initialized (TDZ-safe).

  const mainDiagnostics = {
    acknowledgements: {
      startAcks: 0,
      stopAcks: 0,
      frameAcks: 0,
    },
    gaps: 0, // legacy counters, retained for shape compatibility only; frame
    // sequence gaps/duplicates are reported from the session-correlated
    // renderer snapshot below (see latestMicrophoneFrameDiagnostics), not here.
    duplicates: 0,
    timeouts: 0,
    startupBufferDrops: 0,
    pushBufferDrops: 0,
  };

  // Latest accepted renderer frame-diagnostics snapshot, correlated to a
  // session. Set only via handleMicrophoneFrameDiagnostics (validated,
  // session-correlated); cleared when a new session starts so stale values
  // from a previous session are never reported as current.
  let latestMicrophoneFrameDiagnostics: MicrophoneFrameDiagnostics | null = null;
  let latestMicrophoneIdentity: { deviceId: string | null; label: string | null; sampleRate: number } | null = null;

  /**
   * Insert one stable batch through the real injector. The injector
   * re-checks the focused window before every paste (fail-closed), so a
   * focus change mid-session can never type into the wrong window: the
   * batch is refused, dropped from live insertion, and the refuse is
   * counted (never silently retried into a different window).
   * Returns the inserted text ('' when refused/nothing to insert).
   */
  const insertStreamingBatch = async (
    segments: { text: string }[],
    capturedTarget: any,
    _isFinalTail: boolean
  ): Promise<string> => {
    const join = (prev: string, next: string) => (prev ? `${prev} ${next}` : next);
    const text = segments.map((s) => s.text).join(' ');
    if (!text.trim()) return '';
    const sid = activeSessionId;
    const run = async (): Promise<string> => {
      // Never insert into a dead/superseded session.
      if (sid === null || activeSessionId !== sid) return '';
      const target = capturedTarget || injector.captureTarget();
      if (sessionLatency && sessionLatency.t3 === undefined) {
        sessionLatency.t3 = performance.now();
      }
      const result = await injector.insert(text, target);
      if (result === 'pasted' || result === 'typed') {
        liveInsertedText = join(liveInsertedText, text);
        if (sessionLatency && sessionLatency.t4 === undefined) {
          sessionLatency.t4 = performance.now();
        }
        // Record AFTER success so "scratch that" can only target text that
        // truly reached the window.
        streamingManager?.recordInsertedBatch(segments as any, target);
        return text;
      }
      // Refused (focus changed / elevated / unknown): fail-closed, drop the
      // batch (it stays un-inserted; the final tail logic must not re-send
      // it into a different window). Counted via mainDiagnostics.
      mainDiagnostics.timeouts++;
      console.warn('[Main] Live batch insertion refused (focus/elevation):', result);
      return '';
    };
    // Serialize insertions in arrival order.
    insertionChain = insertionChain.then(run, run);
    return insertionChain as Promise<string>;
  };

  const executeAuthoritativeSessionCleanup = async (targetSid: number | null, isCrashOrError: boolean, errorMessage?: string): Promise<boolean> => {
    if (targetSid === null || targetSid === undefined) {
      return false;
    }
    if (isCleaningUp || isRecoveryInProgress) {
      console.warn('[Main] Cleanup or recovery already active, ignoring duplicate cleanup request.');
      return false;
    }
    isCleaningUp = true;
    isRecoveryInProgress = true;

    if (isCrashOrError) {
      isEngineReady = false;
      if (errorMessage) {
        engineStartupError = errorMessage;
      }
    }

    const waitForRendererAck = async (sid: number): Promise<boolean> => {
      // Register listener BEFORE sending stop request
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            mainDiagnostics.timeouts++;
            ipcMain.removeListener('audio-renderer-stopped', listener);
            resolve(false);
          }
        }, 1500);

        const listener = (event: any, payload: any) => {
          if (validateRendererCleanup(payload, sid)) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              ipcMain.removeListener('audio-renderer-stopped', listener);
              resolve(payload.success === true && payload.flushSuccess === true);
            }
          }
        };
        ipcMain.on('audio-renderer-stopped', listener);
      });
    };

    const sendStop = (sid: number) => {
      audioRendererWindow?.webContents.send('stop-capture', sid);
    };

    const executeEngineStop = async (sid: number): Promise<boolean> => {
      if (isCrashOrError) {
        return true; // On crash-specific cleanup path, do not await a stop acknowledgement from the replacement worker
      }
      let stopAck = false;
      // Bounded duration-aware timeout. The old fixed 1500 ms was sized for
      // Sherpa's synchronous flush; Whisper CPU inference (offline benchmark
      // RTF ~0.311) legitimately exceeds it. Basis = audio actually
      // delivered this session (counted on push) or the recognizer's last
      // SINGLE inference time — never pending-only frames (empty by stop
      // time on the normal path) and never cumulative totals. Fail-closed:
      // on timeout stopAck stays false and cleanup retains locks.
      const timeoutMs = computeBoundedAckTimeoutMs({
        audioDurationMs: sessionAudioDurationMs,
        lastProcessingMs: recognizerLastInferenceMs,
        floorMs: 2000,
        ceilingMs: 120000,
        slackMs: 5000,
      });
      await new Promise<void>((resolve) => {
        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            mainDiagnostics.timeouts++;
            engineSupervisor.removeListener('message', messageHandler);
            resolve();
          }
        }, timeoutMs);
        const messageHandler = (msg: any) => {
          if (msg && msg.event === 'stop-complete' && msg.sessionId === sid) {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              engineSupervisor.removeListener('message', messageHandler);
              stopAck = msg.success !== false;
              isEngineStopAcknowledged = true;
              resolve();
            }
          } else if (msg && msg.event === 'error' && msg.sessionId === sid) {
            // Error propagation: a finalize error for this session settles
            // the wait as failure NOW instead of hanging to the timeout.
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              engineSupervisor.removeListener('message', messageHandler);
              stopAck = false;
              console.error('[Main] Engine finalize error during stop:', msg.error);
              resolve();
            }
          }
        };
        engineSupervisor.on('message', messageHandler);
        // Register listener BEFORE send. If the send itself fails there is
        // no ack to wait for: settle immediately as failure (fail-closed).
        const sent = engineSupervisor.send({ action: 'stop', sessionId: sid });
        if (!sent) {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            engineSupervisor.removeListener('message', messageHandler);
            stopAck = false;
            console.error('[Main] Failed to send engine stop (supervisor not connected).');
            resolve();
          }
        }
      });
      return stopAck;
    };

    const supervisorRecovery = () => {
      isEngineReady = false;
      engineStartupError = 'Session cleanup / stop timeout or failed';
      // Bounded worker recovery: restart the child so no half-finalized
      // worker session (unknown stop outcome) survives into the next
      // capture. The supervisor's generation guards drop any late messages
      // from the killed child, and session ids are monotonic, so a stale
      // final can never be attributed to a later session. Restart failure
      // is surfaced via engineStartupError; 'ready' re-enables capture.
      try {
        engineSupervisor.stop();
        engineSupervisor.start();
      } catch (err) {
        console.error('[Main] Worker recovery restart failed:', err);
      }
    };

    const result = await coordinateSessionCleanup(
      targetSid,
      sendStop,
      waitForRendererAck,
      executeEngineStop,
      supervisorRecovery,
      {
        activeSessionId,
        isSessionActive,
        isMicrophoneReady,
        isCleaningUp,
        isRecoveryInProgress,
      }
    );

    if (!result.success || result.retainLock) {
      // Fail-closed on TEXT, recoverable on STATE. The stop outcome is
      // unknown/failed, so this session's buffered hypotheses are DISCARDED
      // (never inserted: no wrong-window paste, no duplicate, clipboard
      // untouched) and the worker has been restarted by supervisorRecovery
      // above. Session locks are then released so capture can restart.
      // (Previously this path retained locks forever — isCleaningUp stuck
      // true — bricking capture until app restart; that was the reported
      // live failure's unrecoverable cascade.)
      console.error('[Main] Authoritative session cleanup failed or timed out. Recovering: worker restarted, session discarded without insertion, locks released.');
      try { await insertionChain; } catch {}
      finishLiveSession();
      activeSessionId = null;
      isSessionActive = false;
      isMicrophoneReady = false;
      lastMicrophoneReadySessionId = null;
      workerStartedSessionId = null;
      latestMicrophoneIdentity = null;
      sessionCancelled = false;
      bufferedHypotheses = [];
      sessionAudioDurationMs = 0;
      sessionInserted = false;
      isEngineStopAcknowledged = false;
      isHandsFreeActive = false;
      isCleaningUp = false;
      isRecoveryInProgress = false;
      pushBufferFrames = [];
      while (fsm.getState() !== 'IDLE') {
        try {
          fsm.transition({ type: 'ESCAPE' });
        } catch {
          break;
        }
      }
      mainWindow?.webContents.send('state-update', fsm.getState());
      updateTrayMenu();
      mainWindow?.webContents.send('hands-free-toggle', false);
      dialog.showErrorBox('TalkLock Error', 'Session cleanup failed. The engine was restarted and the session was discarded without inserting text. Please try dictating again.');
      return false;
    }

    if (result.success && !result.retainLock && !isCrashOrError && !sessionCancelled && !sessionInserted && bufferedHypotheses.length > 0) {
      sessionInserted = true; // exactly-once: set before awaiting the injector
      const allWords = bufferedHypotheses.flatMap(h => h.words || []);
      // Phase 3: the final hypothesis goes through the SAME live streaming
      // pipeline (which releases the unstable tail on endpoint). Batches
      // already inserted live are not re-inserted: the pipeline's stability
      // rule only releases words not yet released, so the segments produced
      // here are exactly the un-inserted tail. History records the full
      // session text (live batches + tail).
      const tailText = streamingManager
        ? await insertStreamingBatch(
            streamingManager.processHypothesis(
              { words: allWords, endpoint: true },
              { wordList: loadWordList() }
            ).segmentsToInsert,
            activeTarget,
            /* isFinalTail */ true
          )
        : '';
      // insertStreamingBatch already joined the tail into liveInsertedText
      // on success, so the authoritative full session text IS liveInsertedText
      // (never re-join the tail — that would duplicate it).
      const fullText = liveInsertedText.trim();
      void tailText;
      if (fullText.length > 0) {
        const target = activeTarget || injector.captureTarget();
        const history = loadHistory();
        history.push({
          id: Date.now().toString(),
          timestamp: Date.now(),
          text: fullText,
          targetApp: target.title || 'Active Window',
          words: allWords
        });
        saveHistory(history);
      }
    }
    // Phase 3: drain any queued live insertions before releasing the session
    // so no batch can land after cleanup (and into a subsequent session).
    try { await insertionChain; } catch {}
    finishLiveSession();

    // Only coordinator releases session state here!
    activeSessionId = null;
    isSessionActive = false;
    isMicrophoneReady = false;
    lastMicrophoneReadySessionId = null;
    workerStartedSessionId = null;
    latestMicrophoneIdentity = null; // identity belonged to the released session
    sessionCancelled = false;
    bufferedHypotheses = [];
    sessionAudioDurationMs = 0;
    sessionInserted = false;
    isEngineStopAcknowledged = false;
    isHandsFreeActive = false;
    isCleaningUp = false;
    isRecoveryInProgress = false;
    pushBufferFrames = [];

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

    if (isCrashOrError) {
      if (errorMessage === 'Engine worker crashed') {
        dialog.showErrorBox('TalkLock Engine Error', 'Engine worker crashed during active session. Authoritative renderer cleanup completed, session state reset and locks released.');
      } else if (errorMessage) {
        dialog.showErrorBox('TalkLock Microphone Error', `Could not access microphone: ${errorMessage}`);
      }
    }
    return true;
  };

  // Register tray hands-free hooks now that executeAuthoritativeSessionCleanup
  // and all session locals exist. updateTrayMenu (top-level) invokes these
  // closures instead of referencing the locals directly.
  setHandsFreeTrayHooks({
    isSessionActive: () => isSessionActive,
    getActiveSessionId: () => activeSessionId,
    isCleaningUp: () => isCleaningUp,
    isRecoveryInProgress: () => isRecoveryInProgress,
    startHandsFree: () => {
      activeTarget = injector.captureTarget();
      currentSessionId++;
      activeSessionId = currentSessionId;
      isSessionActive = true;
      beginLiveSession();
      latestMicrophoneFrameDiagnostics = null;
      audioRendererWindow?.webContents.send('start-capture', activeSessionId);
    },
    stopHandsFree: () => {
      isHandsFreeActive = false;
      mainWindow?.webContents.send('hands-free-toggle', false);
      updateTrayMenu();
      const sid = activeSessionId;
      if (sid !== null && !isCleaningUp && !isRecoveryInProgress) {
        void executeAuthoritativeSessionCleanup(sid, false).catch((err) => {
          console.error('[Main] Tray hands-free stop error:', err);
        });
      }
    },
  });

  const handleEngineErrorOrCrash = async (errorMessage: string, isCrash: boolean) => {
    // Error propagation: an engine error for the ACTIVE session must reach
    // cleanup even while another cleanup is in flight (the in-flight
    // executeEngineStop listener settles on matching errors, and a crash
    // needs its own cleanup pass). Errors for stale sessions are dropped.
    if (activeSessionId !== null) {
      const sid = activeSessionId;
      try {
        await executeAuthoritativeSessionCleanup(sid, isCrash, errorMessage);
      } catch (err) {
        console.error('[Main] Engine error/crash cleanup failed:', err);
      }
    }
  };

  engineSupervisor.on('message', async (msg: any) => {
    if (msg.event === 'ready') {
      isEngineReady = true;
      engineStartupError = null;
      console.log('[Main] Engine worker ready event received.');
      tryRegisterHotkey();
    } else if (msg.event === 'start-complete') {
      mainDiagnostics.acknowledgements.startAcks++;
      if (msg.success && msg.sessionId !== undefined) {
        workerStartedSessionId = msg.sessionId;
        if (startCompleteTimeout) {
          clearTimeout(startCompleteTimeout);
          startCompleteTimeout = null;
        }
        if (pendingAudioFrames.length > 0) {
          const sessionFrames = pendingAudioFrames.filter(f => f.sessionId === msg.sessionId);
          const sortedFrames = sortBufferedFramesBySeq(sessionFrames);
          for (const frame of sortedFrames) {
            const sentPush = engineSupervisor.send({ action: 'push', sessionId: msg.sessionId, frame });
            if (sentPush) {
              sessionAudioDurationMs += ((frame?.samples?.length ?? 0) / 16000) * 1000;
            }
          }
          pendingAudioFrames = pendingAudioFrames.filter(f => f.sessionId !== msg.sessionId);
        }
        // Drain any bounded push-buffer frames held for THIS session while the
        // supervisor was disconnected. Flushed in seq order so audio is never
        // lost on the recovery path; a stale push buffer for another session
        // is simply cleared (never replayed).
        if (pushBufferFrames.length > 0) {
          const sessionFrames = pushBufferFrames.filter(f => f.sessionId === msg.sessionId);
          const sortedFrames = sortBufferedFramesBySeq(sessionFrames);
          for (const frame of sortedFrames) {
            const sentPush = engineSupervisor.send({ action: 'push', sessionId: msg.sessionId, frame });
            if (sentPush) {
              sessionAudioDurationMs += ((frame?.samples?.length ?? 0) / 16000) * 1000;
            }
          }
          pushBufferFrames = pushBufferFrames.filter(f => f.sessionId !== msg.sessionId);
        }
      }
    } else if (msg.event === 'stop-complete') {
      mainDiagnostics.acknowledgements.stopAcks++;
    } else if (msg.event === 'frame-ack') {
      mainDiagnostics.acknowledgements.frameAcks++;
    } else if (msg.event === 'error') {
      console.error('[Main] Engine worker error event:', msg.error);
      await handleEngineErrorOrCrash(msg.error, false);
    } else if (msg.event === 'partial' || msg.event === 'final') {
      if (activeSessionId === null || msg.sessionId === undefined || msg.sessionId !== activeSessionId || (isCleaningUp && isEngineStopAcknowledged)) {
        return;
      }
      mainWindow?.webContents.send('engine-hypothesis', msg.hypothesis);
      debugWindow?.webContents.send('engine-hypothesis', msg.hypothesis);

      if (msg.event === 'final' && msg.hypothesis && msg.hypothesis.words) {
        bufferedHypotheses.push(msg.hypothesis);
      }

      // Phase 3 live flow: partials drive incremental stable-word insertion
      // immediately (the final is handled by the cleanup path, which sends
      // the endpoint hypothesis through the same pipeline).
      if (msg.event === 'partial' && msg.hypothesis && streamingManager && !sessionCancelled) {
        // Endpointing (hands-free long pause): silence is measured from the
        // PREVIOUS hypothesis activity. Only a partial carrying words counts
        // as activity; an empty partial arriving after a long silence proves
        // the user stopped talking and triggers the stop (when latched).
        const prevActivityMs = lastHypothesisActivityMs;
        const hasWords = Array.isArray(msg.hypothesis.words) && msg.hypothesis.words.length > 0;
        if (sessionLatency && sessionLatency.t1 === undefined) {
          sessionLatency.t1 = performance.now();
        }
        if (hasWords) {
          lastHypothesisActivityMs = performance.now();
        }
        const managerForSession = streamingManager;
        const batch = managerForSession.processHypothesis(
          msg.hypothesis,
          { wordList: loadWordList() }
        );
        if (batch.scratchThatRequested) {
          // "scratch that" targeting an already-inserted batch: physical
          // removal only via the focus-safe path; refuse + notice otherwise.
          // Bound to THIS session's manager (never a later session's).
          void (async () => {
            const current = injector.captureTarget();
            const res = await managerForSession.executeScratchThat(injector, current);
            if (res.success && res.removedText) {
              liveInsertedText = liveInsertedText.endsWith(res.removedText)
                ? liveInsertedText.slice(0, liveInsertedText.length - res.removedText.length).trimEnd()
                : liveInsertedText;
              console.log('[Main] Scratch that removed inserted text:', res.removedText);
            } else {
              console.warn('[Main] Scratch that refused:', res.reason);
              dialog.showMessageBox(mainWindow!, {
                type: 'warning',
                message: 'TalkLock',
                detail: res.reason || 'Scratch that was refused.',
              }).catch(() => {});
            }
          })();
        }
        if (batch.shouldInsert && batch.segmentsToInsert.length > 0) {
          if (sessionLatency && sessionLatency.t2 === undefined) {
            sessionLatency.t2 = performance.now();
          }
          void insertStreamingBatch(batch.segmentsToInsert, activeTarget, false);
        }
        // Hands-free long-pause stop (checked on real hypothesis events):
        // fires when this partial arrived after > configured silence since
        // the last word-bearing hypothesis. Empty partials (silence) do not
        // reset the clock, so a resumed-then-stopped user still endpoints.
        if (
          isHandsFreeActive &&
          activeSessionId !== null &&
          !isCleaningUp &&
          !isRecoveryInProgress &&
          prevActivityMs !== null &&
          performance.now() - prevActivityMs > (loadConfig().handsFreeLongPauseMs ?? 3000)
        ) {
          const sid = activeSessionId;
          void executeAuthoritativeSessionCleanup(sid, false).catch((err) => {
            console.error('[Main] Long-pause cleanup error:', err);
          });
        }
      }
    }
  });

  engineSupervisor.on('crash', async (info: any) => {
    console.warn('[Main] Engine process crashed, supervisor restarting...', info);
    await handleEngineErrorOrCrash('Engine worker crashed', true);
  });

  let rendererCleanupReceived = false;
  let rendererCleanupSuccess = false;

  ipcMain.on('audio-renderer-stopped', (_, payload) => {
    if (validateRendererCleanup(payload, activeSessionId)) {
      rendererCleanupReceived = true;
      rendererCleanupSuccess = payload.success === true;
      console.log('[Main] Audio renderer cleanup confirmed for session:', activeSessionId, 'success:', rendererCleanupSuccess);
    } else {
      console.warn('[Main] Rejecting stale or invalid audio-renderer-stopped payload:', payload);
    }
  });

  const AudioFrameSchema = z.object({
    sessionId: z.number().int(),
    samples: z.array(z.number()),
    sampleRate: z.number().int(),
    tMs: z.number(),
    seq: z.number().int().positive(),
  });
  const WordListSchema = z.array(z.string());
  const WordSchema = z.string().min(1);

  ipcMain.on('audio-frame', (event, payload) => {
    if (!validateAudioFrame(payload, activeSessionId, isEngineReady, isCleaningUp || isRecoveryInProgress, isEngineStopAcknowledged, workerStartedSessionId)) {
      return;
    }
    const parseRes = AudioFrameSchema.safeParse(payload);
    if (!parseRes.success) {
      console.error('Invalid audio-frame payload received:', parseRes.error);
      return;
    }
    if (workerStartedSessionId === activeSessionId) {
      // Direct path: the worker has started this session. If a backlog exists
      // (earlier frames were buffered while the supervisor was disconnected),
      // flush it in seq order FIRST so delivery stays ordered — never send a
      // newer frame before an older buffered one.
      let flushedBacklog = true;
      if (pushBufferFrames.length > 0) {
        const backlog = sortBufferedFramesBySeq(pushBufferFrames);
        const remaining: any[] = [];
        let sendFailed = false;
        for (const frame of backlog) {
          if (sendFailed) {
            remaining.push(frame);
            continue;
          }
          const backSent = engineSupervisor.send({ action: 'push', sessionId: activeSessionId, frame });
          if (!backSent) {
            sendFailed = true;
            remaining.push(frame);
          } else {
            sessionAudioDurationMs += ((frame?.samples?.length ?? 0) / 16000) * 1000;
          }
        }
        pushBufferFrames = remaining;
        if (pushBufferFrames.length > 0) {
          flushedBacklog = false;
        }
        if (!flushedBacklog) {
          // Still disconnected: buffer the current frame too (bounded,
          // counted) and hold everything for the next flush.
          if (!canAddToPushBuffer(pushBufferFrames.length)) {
            mainDiagnostics.pushBufferDrops++;
            console.warn('[Main] Push buffer overflow (>= 200 frames), dropping frame seq:', parseRes.data.seq);
            return;
          }
          pushBufferFrames.push(parseRes.data);
          return;
        }
      }
      const sent = engineSupervisor.send({ action: 'push', sessionId: activeSessionId, frame: parseRes.data });
      if (sent) {
        sessionAudioDurationMs += (parseRes.data.samples.length / 16000) * 1000;
      } else {
        // Supervisor not connected: buffer bounded (MAX_PUSH_BUFFER), and
        // count the frame loss (never silently discard).
        if (!canAddToPushBuffer(pushBufferFrames.length)) {
          mainDiagnostics.pushBufferDrops++;
          console.warn('[Main] Push buffer overflow (>= 200 frames), dropping frame seq:', parseRes.data.seq);
          return;
        }
        pushBufferFrames.push(parseRes.data);
      }
    } else {
      if (!canAddToStartupBuffer(pendingAudioFrames.length)) {
        mainDiagnostics.startupBufferDrops++;
        console.warn('[Main] Startup buffer overflow (>= 500 frames), rejecting frame seq:', parseRes.data.seq);
        return;
      }
      pendingAudioFrames.push(parseRes.data);
    }
  });

  let isAudioRendererReady = false;
  let pendingAudioFrames: any[] = [];
  // Bounded push buffer for frames belonging to the current session when the
  // worker has started this session but the supervisor is transiently
  // disconnected (restarting after crash). Previously these frames were
  // silently dropped. Drained on `start-complete` for the same session;
  // discarded on session cleanup (never replayed into a later session).
  let pushBufferFrames: any[] = [];
  let startCompleteTimeout: NodeJS.Timeout | null = null;

  function tryRegisterHotkey() {
    if (isAudioRendererReady && isEngineReady) {
      console.log('Both audio renderer and engine worker ready. Registering hotkey.');
      const initialConfig = loadConfig();
      registerHotkey(initialConfig.shortcut);
    }
  }
  let isMicrophoneReady = false;
  let lastMicrophoneReadySessionId: number | null = null;

  ipcMain.on('audio-renderer-ready', () => {
    if (!isAudioRendererReady) {
      isAudioRendererReady = true;
      tryRegisterHotkey();
    }
  });

  ipcMain.on('microphone-ready', (_, payload) => {
    if (!canProcessMicrophoneReady(isEngineReady, isCleaningUp, isRecoveryInProgress)) {
      console.warn('Rejecting microphone-ready: Engine worker not ready, or cleanup/recovery active.');
      audioRendererWindow?.webContents.send('stop-capture', activeSessionId);
      return;
    }
    const res = handleMicrophoneReady(payload, activeSessionId, lastMicrophoneReadySessionId);
    lastMicrophoneReadySessionId = res.newLastReadySessionId;
    if (!res.allowed) {
      console.warn('Rejecting missing, stale, or duplicate microphone-ready session ID:', payload);
      return;
    }
    isMicrophoneReady = true;
    if (res.microphone) {
      latestMicrophoneIdentity = res.microphone;
      console.log('[Main] Microphone ready:', res.microphone);
    }
    // Defense-in-depth: the snapshot is already cleared at session creation
    // (hold-to-talk and hands-free paths, before `start-capture`); clearing
    // again at readiness keeps stale counters unreportable even if a future
    // start path forgets.
    latestMicrophoneFrameDiagnostics = null;
    workerStartedSessionId = null;
    pendingAudioFrames = [];
    pushBufferFrames = [];
    sessionAudioDurationMs = 0;
    sessionInserted = false;
    if (startCompleteTimeout) clearTimeout(startCompleteTimeout);
    // Worker start includes Whisper sidecar + model load on first use
    // (cold load legitimately takes seconds). A 2s bound would fail the
    // first session of every cold start. Use the bounded duration-aware
    // helper with a 30s floor, capped at 60s.
    const startTimeoutMs = computeBoundedAckTimeoutMs({
      lastProcessingMs: recognizerLastInferenceMs,
      floorMs: 30000,
      ceilingMs: 60000,
      slackMs: 5000,
    });
    startCompleteTimeout = setTimeout(async () => {
      if (workerStartedSessionId === null && activeSessionId !== null) {
        mainDiagnostics.timeouts++;
        console.error('[Main] Timeout waiting for worker start-complete (fail-closed). Cleaning up session.');
        await executeAuthoritativeSessionCleanup(activeSessionId, true, 'Worker start-complete timeout');
      }
    }, startTimeoutMs);

    console.log('Microphone capture ready and active (handshake confirmed). Starting engine session.');
    const sent = engineSupervisor.send({ action: 'start', sessionId: activeSessionId });
    if (!sent) {
      console.warn('Failed to send start action to engine supervisor: not connected or running');
      isMicrophoneReady = false;
    }
  });

  // Renderer frame-diagnostics snapshot: validated and session-correlated
  // in core before anything is stored. Stale/malformed payloads are dropped.
  ipcMain.on('microphone-frame-diagnostics', (_, payload) => {
    const snapshot = handleMicrophoneFrameDiagnostics(payload, activeSessionId);
    if (!snapshot) {
      console.warn('[Main] Rejecting stale or malformed microphone frame-diagnostics payload:', payload);
      return;
    }
    latestMicrophoneFrameDiagnostics = snapshot;
  });

  ipcMain.on('microphone-stopped', async (_, payload) => {
    if (isRecoveryInProgress) {
      console.warn('[Main] Recovery in progress, ignoring competing microphone-stopped event.');
      return;
    }
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      console.warn('Rejecting missing or stale microphone-stopped session ID:', sid);
      return;
    }
    // Exactly-once insertion lives inside executeAuthoritativeSessionCleanup
    // (sessionInserted guard). This handler must not insert a second time:
    // after a successful cleanup the buffer is already consumed/cleared.
    // (The former duplicate insertion block here was dead on the normal
    // path and a double-insert risk off it; removed, guarded by tests.)
    await executeAuthoritativeSessionCleanup(sid, false);
  });

  ipcMain.on('microphone-error', async (_, payload) => {
    const sid = typeof payload === 'object' && payload !== null ? (payload as any).sessionId : payload;
    if (activeSessionId === null || sid === undefined || sid !== activeSessionId) {
      console.warn('Rejecting missing or stale microphone-error session ID:', sid);
      return;
    }
    const msg = typeof payload === 'object' && payload !== null ? (payload as any).error || JSON.stringify(payload) : payload;
    console.error('Microphone error from renderer:', msg);
    await executeAuthoritativeSessionCleanup(sid, true, msg);
  });

  ipcMain.handle('get-config', () => loadConfig());

  ipcMain.handle('get-diagnostics', async () => {
    // Active-recognizer diagnostics (Whisper by default; Sherpa only in
    // rollback). Keyed truthfully: `recognizerDiagnostics` is the active
    // recognizer's payload; `sherpaDiagnostics` is kept ONLY for shape
    // compatibility with prior consumers and mirrors the same payload.
    let recognizerDiag: any = null;
    try {
      recognizerDiag = await engineSupervisor.getWorkerDiagnostics(500);
      // Refresh the last SINGLE inference time used to size the bounded
      // duration-aware stop-ack timeout. Prefer the per-inference figure;
      // never the cumulative total (it grows without bound).
      const lastInf = recognizerDiag?.recognizer?.lastInferenceMs ?? recognizerDiag?.lastInferenceMs;
      if (typeof lastInf === 'number' && Number.isFinite(lastInf) && lastInf > 0) {
        recognizerLastInferenceMs = lastInf;
      }
    } catch (err) {
      console.error('Failed to fetch worker diagnostics:', err);
    }
    return {
      mainDiagnostics,
      // Phase 3 latency report (t0..t4): real measurements only. `passed` is
      // false until >= latencyGateMinUtterances utterances are recorded and
      // the section 6 thresholds are met — never fabricated.
      latencyReport: latencyTracker.getReport(),
      engineDiagnostics: engineSupervisor.getDiagnostics(),
      recognizerDiagnostics: recognizerDiag,
      // Shape compatibility ONLY: this mirrors the WHISPER payload when
      // Whisper is active. Field name is legacy; consumers must key on
      // recognizerDiagnostics / recognizerKind, not this alias.
      sherpaDiagnostics: recognizerDiag,
      microphoneDiagnostics: {
        // Session-correlated renderer snapshot (validated in core). `null`
        // until an accepted snapshot arrives for the current session — never
        // fabricated from the legacy zero counters.
        frameDiagnostics: latestMicrophoneFrameDiagnostics,
        microphoneIdentity: latestMicrophoneIdentity,
        sampleRate: latestMicrophoneIdentity?.sampleRate ?? null,
      },
    };
  });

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

  // NOTE: tray hooks registered above close over this variable; they are only
  // invoked from tray clicks after whenReady has finished, so TDZ cannot fire.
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
        if (canStartSession(current, isSessionActive, activeSessionId, isCleaningUp, isRecoveryInProgress)) {
          sessionCancelled = false;
          isEngineStopAcknowledged = false;
          fsm.transition({ type: 'KEY_DOWN' });
          activeTarget = injector.captureTarget();
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();

          currentSessionId++;
          activeSessionId = currentSessionId;
          isSessionActive = true;
          // Phase 3: fresh live-flow state (streaming manager + t0) per session.
          beginLiveSession();
          // Clear immediately: diagnostics must not expose the previous
          // session's snapshot while this new session is initializing. The
          // completed session's snapshot was reportable until this point;
          // the next accepted snapshot (on stop) replaces it.
          latestMicrophoneFrameDiagnostics = null;
          audioRendererWindow?.webContents.send('start-capture', activeSessionId);
          // Engine start is readiness-gated upon 'microphone-ready' IPC handshake
        } else if (current === 'LISTENING' && isHandsFreeActive) {
          isHandsFreeActive = false;
          fsm.transition({ type: 'KEY_DOWN' });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', false);

          if (activeSessionId !== null && !isCleaningUp && !isRecoveryInProgress) {
            const targetSid = activeSessionId;
            executeAuthoritativeSessionCleanup(targetSid, false).catch(err => {
              console.error('[Main] Error in hotkey down session cleanup:', err);
            });
          }
        }
      } catch (err) {
        console.error('Error on hotkey down:', err);
      }
    });

    hotkey.onUp(async (heldMs) => {
      try {
        const current = fsm.getState();
        if (current === 'LISTENING' && !isHandsFreeActive) {
          fsm.transition({ type: 'KEY_UP', heldMs });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();

          if (activeSessionId !== null) {
            await executeAuthoritativeSessionCleanup(activeSessionId, false);
          }
        }
      } catch (err) {
        console.error('Error on hotkey up:', err);
      }
    });

    hotkey.onDoubleTap(() => {
      try {
        const current = fsm.getState();
        if (canStartSession(current, isSessionActive, activeSessionId, isCleaningUp, isRecoveryInProgress)) {
          sessionCancelled = false;
          isEngineStopAcknowledged = false;
          fsm.transition({ type: 'DOUBLE_TAP' });
          // Phase 3 fix: the double-tap LATCHES hands-free. Previously
          // isHandsFreeActive was never set here, so key-up ended the
          // session immediately and hands-free never engaged.
          isHandsFreeActive = true;
          activeTarget = injector.captureTarget();
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', true);

          currentSessionId++;
          activeSessionId = currentSessionId;
          isSessionActive = true;
          // Phase 3: fresh live-flow state (streaming manager + t0) per session.
          beginLiveSession();
          // Clear immediately: diagnostics must not expose the previous
          // session's snapshot while this new session is initializing (same
          // as hold-to-talk). The next accepted snapshot (on stop) replaces it.
          latestMicrophoneFrameDiagnostics = null;
          audioRendererWindow?.webContents.send('start-capture', activeSessionId);
          // Engine start is readiness-gated upon 'microphone-ready' IPC handshake
        } else if (current === 'LISTENING' && isHandsFreeActive) {
          // Double-tap while already latched toggles hands-free OFF (stop).
          void (async () => {
            const sid = activeSessionId;
            if (sid !== null) {
              await executeAuthoritativeSessionCleanup(sid, false);
            }
          })();
        }
      } catch (err) {
        console.error('Error on double tap:', err);
      }
    });

    hotkey.onEscape(async () => {
      try {
        sessionCancelled = true;
        bufferedHypotheses = [];
        pushBufferFrames = [];
        const current = fsm.getState();
        if (current === 'LISTENING' || current === 'ARMED' || current === 'LOCKED') {
          fsm.transition({ type: 'ESCAPE' });
          const newState = fsm.getState();
          mainWindow?.webContents.send('state-update', newState);
          updateTrayMenu();
          mainWindow?.webContents.send('hands-free-toggle', false);

          if (activeSessionId !== null) {
            await executeAuthoritativeSessionCleanup(activeSessionId, false);
          }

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
