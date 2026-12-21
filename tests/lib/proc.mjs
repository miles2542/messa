import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function rmDirWithRetry(dir, attempts = 8) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      if (!fs.existsSync(dir)) return true;
    } catch {
      await sleep(250 * (i + 1));
    }
  }
  return !fs.existsSync(dir);
}

export function runCmd(cmd, args, { cwd = REPO_ROOT, label, env, windowsHide = true } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      env,
      windowsHide,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.once('close', (code) => {
      const endedAt = Date.now();
      resolve({
        label,
        ok: code === 0,
        code: code ?? 1,
        wallMs: endedAt - startedAt,
        startedAt,
        endedAt,
        stdout,
        stderr,
      });
    });
    child.once('error', (err) => {
      const endedAt = Date.now();
      resolve({
        label,
        ok: false,
        code: 1,
        wallMs: endedAt - startedAt,
        startedAt,
        endedAt,
        stdout,
        stderr: String(err?.message || err),
      });
    });
  });
}
