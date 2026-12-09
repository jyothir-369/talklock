import { ChildProcess, fork, execSync } from 'child_process';
import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

export interface EngineSupervisorOptions {
  workerScript?: string;
  maxRestarts?: number;
}

export class EngineSupervisor extends EventEmitter {
  private child: ChildProcess | null = null;
  private restarts = 0;
  private maxRestarts: number;
  private workerScript: string;
  private isRunning = false;
  private spawnGeneration = 0;

  constructor(options: EngineSupervisorOptions = {}) {
    super();
    this.maxRestarts = options.maxRestarts ?? 5;
    const distPath = path.join(__dirname, 'worker.js');
    const altDistPath = path.join(__dirname, '../dist/worker.js');

    if (options.workerScript) {
      this.workerScript = options.workerScript;
    } else if (fs.existsSync(distPath)) {
      this.workerScript = distPath;
    } else if (fs.existsSync(altDistPath)) {
      this.workerScript = altDistPath;
    } else {
      this.workerScript = distPath;
    }
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.spawnGeneration++;
    this.spawnChild();
  }

  private spawnChild(): void {
    if (!this.isRunning) return;
    const currentGen = this.spawnGeneration;
    try {
      const spawned = fork(this.workerScript, [], {
        env: {
          ...process.env,
          TALKLOCK_USE_STUBS: process.env.VITEST === 'true' ? 'true' : (process.env.TALKLOCK_USE_STUBS || '')
        },
        stdio: ['inherit', 'inherit', 'inherit', 'ipc']
      });
      this.child = spawned;

      if (spawned && spawned.stderr) {
        spawned.stderr.on('data', (data) => {
          console.error('[Worker stderr]:', data.toString());
        });
      }

      if (spawned && spawned.pid) {
        try {
          os.setPriority(spawned.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch (err) {
          try {
            if (process.platform === 'win32') {
              execSync(`wmic process where ProcessId=${spawned.pid} CALL setpriority "Below Normal"`, { stdio: 'ignore' });
            }
          } catch (e) {
            console.warn('Could not set below-normal priority for engine worker process:', e);
          }
        }
      }

      spawned.on('message', (msg: any) => {
        if (currentGen !== this.spawnGeneration || !this.isRunning) return;
        this.emit('message', msg);
      });

      spawned.on('exit', (code, signal) => {
        if (currentGen !== this.spawnGeneration || !this.isRunning) {
          return; // ignore exit from old or stopped generation (prevents duplicate worker spawn)
        }
        this.child = null;
        this.emit('crash', { code, signal });
        if (this.isRunning && this.restarts < this.maxRestarts) {
          this.restarts++;
          this.emit('restart', this.restarts);
          setTimeout(() => {
            if (currentGen === this.spawnGeneration && this.isRunning) {
              this.spawnChild();
            }
          }, 500);
        } else if (this.restarts >= this.maxRestarts) {
          this.emit('max-restarts-exceeded');
        }
      });

      this.emit('started');
    } catch (err) {
      this.emit('error', err);
    }
  }

  public send(message: any): boolean {
    if (this.child && this.child.connected && this.isRunning) {
      return this.child.send(message);
    }
    return false;
  }

  public stop(): void {
    this.isRunning = false;
    this.spawnGeneration++; // invalidate any pending restart timers or old exit handlers
    if (this.child) {
      try {
        this.child.kill();
      } catch {}
      this.child = null;
    }
  }

  public getChild(): ChildProcess | null {
    return this.child;
  }

  public simulateCrash(): void {
    if (this.child) {
      if (process.platform === 'win32') {
        this.child.kill();
      } else {
        this.child.kill('SIGKILL');
      }
    }
  }
}
