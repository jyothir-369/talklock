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
  private currentChildId = 0;
  private crashHistory: Array<{ code: number | null; signal: string | null; hexCode: string; timestamp: number }> = [];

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
    const childId = ++this.currentChildId;
    try {
      const spawned = fork(this.workerScript, [], {
        env: {
          ...process.env,
          TALKLOCK_USE_STUBS: process.env.VITEST === 'true' ? 'true' : (process.env.TALKLOCK_USE_STUBS || '')
        },
        stdio: ['inherit', 'inherit', 'pipe', 'ipc']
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
        if (childId !== this.currentChildId || currentGen !== this.spawnGeneration || !this.isRunning) return;
        this.emit('message', msg);
      });

      spawned.on('exit', (code, signal) => {
        if (childId !== this.currentChildId || currentGen !== this.spawnGeneration || !this.isRunning || this.child !== spawned) {
          return; // ignore exit from stale, duplicate or mismatched child instance
        }
        this.child = null;
        const exitCodeNum = code !== null ? code : 0;
        const hexCode = '0x' + (exitCodeNum >>> 0).toString(16);
        console.log(`[Supervisor] Worker process exited with code ${exitCodeNum} (${hexCode}), signal ${signal}`);
        if (exitCodeNum === 0xffff7003 || exitCodeNum === -65533 || hexCode === '0xffff7003') {
          console.log('[Supervisor] Trace note: exit code 0xffff7003 encountered. Note: 0xffff7003 is distinct from 0xC0000005 (STATUS_ACCESS_VIOLATION); do not misidentify or claim invalid PCM caused it without native evidence.');
        }
        this.crashHistory.push({ code, signal, hexCode, timestamp: Date.now() });
        this.emit('crash', { code, signal, hexCode });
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

  public getDiagnostics() {
    return {
      restarts: this.restarts,
      maxRestarts: this.maxRestarts,
      spawnGeneration: this.spawnGeneration,
      isRunning: this.isRunning,
      childPid: this.child?.pid ?? null,
      childConnected: this.child?.connected ?? false,
      childKilled: this.child?.killed ?? false,
      crashHistory: this.crashHistory,
    };
  }

  public async getWorkerDiagnostics(timeoutMs = 2000, requestOptions?: { correlationId?: string; simulateError?: boolean }): Promise<any> {
    if (!this.child || !this.child.connected || !this.isRunning) {
      throw new Error('Worker process is not running or connected');
    }
    const correlationId = requestOptions?.correlationId ?? ('diag-' + Math.random().toString(36).substring(2, 9));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('message', handler);
        reject(new Error('Timeout waiting for worker diagnostics response'));
      }, timeoutMs);

      const handler = (msg: any) => {
        // Strict correlation-ID matching: only the diagnostics-response that
        // echoes this request's correlationId may settle the request.
        // Mismatched, missing, non-diagnostics, or unsolicited messages are
        // ignored (they must not resolve or reject this request).
        if (!msg || msg.event !== 'diagnostics-response' || msg.correlationId !== correlationId) {
          return;
        }
        clearTimeout(timer);
        this.off('message', handler);
        if (msg.error) {
          reject(new Error(msg.error));
        } else {
          resolve(msg.diagnostics || msg);
        }
      };

      this.on('message', handler);
      const sent = this.send({ action: 'get-diagnostics', correlationId, simulateError: requestOptions?.simulateError });
      if (!sent) {
        clearTimeout(timer);
        this.off('message', handler);
        reject(new Error('Failed to send get-diagnostics message to worker'));
      }
    });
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
