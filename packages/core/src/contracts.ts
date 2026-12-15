export interface AudioFrame {
  samples: Float32Array;
  sampleRate: 16000;
  tMs: number;
  seq?: number;
}

export interface Word {
  text: string;
  conf?: number;
  startMs: number;
  endMs: number;
  /** Tier assigned by the matcher (word-list repair); punctuation preserves it. */
  tier?: 'sure' | 'repaired' | 'unsure';
  /** Original ASR-recognized text before word-list repair (audit trail). */
  raw?: string;
}

export interface Hypothesis {
  words: Word[];
  endpoint: boolean;
}

export interface Recognizer {
  start(): void;
  push(frame: AudioFrame): void;
  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void;
  stop(): void;
  /**
   * Async finalization for recognizers that need time to complete inference
   * (e.g., Whisper). Resolves with the final Hypothesis when ready.
   * Callers must await this before sending stop-complete.
   * Optional: streaming recognizers (Sherpa) may omit this and use stop() synchronously.
   */
  stopAsync?(): Promise<Hypothesis>;
  describe(): { kind: string; model: string; version: string; threads: number };
}

export interface Segment {
  text: string;
  tier: 'sure' | 'repaired' | 'unsure';
  raw: string;
}

export interface SessionContext {
  wordList: string[];
}

export interface TextStage {
  process(h: Hypothesis, ctx: SessionContext): Segment[];
}

export interface HotkeySource {
  onDown(cb: () => void): void;
  onUp(cb: (heldMs: number) => void): void;
}

export interface TargetWindow {
  title: string;
  id: number | string;
}

export interface Injector {
  captureTarget(): TargetWindow;
  insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'>;
}

export interface Slot<I, O> {
  id: string;
  enabled: boolean;
  process(input: I): O;
}
