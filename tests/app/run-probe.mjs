#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PROBE_PROFILE,
  LIVE_QUEUE_DIR,
  acquireLease,
  attachLease,
  getProcessInfo,
  isLiveMessaRunning,
  isProfileInUse,
  parsePriority,
} from './probe-queue.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EXE = path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', 'messa.exe');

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
    priority: 'normal',
    label: null,
    leaseToken: null,
    exe: DEFAULT_EXE,
    testUrl: null,
    testProfile: null,
    testAccount: null,
    testAumid: null,
    probeProfile: null,
    useLiveProfile: false,
    login: false,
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
      case '--priority': {
        try {
          opts.priority = parsePriority(next());
        } catch (err) {
          fail(err.message);
        }
        break;
      }
      case '--label':
        opts.label = next();
        break;
      case '--lease-token':
        opts.leaseToken = next();
        break;
      case '--exe':
        opts.exe = path.resolve(next());
        break;
      case '--probe-profile':
        opts.probeProfile = path.resolve(next());
        break;
      case '--use-live-profile':
        opts.useLiveProfile = true;
        break;
      case '--login':
        opts.login = true;
        break;
      default:
        fail(`unknown argument: ${arg}`);
    }
  }

  if (opts.login) {
    if (opts.probe || opts.steps) {
      fail('--login cannot be combined with --probe or --steps');
    }
    if (opts.testUrl || opts.testProfile) {
      fail('--login cannot be combined with --test-url or --test-profile');
    }
    if (opts.useLiveProfile) {
      fail('--login cannot be combined with --use-live-profile');
    }
    return opts;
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
  if (opts.useLiveProfile && opts.probeProfile) {
    fail('pass either --probe-profile or --use-live-profile, not both');
  }
  return opts;
}

function buildSanitizedEnv(opts, outPath, runId, probeProfile = null) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('MESSA_')) continue;
    if (
      key.toUpperCase() === 'WEBVIEW2_USER_DATA_FOLDER' ||
      key.toUpperCase() === 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'
    ) {
      continue;
    }
    if (value !== undefined) env[key] = value;
  }
  if (probeProfile !== null) env.MESSA_PROBE_PROFILE = probeProfile;
  if (opts.login) return env;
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

  if (opts.login) {
    const probeProfile = opts.probeProfile || DEFAULT_PROBE_PROFILE;
    const inUse = isProfileInUse(probeProfile);
    if (inUse.inUse) {
      fail(`probe profile "${probeProfile}" is already in use`, EXIT_COLLISION);
    }
    fs.mkdirSync(probeProfile, { recursive: true });
    console.error(
      `[run-probe] opening dedicated probe profile "${probeProfile}" for interactive sign-in. Sign in to Messenger and close the window when done.`,
    );
    const env = buildSanitizedEnv(opts, null, null, probeProfile);
    const child = spawn(opts.exe, [], {
      windowsHide: false,
      shell: false,
      detached: false,
      stdio: 'inherit',
      env,
    });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (c) => resolve(c ?? 0));
    });
    process.exit(code);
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
  const probeProfile =
    synthetic || opts.useLiveProfile ? null : opts.probeProfile || DEFAULT_PROBE_PROFILE;
  const queueDir = probeProfile ? path.join(probeProfile, 'probe-queue') : LIVE_QUEUE_DIR;
  const label =
    opts.label ||
    path.basename(opts.probe || opts.steps || 'probe');
  let lease = null;
  let child = null;
  let childExited = false;
  let logStream = null;
  let outerTimer = null;
  let killedByTimeout = false;
  let exitCode = EXIT_ERROR;

  const onSignal = () => {
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill();
      } catch {}
    }
    if (lease) {
      try {
        lease.clearChild();
        lease.release();
      } catch {}
    }
    process.exit(EXIT_ERROR);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    if (!synthetic) {
      if (opts.leaseToken) {
        try {
          lease = attachLease(opts.leaseToken, queueDir);
        } catch (err) {
          throw new ExitError(`invalid --lease-token: ${err.message}`, EXIT_COLLISION);
        }
      } else {
        try {
          lease = await acquireLease({
            priority: opts.priority,
            label,
            worktree: REPO_ROOT,
            queueDir,
            queueWaitSec: opts.queueWait,
            onWait: ({ position, waiting, ticketId }) => {
              console.error(`[run-probe] queued (${ticketId}, position ${position}/${waiting}, priority=${opts.priority})`);
            },
          });
        } catch (err) {
          throw new ExitError(err.message, EXIT_COLLISION);
        }
      }

      if (probeProfile) {
        const inUse = isProfileInUse(probeProfile);
        if (inUse.inUse) {
          const desc = inUse.processes.length
            ? inUse.processes
                .map((p) => `PID ${p.ProcessId}${p.ExecutablePath ? ` (${p.ExecutablePath})` : ''}`)
                .join(', ')
            : `EBWebView marker ${inUse.marker} active`;
          throw new ExitError(
            `refusing to run probe while another process is using probe profile "${probeProfile}": ${desc}.`,
            EXIT_COLLISION,
          );
        }
      } else {
        const live = isLiveMessaRunning();
        if (live.held) {
          const desc = live.processes.length
            ? live.processes
                .map((p) => `PID ${p.ProcessId}${p.ExecutablePath ? ` (${p.ExecutablePath})` : ''}`)
                .join(', ')
            : `mutex ${live.mutex} held`;
          throw new ExitError(
            `refusing to run probe while interactive live messa.exe is already running: ${desc}. Close it manually first.`,
            EXIT_COLLISION,
          );
        }
      }
    }

    const env = buildSanitizedEnv(opts, outPath, runId, probeProfile);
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

    if (lease && Number.isInteger(child.pid)) {
      try {
        const info = getProcessInfo(child.pid);
        if (!childExited && child.exitCode === null) {
          lease.updateChild({
            childPid: child.pid,
            childCreatedAt: info?.createdAt ?? null,
            childExe: info?.exe ?? opts.exe,
          });
        }
      } catch {
        // Best-effort child tracking; still record PID without crashing probe.
      }
    }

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
      child.once('close', (code, signal) => {
        childExited = true;
        resolve({ code, signal });
      });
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
    if (report.status === 'authentication-required' && probeProfile) {
      console.error(
        `[run-probe] probe profile "${probeProfile}" is not signed in. Run: node tests/app/run-probe.mjs --login`,
      );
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
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (outerTimer) clearTimeout(outerTimer);
    if (logStream) logStream.end();
    if (lease) {
      try {
        lease.clearChild();
      } catch {}
      try {
        lease.release();
      } catch {}
    }
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error(`[run-probe] fatal: ${err?.stack || err}`);
  process.exit(EXIT_ERROR);
});
