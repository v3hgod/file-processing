import { execFile, spawn } from 'node:child_process';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

await build({
  entryPoints: [
    path.join(rootDir, 'electron', 'main.ts'),
    path.join(rootDir, 'electron', 'preload.ts'),
  ],
  outdir: path.join(rootDir, 'dist-electron'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: true,
});

const vite = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', '5173'], {
  cwd: rootDir,
  shell: true,
  stdio: 'inherit',
});

async function waitForVite() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch('http://127.0.0.1:5173');
      if (res.ok) return;
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Vite dev server did not start in time');
}

await waitForVite();

const electronProc = spawn('npx', ['electron', '.'], {
  cwd: rootDir,
  shell: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: 'http://127.0.0.1:5173',
  },
});

electronProc.on('exit', (code) => {
  if (vite.pid && process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(vite.pid), '/T', '/F'], () => process.exit(code ?? 0));
  } else {
    vite.kill();
    process.exit(code ?? 0);
  }
});
