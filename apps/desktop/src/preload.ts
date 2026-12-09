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
  onStartCapture: (callback: () => void) => {
    ipcRenderer.on('start-capture', () => callback());
  },
  onStopCapture: (callback: () => void) => {
    ipcRenderer.on('stop-capture', () => callback());
  },
  sendAudioRendererReady: () => {
    ipcRenderer.send('audio-renderer-ready');
  },
  sendAudioFrame: (frame: any) => {
    ipcRenderer.send('audio-frame', frame);
  },
  sendMicrophoneReady: () => {
    ipcRenderer.send('microphone-ready');
  },
  sendMicrophoneStopped: () => {
    ipcRenderer.send('microphone-stopped');
  },
  sendMicrophoneError: (msg: string) => {
    ipcRenderer.send('microphone-error', msg);
  },
  onMicrophoneReady: (callback: () => void) => {
    ipcRenderer.on('microphone-ready', () => callback());
  },
  onMicrophoneStopped: (callback: () => void) => {
    ipcRenderer.on('microphone-stopped', () => callback());
  },
  onMicrophoneError: (callback: (msg: string) => void) => {
    ipcRenderer.on('microphone-error', (_, msg) => callback(msg));
  },
});
