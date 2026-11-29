import { spawn, execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { app } from 'electron';

export interface SidecarConnectionInfo {
  baseUrl: string;
  token: string;
  port: number;
}

export class SidecarManager {
  private child: ChildProcess | null = null;
  private port = 48100;
  private token = '';
  private stopping = false;
  private restartCount = 0;
  private readonly maxRestarts = 3;
  private onStatusChange?: (status: { state: string; message?: string }) => void;

  constructor(onStatusChange?: (status: { state: string; message?: string }) => void) {
    this.onStatusChange = onStatusChange;
  }

  getConnectionInfo(): SidecarConnectionInfo {
    return {
      baseUrl: `http://127.0.0.1:${this.port}`,
      token: this.token,
      port: this.port,
    };
  }

  async start(): Promise<SidecarConnectionInfo> {
    this.stopping = false;
    this.port = await this.findFreePort(48100);
    this.token = crypto.randomBytes(24).toString('hex');
    await this.spawnProcess();
    await this.waitForHealth();
    this.onStatusChange?.({ state: 'ready' });
    return this.getConnectionInfo();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const proc = this.child;
    if (!proc || proc.killed) {
      return;
    }

    try {
      await fetch(`http://127.0.0.1:${this.port}/internal/shutdown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
      });
    } catch {
      // Fall through to force termination
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (proc.pid && process.platform === 'win32') {
          execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => resolve());
        } else {
          proc.kill('SIGKILL');
          resolve();
        }
      }, 1500);

      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    this.child = null;
  }

  private async spawnProcess(): Promise<void> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUTF8: '1',
      ORGANIZER_HOST: '127.0.0.1',
      ORGANIZER_PORT: String(this.port),
      ORGANIZER_SIDECAR_TOKEN: this.token,
    };

    if (app.isPackaged) {
      const exePath = path.join(process.resourcesPath, 'backend', 'organizer-sidecar.exe');
      this.child = spawn(exePath, ['--host', '127.0.0.1', '--port', String(this.port)], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } else {
      const candidates = [
        path.resolve(app.getAppPath(), '..', '..', 'backend'),
        path.resolve(__dirname, '..', '..', '..', 'backend'),
      ];
      const backendRoot =
        candidates.find((dir) => fs.existsSync(path.join(dir, 'pyproject.toml'))) ?? candidates[0];
      const venvPython = path.join(backendRoot, '.venv', 'Scripts', 'python.exe');
      const pythonBin = fs.existsSync(venvPython) ? venvPython : 'python';
      this.child = spawn(
        pythonBin,
        ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(this.port)],
        {
          cwd: backendRoot,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
    }

    this.child.stdout?.on('data', (chunk: Buffer) => {
      console.log(`[sidecar] ${chunk.toString('utf8').trimEnd()}`);
    });
    this.child.stderr?.on('data', (chunk: Buffer) => {
      console.error(`[sidecar] ${chunk.toString('utf8').trimEnd()}`);
    });

    this.child.once('exit', (code, signal) => {
      if (this.stopping) {
        return;
      }
      console.error(`[sidecar] exited unexpectedly (code=${code}, signal=${signal})`);
      if (this.restartCount < this.maxRestarts) {
        this.restartCount += 1;
        this.onStatusChange?.({
          state: 'restarting',
          message: `后台服务异常退出，正在第 ${this.restartCount} 次尝试重连...`,
        });
        void this.start();
      } else {
        this.onStatusChange?.({
          state: 'error',
          message: '后台服务连续重启失败，请检查 Python 运行环境。',
        });
      }
    });
  }

  private async waitForHealth(): Promise<void> {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/healthz`);
        if (res.ok) {
          return;
        }
      } catch {
        // Sidecar still booting
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('FastAPI Sidecar health check timed out after 45s');
  }

  private findFreePort(startPort: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const tryPort = (candidate: number) => {
        const server = net.createServer();
        server.unref();
        server.on('error', () => {
          if (candidate - startPort > 200) {
            reject(new Error('No available localhost port for sidecar'));
          } else {
            tryPort(candidate + 1);
          }
        });
        server.listen(candidate, '127.0.0.1', () => {
          const address = server.address();
          const chosen = typeof address === 'object' && address ? address.port : candidate;
          server.close(() => resolve(chosen));
        });
      };
      tryPort(startPort);
    });
  }
}
