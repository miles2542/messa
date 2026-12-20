#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EXE = path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', 'messa.exe');
const LOCAL_APP_DATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const LOCK_PATH = path.join(LOCAL_APP_DATA, 'io.github.miles2542.messa', 'probe.lock');

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_COLLISION = 2;
const EXIT_TIMEOUT = 3;
const EXIT_AUTH_REQUIRED = 4;

const STATUS_EXIT_CODE = {
  ok: EXIT_OK,
  error: EXIT_ERROR,
  collision: EXIT_COLLISION,
  timeout: EXIT_TIMEOUT,
  'authentication-required': EXIT_AUTH_REQUIRED,
};

class ExitError extends Error {
  constructor(message, code = EXIT_ERROR) {
    super(message);
    this.code = code;
  }
}

function fail(message, code = EXIT_ERROR) {
  console.error(`[run-probe] ${message}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    probe: null,
    steps: null,
    window: null,
    out: null,
    snapshot: null,
    redact: false,
    perfMetrics: false,
    ready: null,
    delay: null,
    wait: 60,
    readyWait: 30,
    maxReloads: null,
    windowSize: null,
    noInject: false,
    observePaint: false,
    proxy: null,
    focus: false,
    queueWait: 120,
    exe: DEFAULT_EXE,
    testUrl: null,
    testProfile: null,
    testAccount: null,
    testAumid: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--probe':
        opts.probe = path.resolve(next());
        break;
      case '--steps':
        opts.steps = path.resolve(next());
        break;
      case '--window': {
        const val = next().toLowerCase();
        if (!['main', 'settings'].includes(val)) {
          fail(`invalid --window value "${val}" (expected main|settings)`);
        }
        opts.window = val;
        break;
      }
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--snapshot':
        opts.snapshot = path.resolve(next());
        break;
      case '--redact':
        opts.redact = true;
        break;
      case '--perf-metrics':
        opts.perfMetrics = true;
        break;
      case '--test-url':
        opts.testUrl = next();
        break;
      case '--test-profile':
        opts.testProfile = path.resolve(next());
        break;
      case '--test-account':
        opts.testAccount = next();
        break;
      case '--test-aumid':
        opts.testAumid = next();
        break;
      case '--ready': {
        const val = next().toLowerCase();
        if (!['chats', 'any', 'none', 'settings'].includes(val)) {
          fail(`invalid --ready value "${val}" (expected chats|any|none|settings)`);
        }
        opts.ready = val;
        break;
      }
      case '--delay': {
        const val = Number(next());
        if (!Number.isFinite(val) || val < 0) fail('invalid --delay value');
        opts.delay = val;
        break;
      }
      case '--wait': {
        const val = Number(next());
        if (!Number.isFinite(val) || val <= 0) fail('invalid --wait value');
        opts.wait = val;
        break;
      }
      case '--ready-wait': {
        const val = Number(next());
        if (!Number.isFinite(val) || val <= 0) fail('invalid --ready-wait value');
        opts.readyWait = val;
        break;
      }
      case '--max-reloads': {
        const val = Number(next());
        if (!Number.isInteger(val) || val < 0) fail('invalid --max-reloads value');
        opts.maxReloads = val;
        break;
      }
      case '--window-size':
        opts.windowSize = next();
        break;
      case '--no-inject':
        opts.noInject = true;
        break;
      case '--proxy':
        opts.proxy = next();
        break;
      case '--observe-paint':
        opts.observePaint = true;
        break;
      case '--focus':
        opts.focus = true;
        break;
      case '--no-focus':
        opts.focus = false;
        break;
      case '--queue-wait': {
        const val = Number(next());
        if (!Number.isFinite(val) || val < 0) fail('invalid --queue-wait value');
        opts.queueWait = val;
        break;
      }
      case '--exe':
        opts.exe = path.resolve(next());
        break;
      default:
        fail(`unknown argument: ${arg}`);
    }
  }

  if (!opts.probe && !opts.steps) {
    fail('missing required --probe <file.js> or --steps <steps.json>');
  }
  if (opts.probe && opts.steps) {
    fail('pass either --probe or --steps, not both');
  }
  if ((opts.testUrl && !opts.testProfile) || (!opts.testUrl && opts.testProfile)) {
    fail('both --test-url and --test-profile must be provided together', EXIT_COLLISION);
  }
  return opts;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another context.
    return err?.code === 'EPERM';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(queueWaitSec, token) {
  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  const deadline = Date.now() + queueWaitSec * 1000;

  while (true) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx');
      const payload = JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString(),
        token,
      });
      fs.writeFileSync(fd, payload, 'utf8');
      fs.closeSync(fd);
      return;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }

    let stale = false;
    try {
      const raw = fs.readFileSync(LOCK_PATH, 'utf8');
      const info = JSON.parse(raw);
      if (!isPidAlive(info?.pid)) {
        stale = true;
      }
    } catch {
      try {
        const stat = fs.statSync(LOCK_PATH);
        if (Date.now() - stat.mtimeMs > 5000) stale = true;
      } catch {
        stale = true;
      }
    }

    if (stale) {
      try {
        fs.unlinkSync(LOCK_PATH);
      } catch {
        // Another waiter may have already removed it.
      }
      continue;
    }

    if (Date.now() >= deadline) {
      fail(`timed out waiting for probe lock (${LOCK_PATH}) after ${queueWaitSec}s`, EXIT_COLLISION);
    }
    await sleep(200);
  }
}

function releaseLock(token) {
  try {
    const info = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    if (info?.token === token) {
      fs.unlinkSync(LOCK_PATH);
    }
  } catch {
    // Lock already gone or replaced.
  }
}

function findRunningMessaProcesses() {
  if (process.platform !== 'win32') return [];
  const psScript = [
    '$procs = @(Get-CimInstance Win32_Process -Filter "Name=\'messa.exe\'" -ErrorAction SilentlyContinue |',
    '  Select-Object ProcessId, ExecutablePath);',
    'if ($procs.Count -eq 0) { "[]" } else { $procs | ConvertTo-Json -Compress }',
  ].join(' ');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  ).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function buildSanitizedEnv(opts, outPath, runId) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('FMESS_') || key.startsWith('MESSA_')) continue;
    if (
      key.toUpperCase() === 'WEBVIEW2_USER_DATA_FOLDER' ||
      key.toUpperCase() === 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'
    ) {
      continue;
    }
    if (value !== undefined) env[key] = value;
  }
  if (opts.probe !== null) env.MESSA_PROBE = opts.probe;
  if (opts.steps !== null) env.MESSA_PROBE_STEPS = opts.steps;
  if (opts.window !== null) env.MESSA_PROBE_WINDOW = opts.window;
  env.MESSA_PROBE_OUT = outPath;
  env.MESSA_PROBE_EXIT = '1';
  env.MESSA_PROBE_RUN_ID = runId;
  env.MESSA_PROBE_WAIT = String(opts.wait);
  env.MESSA_PROBE_READY_WAIT = String(opts.readyWait);
  env.MESSA_PROBE_NO_FOCUS = opts.focus ? '0' : '1';
  if (opts.ready !== null) env.MESSA_PROBE_READY = opts.ready;
  if (opts.delay !== null) env.MESSA_PROBE_DELAY = String(opts.delay);
  if (opts.maxReloads !== null) env.MESSA_PROBE_MAX_RELOADS = String(opts.maxReloads);
  if (opts.windowSize !== null) env.MESSA_WINDOW_SIZE = opts.windowSize;
  if (opts.snapshot !== null) env.MESSA_SNAPSHOT = opts.snapshot;
  if (opts.redact) env.MESSA_SNAPSHOT_REDACT = '1';
  if (opts.perfMetrics) env.MESSA_PROBE_PERF_METRICS = '1';
  if (opts.noInject) env.MESSA_NO_INJECT = '1';
  if (opts.proxy !== null) env.MESSA_PROXY = opts.proxy;
  if (opts.observePaint) env.MESSA_PROBE_OBSERVE_PAINT = '1';
  if (opts.testUrl !== null) env.MESSA_TEST_URL = opts.testUrl;
  if (opts.testProfile !== null) env.MESSA_TEST_PROFILE = opts.testProfile;
  if (opts.testAccount !== null) env.MESSA_TEST_ACCOUNT = opts.testAccount;
  if (opts.testAumid !== null) env.MESSA_TEST_AUMID = opts.testAumid;
  return env;
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.exe)) {
    fail(`executable not found: ${opts.exe}`);
  }

  const runId = crypto.randomUUID();
  const outPath =
    opts.out || path.join(os.tmpdir(), `messa-probe-${runId}.json`);
  const logPath = `${outPath}.log`;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (opts.snapshot) fs.mkdirSync(path.dirname(opts.snapshot), { recursive: true });

  // Remove any stale report from a previous run at the same path.
  try {
    fs.unlinkSync(outPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const synthetic = Boolean(opts.testUrl && opts.testProfile);
  if (!synthetic) {
    await acquireLock(opts.queueWait, runId);
  }
  let child = null;
  let logStream = null;
  let outerTimer = null;
  let killedByTimeout = false;
  let exitCode = EXIT_ERROR;

  try {
    if (!synthetic) {
      const running = findRunningMessaProcesses();
      if (running.length > 0) {
        const desc = running
          .map((p) => `PID ${p.ProcessId}${p.ExecutablePath ? ` (${p.ExecutablePath})` : ''}`)
          .join(', ');
        throw new ExitError(
          `refusing to run probe while interactive messa.exe is already running: ${desc}. Close it manually first.`,
          EXIT_COLLISION,
        );
      }
    }

    const env = buildSanitizedEnv(opts, outPath, runId);
    logStream = fs.createWriteStream(logPath, { flags: 'w' });
    child = spawn(opts.exe, [], {
      windowsHide: true,
      shell: false,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    child.stdout.pipe(logStream);
    child.stderr.pipe(logStream);

    const outerTimeoutMs = Math.ceil((opts.wait + opts.readyWait + 25) * 1000);
    outerTimer = setTimeout(() => {
      if (child && child.exitCode === null && !child.killed) {
        killedByTimeout = true;
        console.error(`[run-probe] outer timeout (${outerTimeoutMs} ms); killing child PID ${child.pid}`);
        try {
          child.kill('SIGKILL');
        } catch {
          try {
            child.kill();
          } catch {}
        }
      }
    }, outerTimeoutMs);

    const exitResult = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    clearTimeout(outerTimer);
    outerTimer = null;

    await new Promise((resolve) => logStream.end(resolve));
    logStream = null;

    if (killedByTimeout) {
      throw new ExitError(`probe child timed out and was killed (log: ${logPath})`, EXIT_TIMEOUT);
    }

    if (!fs.existsSync(outPath)) {
      throw new ExitError(
        `messa.exe exited with code ${exitResult.code} (signal ${exitResult.signal}) without writing report ${outPath} (log: ${logPath})`,
        EXIT_ERROR,
      );
    }

    let report;
    try {
      report = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    } catch (err) {
      throw new ExitError(`invalid JSON report at ${outPath}: ${err.message} (log: ${logPath})`, EXIT_ERROR);
    }

    if (!report || typeof report.status !== 'string') {
      throw new ExitError(`malformed probe report at ${outPath} (log: ${logPath})`, EXIT_ERROR);
    }

    if (opts.snapshot && report.snapshotSaved !== true) {
      console.error(`[run-probe] warning: snapshot was not saved (${opts.snapshot})`);
    }

    console.log(JSON.stringify(report));

    if (typeof exitResult.code === 'number' && exitResult.code !== 0) {
      exitCode = exitResult.code;
    } else {
      exitCode = STATUS_EXIT_CODE[report.status] ?? EXIT_ERROR;
    }
  } catch (err) {
    if (err instanceof ExitError) {
      console.error(`[run-probe] ${err.message}`);
      exitCode = err.code;
    } else {
      throw err;
    }
  } finally {
    if (outerTimer) clearTimeout(outerTimer);
    if (logStream) logStream.end();
    if (!synthetic) releaseLock(runId);
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error(`[run-probe] fatal: ${err?.stack || err}`);
  process.exit(EXIT_ERROR);
});
