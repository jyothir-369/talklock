import { describe, it, expect, vi } from 'vitest';
import { EngineSupervisor } from '../supervisor.js';
import { ReplayRecognizer } from '../replay.js';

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

  it('should supervise and restart engine process on crash', async () => {
    const supervisor = new EngineSupervisor({ maxRestarts: 2 });
    let startedEvents = 0;
    let restartEvents = 0;

    supervisor.on('started', () => {
      startedEvents++;
    });

    supervisor.on('restart', (count) => {
      restartEvents = count;
    });

    supervisor.start();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(supervisor.getChild()).not.toBeNull();

    supervisor.simulateCrash();

    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(restartEvents).toBeGreaterThan(0);

    supervisor.stop();
  });
});
