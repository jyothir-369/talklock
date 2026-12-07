import { AudioFrame, Slot } from '@talklock/core';

export class VoiceLockSlot implements Slot<AudioFrame, AudioFrame> {
  id = 'voice-lock';
  enabled: boolean;
  private voiceprint: Float32Array | null = null;
  private threshold: number = 0.75;
  private latencyMs: number = 0;
  private killSwitch: boolean = false;
  private sessionLocked: boolean = false;

  constructor(enabled: boolean = false) {
    this.enabled = enabled;
  }

  public enroll(sampleEmbedding: Float32Array): void {
    this.voiceprint = new Float32Array(sampleEmbedding);
    this.sessionLocked = false;
  }

  public deleteVoiceprint(): void {
    this.voiceprint = null;
    this.sessionLocked = false;
  }

  public hasVoiceprint(): boolean {
    return this.voiceprint !== null;
  }

  public process(input: AudioFrame): AudioFrame {
    if (!this.enabled || this.killSwitch || !this.voiceprint) {
      return input;
    }
    const startTime = performance.now();
    const frameEmbedding = this.computeEmbedding(input.samples);
    const similarity = this.cosineSimilarity(frameEmbedding, this.voiceprint);

    this.latencyMs = performance.now() - startTime;

    if (similarity >= this.threshold || this.sessionLocked) {
      this.sessionLocked = true;
      return input;
    } else {
      const silentSamples = new Float32Array(input.samples.length);
      return {
        ...input,
        samples: silentSamples,
      };
    }
  }

  private computeEmbedding(samples: Float32Array): Float32Array {
    let sumAbs = 0;
    let maxAbs = 0;
    let sumSquares = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      sumAbs += Math.abs(v);
      if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
      sumSquares += v * v;
      if (i > 0 && ((samples[i - 1] >= 0 && v < 0) || (samples[i - 1] < 0 && v >= 0))) {
        zeroCrossings++;
      }
    }
    const len = samples.length || 1;
    const emb = new Float32Array([sumAbs / len, maxAbs, Math.sqrt(sumSquares / len), zeroCrossings / len]);
    let norm = 0;
    for (let i = 0; i < emb.length; i++) norm += emb[i] * emb[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < emb.length; i++) emb[i] /= norm;
    return emb;
  }

  private cosineSimilarity(a: Float32Array, b: Float32Array): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }

  public setKillSwitch(active: boolean): void {
    this.killSwitch = active;
  }

  public getLatencyMs(): number {
    return this.latencyMs;
  }
}
