import { contextBridge, ipcRenderer } from 'electron';

/**
 * Narrow read-only diagnostics extraction (pure, unit-tested): returns ONLY
 * the requested slice of the main-process `get-diagnostics` payload, or
 * `null` when that slice is unavailable. Unrelated diagnostics
 * (engine/recognizer internals, microphone identity) are never forwarded
 * through these accessors, and no mutation capability is exposed — the
 * channel is invoke-only in this direction.
 */
export function extractDiagnosticsSlice(diagnostics: any, key: string): any | null {
  if (!diagnostics || typeof diagnostics !== 'object') return null;
  const slice = diagnostics[key];
  return slice === undefined ? null : slice;
}

contextBridge.exposeInMainWorld('talklockAPI', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config: any) => ipcRenderer.invoke('save-config', config),
  getWordList: () => ipcRenderer.invoke('get-wordlist'),
  saveWordList: (words: string[]) => ipcRenderer.invoke('save-wordlist', words),
  addWordToList: (word: string) => ipcRenderer.invoke('add-word-to-list', word),
  getHistory: () => ipcRenderer.invoke('get-history'),
  deleteLocalData: () => ipcRenderer.invoke('delete-local-data'),
  finishSetup: () => ipcRenderer.send('finish-setup'),

  onStateUpdate: (callback: (state: string) => void) => {
    ipcRenderer.on('state-update', (_, state) => callback(state));
  },
  onHandsFreeToggle: (callback: (active: boolean) => void) => {
    ipcRenderer.on('hands-free-toggle', (_, active) => callback(active));
  },
  onEngineHypothesis: (callback: (hypothesis: any) => void) => {
    ipcRenderer.on('engine-hypothesis', (_, hypothesis) => callback(hypothesis));
  },
  onStartCapture: (callback: (sessionId: number) => void) => {
    ipcRenderer.on('start-capture', (_, sessionId) => callback(sessionId));
  },
  onStopCapture: (callback: (sessionId: number) => void) => {
    ipcRenderer.on('stop-capture', (_, sessionId) => callback(sessionId));
  },
  sendAudioRendererReady: () => {
    ipcRenderer.send('audio-renderer-ready');
  },
  sendAudioFrame: (frame: { sessionId: number; samples: number[]; sampleRate: number; tMs: number; seq: number }) => {
    if (!frame || typeof frame !== 'object') {
      console.error('[Preload] Invalid audio frame payload:', frame);
      return;
    }
    if (frame.seq === undefined || typeof frame.seq !== 'number' || !Number.isInteger(frame.seq) || frame.seq <= 0) {
      console.error('[Preload] Invalid audio frame sequence (must be positive integer):', frame.seq);
      return;
    }
    if (typeof frame.sessionId !== 'number' || !Number.isInteger(frame.sessionId)) {
      console.error('[Preload] Invalid audio frame sessionId:', frame.sessionId);
      return;
    }
    if (!Array.isArray(frame.samples) || frame.samples.length === 0) {
      console.error('[Preload] Invalid audio frame samples (must be non-empty array)');
      return;
    }
    if (frame.sampleRate !== 16000) {
      console.error('[Preload] Invalid audio frame sampleRate (must be 16000):', frame.sampleRate);
      return;
    }
    ipcRenderer.send('audio-frame', frame);
  },
  sendMicrophoneReady: (data: { sessionId: number; microphoneDeviceId?: string | null; microphoneLabel?: string | null; sampleRate?: number }) => {
    ipcRenderer.send('microphone-ready', data);
  },
  sendMicrophoneStopped: (data: { sessionId: number; flushSuccess: boolean }) => {
    ipcRenderer.send('microphone-stopped', data);
  },
  sendAudioRendererStopped: (data: { sessionId: number; success: boolean; flushSuccess: boolean }) => {
    ipcRenderer.send('audio-renderer-stopped', data);
  },
  sendMicrophoneError: (data: { sessionId: number; error: string }) => {
    ipcRenderer.send('microphone-error', data);
  },
  /**
   * Send a session-correlated frame-diagnostics snapshot from the audio
   * renderer to main. Validated fail-closed here (shape + bounded counters);
   * main re-validates session correlation before storing. Malformed
   * payloads are dropped, never forwarded.
   */
  sendMicrophoneFrameDiagnostics: (data: { sessionId: number; frameGaps: number; frameDuplicates: number; lastFrameSeq: number; framesReceived: number }) => {
    const counters = [data?.frameGaps, data?.frameDuplicates, data?.lastFrameSeq, data?.framesReceived];
    const validCounters = counters.every(
      (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000000
    );
    if (
      !data ||
      typeof data.sessionId !== 'number' ||
      !Number.isInteger(data.sessionId) ||
      !validCounters
    ) {
      console.error('[Preload] Dropping malformed microphone frame-diagnostics payload:', data);
      return;
    }
    ipcRenderer.send('microphone-frame-diagnostics', data);
  },
  /**
   * Read-only diagnostics API. Returns the main-process diagnostics object
   * (including `microphoneDiagnostics`) or `null` if unavailable. Exposes
   * no mutation capability.
   */
  getMicrophoneDiagnostics: async () => {
    try {
      const diagnostics = await ipcRenderer.invoke('get-diagnostics');
      return extractDiagnosticsSlice(diagnostics, 'microphoneDiagnostics');
    } catch (err) {
      console.error('[Preload] Failed to fetch microphone diagnostics:', err);
      return null;
    }
  },
  /**
   * Read-only Phase 3 latency-evidence API. Returns main's real
   * `latencyReport` (t0..t4 statistics + section 6 gate) unchanged, or
   * `null` if unavailable. Until >=30 live utterances are recorded the
   * report itself carries null statistics / 'insufficient-data' — that
   * explicit unavailable-data state is passed through, never replaced
   * with fabricated numbers. No mutation capability is exposed.
   */
  getLatencyDiagnostics: async () => {
    try {
      const diagnostics = await ipcRenderer.invoke('get-diagnostics');
      return extractDiagnosticsSlice(diagnostics, 'latencyReport');
    } catch (err) {
      console.error('[Preload] Failed to fetch latency diagnostics:', err);
      return null;
    }
  },
  onMicrophoneReady: (callback: (sessionId: number) => void) => {
    ipcRenderer.on('microphone-ready', (_, data) => callback(data?.sessionId ?? data));
  },
  onMicrophoneStopped: (callback: (sessionId: number) => void) => {
    ipcRenderer.on('microphone-stopped', (_, data) => callback(data?.sessionId ?? data));
  },
  onMicrophoneError: (callback: (msg: string) => void) => {
    ipcRenderer.on('microphone-error', (_, data) => callback(typeof data === 'string' ? data : data?.error));
  },
});
