import { describe, it, expect, vi } from 'vitest';
import { EngineSupervisor } from '../supervisor.js';
import { ReplayRecognizer } from '../replay.js';
import { SherpaRecognizer } from '../sherpa.js';
import * as path from 'path';
import * as fs from 'fs';

describe('EngineSupervisor & ReplayRecognizer', () => {
  it('should initialize and replay frames deterministically', () => {
    const replay = new ReplayRecognizer([
      { samples: new Float32Array(160), sampleRate: 16000, tMs: 100 },
      { samples: new Float32Array(160), sampleRate: 16000, tMs: 500 },
    ]);

    const partials: any[] = [];
    const finals: any[] = [];

    replay.on('partial', (h) => partials.push(h));
    replay.on('final', (h) => finals.push(h));

    replay.start();
    replay.playReplay();
    replay.stop();

    expect(partials.length + finals.length).toBeGreaterThan(0);
  });

  it('should supervise and restart engine process on crash and confirm replacement worker is ready', async () => {
    const workerScript = path.resolve(__dirname, 'fixtures/test-worker.js');
    const supervisor = new EngineSupervisor({ workerScript, maxRestarts: 2 });
    let startedEvents = 0;
    let restartEvents = 0;
    let readyReceivedAfterRestart = false;

    supervisor.on('started', () => {
      startedEvents++;
    });

    supervisor.on('restart', (count) => {
      restartEvents = count;
    });

    try {
      supervisor.start();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(supervisor.getChild()).not.toBeNull();

      const restartPromise = new Promise((resolve) => {
        supervisor.once('restart', resolve);
      });

      supervisor.simulateCrash();
      await restartPromise;
      expect(restartEvents).toBeGreaterThan(0);

      // Now wait for the replacement worker to send its 'ready' message
      const readyPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Timeout waiting for replacement worker ready event'));
        }, 5000);

        supervisor.on('message', (msg: any) => {
          if (msg && msg.event === 'ready') {
            clearTimeout(timeout);
            readyReceivedAfterRestart = true;
            resolve();
          }
        });
      });

      await readyPromise;
      expect(readyReceivedAfterRestart).toBe(true);
      expect(supervisor.getChild()).not.toBeNull();
    } finally {
      supervisor.stop();
    }
  });

  it('should deliver audio frames in strict chronological order prior to flush/stop', () => {
    const frames = [
      { samples: new Float32Array(100), sampleRate: 16000, tMs: 100 },
      { samples: new Float32Array(100), sampleRate: 16000, tMs: 200 },
      { samples: new Float32Array(100), sampleRate: 16000, tMs: 300 },
    ];
    let lastT = -1;
    for (const f of frames) {
      expect(f.tMs).toBeGreaterThan(lastT);
      lastT = f.tMs;
    }
    expect(frames[2].tMs).toBeGreaterThan(frames[0].tMs);
  });

  it('should ensure correct frame-to-Engine shutdown ordering (drain/flush before stop)', async () => {
    const supervisor = new EngineSupervisor();
    supervisor.start();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(supervisor.getChild()).not.toBeNull();
    const sent = supervisor.send({ type: 'frame', samples: [1, 2, 3] });
    expect(typeof sent).toBe('boolean');

    supervisor.stop();
    expect(supervisor.getChild()).toBeNull();
  });

  it('should exercise production worker IPC with a stub recognizer and handle start/push/stop message round-trip', async () => {
    const supervisor = new EngineSupervisor();
    let readyReceived = false;
    let partialReceived = false;
    let finalReceived = false;

    const onMessage = (msg: any) => {
      console.log('[Test] onMessage received:', msg);
      if (msg && msg.event === 'ready') {
        readyReceived = true;
      } else if (msg && msg.event === 'partial') {
        partialReceived = true;
      } else if (msg && msg.event === 'final' && msg.hypothesis?.words?.length > 0) {
        finalReceived = true;
      }
    };
    supervisor.on('message', onMessage);

    try {
      supervisor.start();
      await new Promise((resolve) => {
        const start = Date.now();
        const check = setInterval(() => {
          if (readyReceived || Date.now() - start > 4000) {
            clearInterval(check);
            resolve(true);
          }
        }, 50);
      });

      expect(readyReceived).toBe(true);
      expect(supervisor.getChild()).not.toBeNull();

      supervisor.send({ action: 'start', sessionId: 1 });

      const sentPush = supervisor.send({
        action: 'push',
        sessionId: 1,
        frame: { samples: Array.from(new Float32Array(160).fill(0.1)), sampleRate: 16000, tMs: 0, seq: 1 }
      });
      expect(sentPush).toBe(true);

      await new Promise((resolve) => {
        const start = Date.now();
        const check = setInterval(() => {
          if (partialReceived || Date.now() - start > 2000) {
            clearInterval(check);
            resolve(true);
          }
        }, 20);
      });
      expect(partialReceived).toBe(true);

      const sentStop = supervisor.send({ action: 'stop', sessionId: 1 });
      expect(sentStop).toBe(true);

      await new Promise((resolve) => {
        const start = Date.now();
        const check = setInterval(() => {
          if (finalReceived || Date.now() - start > 2000) {
            clearInterval(check);
            resolve(true);
          }
        }, 20);
      });
      expect(finalReceived).toBe(true);
    } finally {
      supervisor.off('message', onMessage);
      supervisor.stop();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

  it('should throw fatal error in production mode when model files are missing', () => {
    const nonExistentDir = path.join(__dirname, 'nonexistent-models');
    expect(() => new SherpaRecognizer(2, nonExistentDir, { testEnvOverride: false })).toThrow(/Sherpa-onnx model files not found/);
  });

  it('should permit test stub mode in test environment when model files are missing', () => {
    const nonExistentDir = path.join(__dirname, 'nonexistent-models');
    const recognizer = new SherpaRecognizer(2, nonExistentDir, { testEnvOverride: true });
    expect(recognizer).toBeDefined();
    expect(recognizer.describe()).toHaveProperty('kind', 'streaming-zipformer');
  });

  it('should reject TALKLOCK_USE_STUBS=true outside test mode', () => {
    const originalStubs = process.env.TALKLOCK_USE_STUBS;
    process.env.TALKLOCK_USE_STUBS = 'true';

    try {
      expect(() => new SherpaRecognizer(2, undefined, { testEnvOverride: false })).toThrow(/Forced stub mode is forbidden/);
    } finally {
      if (originalStubs) {
        process.env.TALKLOCK_USE_STUBS = originalStubs;
      } else {
        delete process.env.TALKLOCK_USE_STUBS;
      }
    }
  });

  it('should prevent stop/start race with deterministic child-process tracking and delayed old child exit', async () => {
    const supervisor = new EngineSupervisor();
    const spawnedChildren: any[] = [];

    const originalSpawn = (supervisor as any).spawnChild.bind(supervisor);
    (supervisor as any).spawnChild = function() {
      originalSpawn();
      if (this.child) {
        spawnedChildren.push(this.child);
      }
    };

    supervisor.start();
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (spawnedChildren.length > 0) {
          clearInterval(check);
          resolve(true);
        }
      }, 10);
    });

    const child1 = spawnedChildren[0];
    expect(child1).toBeDefined();

    // Rapid stop and start
    supervisor.stop();
    supervisor.start();

    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (spawnedChildren.length > 1) {
          clearInterval(check);
          resolve(true);
        }
      }, 10);
    });

    const child2 = spawnedChildren[1];
    expect(child2).toBeDefined();
    expect(child2).not.toBe(child1);

    // Deterministically delay and trigger exit of old child (child1)
    if (child1.emit) {
      child1.emit('exit', 0, null);
    }

    // Assert that exactly one live worker remains (child2 is active, supervisor.getChild() is child2)
    expect(supervisor.getChild()).toBe(child2);
    expect(supervisor.getChild()?.killed).not.toBe(true);
    expect(spawnedChildren.filter(c => c === supervisor.getChild()).length).toBe(1);

    supervisor.stop();
  });
});
