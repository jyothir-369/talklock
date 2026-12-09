export interface AudioFrame {
  samples: Float32Array;
  sampleRate: 16000;
  tMs: number;
}

export interface Word {
  text: string;
  conf?: number;
  startMs: number;
  endMs: number;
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
