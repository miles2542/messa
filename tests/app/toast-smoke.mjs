#!/usr/bin/env node
// Non-target\debug Windows toast AUMID smoke check.
// Copies messa.exe outside target\debug so tauri-plugin-notification registers
// and exercises a dedicated test AUMID without touching production HKCU keys.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../fixture/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EXE = path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', 'messa.exe');
const RUN_PROBE = path.join(REPO_ROOT, 'tests', 'app', 'run-probe.mjs');

const PROD_AUMID = 'io.github.miles2542.messa';
const PROD_KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${PROD_AUMID}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function rmDirWithRetry(dir, attempts = 8) {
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

function queryRegKey(keyPath) {
  try {
    const out = execFileSync('reg.exe', ['query', keyPath], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const values = {};
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^\s{4}(\S+)\s+REG_\w+\s+(.*)$/);
      if (m) values[m[1]] = m[2].trim();
    }
    return { exists: true, values };
  } catch {
    return { exists: false, values: {} };
  }
}

function deleteSmokeKey(smokeKey) {
  try {
    execFileSync('reg.exe', ['delete', smokeKey, '/f'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    // Key may not exist if run failed early.
  }
}

function normalizePath(p) {
  return path.resolve(p).replaceAll('/', '\\').toLowerCase();
}

function spawnRunProbe(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUN_PROBE, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.once('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('[toast-smoke] Windows only');
    process.exit(1);
  }
  if (!fs.existsSync(DEFAULT_EXE)) {
    console.error(`[toast-smoke] executable not found: ${DEFAULT_EXE}`);
    process.exit(1);
  }

  const prodBefore = queryRegKey(PROD_KEY);
  const runId = crypto.randomBytes(4).toString('hex');
  const smokeAumid = `io.github.miles2542.messa.toast-smoke-${runId}`;
  const smokeKey = `HKCU\\Software\\Classes\\AppUserModelId\\${smokeAumid}`;
  const stageDir = path.join(os.tmpdir(), `messa-toast-${runId}`);
  const binDir = path.join(stageDir, 'bin');
  const profileDir = path.join(stageDir, 'profile');
  const stagedExe = path.join(binDir, 'messa.exe');
  const probeScriptPath = path.join(stageDir, 'click-test-notification.js');
  const reportPath = path.join(stageDir, 'report.json');

  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  fs.copyFileSync(DEFAULT_EXE, stagedExe);

  const probeScript = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let btn = null;
for (let i = 0; i < 40; i += 1) {
  btn = document.getElementById('test-notification');
  if (btn && document.getElementById('version')?.textContent?.trim()) break;
  await sleep(100);
}
if (!btn) throw new Error('#test-notification button not found in settings.html');
const resultEl = document.getElementById('test-result');
const beforeText = (resultEl?.textContent || '').trim();
btn.click();
let statusText = '';
for (let i = 0; i < 50; i += 1) {
  statusText = (resultEl?.textContent || '').trim();
  if (statusText && statusText !== beforeText) break;
  await sleep(100);
}
if (!statusText) throw new Error('test_notification did not populate #test-result');
if (!/^Sent\\./i.test(statusText) && !/^Đã gửi\\./i.test(statusText)) {
  throw new Error('test_notification reported failure: ' + statusText);
}
return { statusText };
`;
  fs.writeFileSync(probeScriptPath, probeScript, 'utf8');

  const fixture = await startFixtureServer({ port: 0, host: '127.0.0.1' });
  let smokeKeyInfo = null;
  let probeReport = null;
  let err = null;

  try {
    // Ensure a clean dedicated key before running.
    deleteSmokeKey(smokeKey);

    const proc = await spawnRunProbe([
      '--exe', stagedExe,
      '--test-url', fixture.url,
      '--test-profile', profileDir,
      '--test-aumid', smokeAumid,
      '--window', 'settings',
      '--probe', probeScriptPath,
      '--out', reportPath,
      '--wait', '45',
    ]);

    if (!fs.existsSync(reportPath)) {
      throw new Error(`missing probe report (exit ${proc.code}): ${proc.stderr.trim() || proc.stdout.trim()}`);
    }
    probeReport = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    if (proc.code !== 0 || probeReport.status !== 'ok') {
      throw new Error(`toast probe failed: status=${probeReport.status} error=${probeReport.error || proc.stderr.trim()}`);
    }

    smokeKeyInfo = queryRegKey(smokeKey);
    if (!smokeKeyInfo.exists) {
      throw new Error(`expected HKCU key ${smokeKey} to exist after run`);
    }
    const displayName = smokeKeyInfo.values.DisplayName;
    if (displayName !== 'Messa') {
      throw new Error(`expected DisplayName="Messa", got ${JSON.stringify(displayName)}`);
    }
    const expectedIcon = path.join(profileDir, 'notification-icon-default.png');
    const legacyIcon = path.join(profileDir, 'notification-icon.png');
    const iconUri = smokeKeyInfo.values.IconUri;
    if (!iconUri || normalizePath(iconUri) !== normalizePath(expectedIcon)) {
      throw new Error(`expected IconUri="${expectedIcon}", got ${JSON.stringify(iconUri)}`);
    }
    if (!fs.existsSync(expectedIcon)) {
      throw new Error(`expected notification icon file at ${expectedIcon}`);
    }
    if (!fs.existsSync(legacyIcon)) {
      throw new Error(`expected legacy notification icon file at ${legacyIcon}`);
    }
    if (Buffer.compare(fs.readFileSync(expectedIcon), fs.readFileSync(legacyIcon)) !== 0) {
      throw new Error(`expected ${legacyIcon} to be byte-identical to ${expectedIcon}`);
    }
  } catch (e) {
    err = e;
  } finally {
    await fixture.close();
    deleteSmokeKey(smokeKey);
    const smokeAfter = queryRegKey(smokeKey);
    const prodAfter = queryRegKey(PROD_KEY);
    const cleanupOk = await rmDirWithRetry(stageDir);

    const prodUntouched =
      prodBefore.exists === prodAfter.exists &&
      JSON.stringify(prodBefore.values) === JSON.stringify(prodAfter.values);

    if (!err && smokeAfter.exists) {
      err = new Error(`cleanup failed: ${smokeKey} still exists`);
    }
    if (!err && !prodUntouched) {
      err = new Error(`production HKCU key ${PROD_KEY} changed unexpectedly!`);
    }
    if (!err && !cleanupOk) {
      err = new Error(`failed to remove staging directory ${stageDir}`);
    }

    const summary = {
      ok: !err,
      aumid: smokeAumid,
      stagedExeOutsideTargetDebug: !stagedExe.toLowerCase().includes(`${path.sep}target${path.sep}debug${path.sep}`),
      displayName: smokeKeyInfo?.values?.DisplayName ?? null,
      iconUriExists: Boolean(smokeKeyInfo?.values?.IconUri && smokeKeyInfo.values.IconUri.toLowerCase().includes('notification-icon-default.png')),
      statusText: probeReport?.result?.statusText ?? null,
      smokeKeyDeleted: !smokeAfter.exists,
      productionKeyUntouched: prodUntouched,
      tempCleaned: cleanupOk,
      ...(err ? { error: err.message } : {}),
    };
    console.log(JSON.stringify(summary, null, 2));
    if (err) process.exit(1);
  }
}

main().catch((e) => {
  console.error(`[toast-smoke] fatal: ${e?.stack || e}`);
  process.exit(1);
});
