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
    this.spawnChild();
  }

  private spawnChild(): void {
    if (!this.isRunning) return;
    try {
      this.child = fork(this.workerScript, [], {
        env: {
          ...process.env,
          TALKLOCK_USE_STUBS: process.env.VITEST === 'true' ? 'true' : (process.env.TALKLOCK_USE_STUBS || '')
        },
        stdio: ['inherit', 'inherit', 'inherit', 'ipc']
      });

      if (this.child && this.child.stderr) {
        this.child.stderr.on('data', (data) => {
          console.error('[Worker stderr]:', data.toString());
        });
      }

      if (this.child && this.child.pid) {
        try {
          os.setPriority(this.child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch (err) {
          try {
            if (process.platform === 'win32') {
              execSync(`wmic process where ProcessId=${this.child.pid} CALL setpriority "Below Normal"`, { stdio: 'ignore' });
            }
          } catch (e) {
            console.warn('Could not set below-normal priority for engine worker process:', e);
          }
        }
      }

      this.child.on('message', (msg: any) => {
        this.emit('message', msg);
      });

      this.child.on('exit', (code, signal) => {
        this.emit('crash', { code, signal });
        if (this.isRunning && this.restarts < this.maxRestarts) {
          this.restarts++;
          this.emit('restart', this.restarts);
          setTimeout(() => this.spawnChild(), 500);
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
    if (this.child && this.child.connected) {
      return this.child.send(message);
    }
    return false;
  }

  public stop(): void {
    this.isRunning = false;
    if (this.child) {
      this.child.kill();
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
