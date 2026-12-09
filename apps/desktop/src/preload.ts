import { contextBridge, ipcRenderer } from 'electron';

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
  sendAudioFrame: (frame: { sessionId: number; samples: number[]; sampleRate: number; tMs: number }) => {
    ipcRenderer.send('audio-frame', frame);
  },
  sendMicrophoneReady: (data: { sessionId: number }) => {
    ipcRenderer.send('microphone-ready', data);
  },
  sendMicrophoneStopped: (data: { sessionId: number; flushSuccess: boolean }) => {
    ipcRenderer.send('microphone-stopped', data);
  },
  sendMicrophoneError: (data: { sessionId: number; error: string }) => {
    ipcRenderer.send('microphone-error', data);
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
