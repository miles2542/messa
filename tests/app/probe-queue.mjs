#!/usr/bin/env node
// Priority + FIFO probe queue with stale-lease orphan recovery and exact live-mutex checking.
//
// Queue root: %LOCALAPPDATA%\io.github.miles2542.messa\probe-queue\
//   tickets/<ticketId>.json   per-waiter atomic ticket
//   lease.json                active holder lease (token-checked)
//
// CLI:
//   node tests/app/probe-queue.mjs status
//   node tests/app/probe-queue.mjs bump <ticketId-or-prefix> [priority=0]
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCAL_APP_DATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

export const DEFAULT_PROBE_PROFILE = path.join(
  LOCAL_APP_DATA,
  'io.github.miles2542.messa-probe',
);
export const DEFAULT_QUEUE_DIR = path.join(DEFAULT_PROBE_PROFILE, 'probe-queue');
export const LIVE_QUEUE_DIR = path.join(
  LOCAL_APP_DATA,
  'io.github.miles2542.messa',
  'probe-queue',
);
export const LIVE_MUTEX_NAME = 'io.github.miles2542.messa-sim';
export const LIVE_PROFILE_MARKER = 'io.github.miles2542.messa\\EBWebView';
export const PRIORITY_NAMES = Object.freeze({
  high: 0,
  normal: 5,
  low: 9,
});
const HEARTBEAT_INTERVAL_MS = 3000;
const POLL_INTERVAL_MS = 250;
const PROCESS_INFO_CACHE_MS = 3000;
const CORRUPT_GRACE_MS = 2000;
const RECLAIM_LOCK_STALE_MS = 15000;
const processInfoCache = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms) {
  const buf = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buf, 0, 0, ms);
}

export function parsePriority(raw, defaultValue = PRIORITY_NAMES.normal) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 0 && raw <= 9) return raw;
    throw new Error(`invalid priority "${raw}" (expected high|normal|low or integer 0..9)`);
  }
  const s = String(raw).trim().toLowerCase();
  if (Object.hasOwn(PRIORITY_NAMES, s)) return PRIORITY_NAMES[s];
  if (/^[0-9]$/.test(s)) return Number(s);
  throw new Error(`invalid priority "${raw}" (expected high|normal|low or integer 0..9)`);
}

export function formatPriority(priority) {
  if (priority === 0) return '0(high)';
  if (priority === 5) return '5(normal)';
  if (priority === 9) return '9(low)';
  return String(priority);
}

export function queuePaths(queueDir = DEFAULT_QUEUE_DIR) {
  return {
    root: queueDir,
    ticketsDir: path.join(queueDir, 'tickets'),
    leasePath: path.join(queueDir, 'lease.json'),
    reclaimLockPath: path.join(queueDir, 'lease.reclaim.lock'),
  };
}

function ensureQueueDirs(queueDir) {
  const paths = queuePaths(queueDir);
  fs.mkdirSync(paths.ticketsDir, { recursive: true });
  return paths;
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another security context.
    return err?.code === 'EPERM';
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  fs.writeFileSync(tmp, content, 'utf8');
  let lastErr = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES' && err?.code !== 'EBUSY') {
        break;
      }
      sleepSync(15 + attempt * 10);
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {}
  throw lastErr;
}

function readJsonFile(filePath) {
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      return { ok: true, data };
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: false, missing: true };
      if (err?.code === 'EPERM' || err?.code === 'EACCES' || err?.code === 'EBUSY') {
        lastErr = err;
        sleepSync(10 + attempt * 10);
        continue;
      }
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        return { ok: false, missing: true };
      }
      return { ok: false, corrupt: true, mtimeMs, error: err };
    }
  }
  return { ok: false, corrupt: true, mtimeMs: Date.now(), error: lastErr };
}

function safeUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

const PS_TIMEOUT_MS = 30000;

function runPowerShell(psScript, timeout = PS_TIMEOUT_MS) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { encoding: 'utf8', windowsHide: true, timeout },
  ).trim();
}

export function getProcessInfoMap(pids, { fresh = false } = {}) {
  const unique = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  const map = new Map();
  if (unique.length === 0) return map;

  if (process.platform !== 'win32') {
    for (const pid of unique) {
      if (isPidAlive(pid)) {
        map.set(pid, { pid, createdAt: null, exe: null });
      }
    }
    return map;
  }

  const now = Date.now();
  const toQuery = [];
  for (const pid of unique) {
    if (!isPidAlive(pid)) {
      processInfoCache.delete(pid);
      continue;
    }
    if (!fresh) {
      const cached = processInfoCache.get(pid);
      if (cached && now - cached.ts < PROCESS_INFO_CACHE_MS) {
        map.set(pid, cached.info);
        continue;
      }
    }
    toQuery.push(pid);
  }
  if (toQuery.length === 0) return map;

  // Query Win32 process handles directly via .NET instead of WMI/CIM (`Get-CimInstance`),
  // which frequently stalls past timeout on cold Windows CI runners under parallel load.
  const idList = toQuery.join(',');
  const psScript = [
    `$ids = @(${idList});`,
    '$procs = @();',
    'foreach ($id in $ids) {',
    '  $p = $null;',
    '  try {',
    '    $p = [System.Diagnostics.Process]::GetProcessById($id);',
    '    $cd = try { $p.StartTime.ToUniversalTime().ToString("o") } catch { $null };',
    '    $exe = try { $p.MainModule.FileName } catch { $null };',
    '    $procs += @{ pid = $id; createdAt = $cd; exe = $exe };',
    '  } catch {} finally { if ($p) { $p.Dispose() } }',
    '}',
    'if ($procs.Count -eq 0) { "[]" } else { ConvertTo-Json -InputObject $procs -Compress }',
  ].join(' ');
  const out = runPowerShell(psScript);
  const returned = new Set();
  if (out) {
    const parsed = JSON.parse(out);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const row of rows) {
      if (row && Number.isInteger(row.pid)) {
        const info = {
          pid: row.pid,
          createdAt: typeof row.createdAt === 'string' ? row.createdAt : null,
          exe: typeof row.exe === 'string' ? row.exe : null,
        };
        returned.add(row.pid);
        map.set(row.pid, info);
        processInfoCache.set(row.pid, { info, ts: now });
      }
    }
  }
  for (const pid of toQuery) {
    if (!returned.has(pid)) processInfoCache.delete(pid);
  }
  return map;
}

let cachedSelfCreatedAt;
export function getProcessInfo(pid, opts = {}) {
  return getProcessInfoMap([pid], opts).get(pid) || null;
}

export function getSelfCreatedAt() {
  if (cachedSelfCreatedAt === undefined) {
    cachedSelfCreatedAt = getProcessInfo(process.pid, { fresh: true })?.createdAt ?? null;
  }
  return cachedSelfCreatedAt;
}

export function isSameProcessAlive(pid, expectedCreatedAt, infoMap = null, opts = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (!isPidAlive(pid)) return false;
  if (!expectedCreatedAt) return true;
  if (pid === process.pid && cachedSelfCreatedAt && expectedCreatedAt === cachedSelfCreatedAt) {
    return true;
  }
  const info = infoMap ? infoMap.get(pid) : getProcessInfo(pid, opts);
  if (!info) return false;
  if (!info.createdAt) return true;
  return info.createdAt === expectedCreatedAt;
}

export function isProfileInUse(profileDir) {
  const marker = path.join(path.resolve(profileDir), 'EBWebView');
  if (process.platform !== 'win32') {
    return { inUse: false, marker, processes: [] };
  }
  const escapedMarker = marker.replace(/'/g, "''");
  const psScript = [
    `$marker = '${escapedMarker}';`,
    'if ([System.Diagnostics.Process]::GetProcessesByName("msedgewebview2").Count -eq 0) {',
    '  @{ inUse = $false; marker = $marker; processes = @() } | ConvertTo-Json -Compress -Depth 4;',
    '  exit 0;',
    '}',
    '$all = @(Get-CimInstance Win32_Process -Filter "Name=\'messa.exe\' OR Name=\'msedgewebview2.exe\'" -ErrorAction SilentlyContinue |',
    '  Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine);',
    '$parents = @{};',
    'foreach ($p in $all) {',
    '  if ($p.Name -ieq "msedgewebview2.exe" -and $p.CommandLine -and $p.CommandLine.IndexOf($marker, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {',
    '    $parents[[int]$p.ParentProcessId] = $true;',
    '  }',
    '}',
    '$matched = @($all | Where-Object { $_.Name -ieq "messa.exe" -and $parents.ContainsKey([int]$_.ProcessId) });',
    '$procs = @($matched | ForEach-Object { @{ ProcessId = [int]$_.ProcessId; ExecutablePath = $_.ExecutablePath } });',
    '@{ inUse = ($procs.Count -gt 0 -or $parents.Count -gt 0); marker = $marker; processes = $procs } | ConvertTo-Json -Compress -Depth 4',
  ].join(' ');
  const out = runPowerShell(psScript);
  if (!out) return { inUse: false, marker, processes: [] };
  const parsed = JSON.parse(out);
  return {
    inUse: Boolean(parsed.inUse),
    marker: parsed.marker || marker,
    processes: Array.isArray(parsed.processes)
      ? parsed.processes
      : parsed.processes
        ? [parsed.processes]
        : [],
  };
}

export function isLiveMessaRunning() {
  if (process.platform !== 'win32') {
    return { held: false, denied: false, mutex: LIVE_MUTEX_NAME, processes: [] };
  }
  const psScript = [
    `$mutexName = '${LIVE_MUTEX_NAME}';`,
    `$marker = '${LIVE_PROFILE_MARKER}';`,
    '$held = $false; $denied = $false; $m = $null;',
    'try {',
    '  $held = [System.Threading.Mutex]::TryOpenExisting($mutexName, [ref]$m);',
    '  if ($m) { $m.Close() }',
    '} catch [System.UnauthorizedAccessException] {',
    '  $held = $true; $denied = $true;',
    '}',
    '$procs = @();',
    'if ($held) {',
    '  $all = @(Get-CimInstance Win32_Process -Filter "Name=\'messa.exe\' OR Name=\'msedgewebview2.exe\'" -ErrorAction SilentlyContinue |',
    '    Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine);',
    '  $liveParents = @{};',
    '  foreach ($p in $all) {',
    '    if ($p.Name -ieq "msedgewebview2.exe" -and $p.CommandLine -and $p.CommandLine.IndexOf($marker, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {',
    '      $liveParents[[int]$p.ParentProcessId] = $true;',
    '    }',
    '  }',
    '  $hosts = @($all | Where-Object { $_.Name -ieq "messa.exe" });',
    '  $matched = @($hosts | Where-Object { $liveParents.ContainsKey([int]$_.ProcessId) });',
    '  $target = if ($matched.Count -gt 0) { $matched } else { $hosts };',
    '  $procs = @($target | ForEach-Object { @{ ProcessId = [int]$_.ProcessId; ExecutablePath = $_.ExecutablePath } });',
    '}',
    '@{ held = $held; denied = $denied; mutex = $mutexName; processes = $procs } | ConvertTo-Json -Compress -Depth 4',
  ].join(' ');
  const out = runPowerShell(psScript);
  if (!out) return { held: false, denied: false, mutex: LIVE_MUTEX_NAME, processes: [] };
  const parsed = JSON.parse(out);
  return {
    held: Boolean(parsed.held),
    denied: Boolean(parsed.denied),
    mutex: parsed.mutex || LIVE_MUTEX_NAME,
    processes: Array.isArray(parsed.processes)
      ? parsed.processes
      : parsed.processes
        ? [parsed.processes]
        : [],
  };
}

function compareTickets(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const ta = Date.parse(a.enqueuedAt) || 0;
  const tb = Date.parse(b.enqueuedAt) || 0;
  if (ta !== tb) return ta - tb;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function loadRawTickets(ticketsDir) {
  let entries;
  try {
    entries = fs.readdirSync(ticketsDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const items = [];
  for (const name of entries) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    const filePath = path.join(ticketsDir, name);
    const res = readJsonFile(filePath);
    if (res.missing) continue;
    if (res.corrupt) {
      items.push({ corrupt: true, filePath, name, mtimeMs: res.mtimeMs });
      continue;
    }
    const d = res.data;
    if (
      !d ||
      typeof d.id !== 'string' ||
      !Number.isInteger(d.priority) ||
      !Number.isInteger(d.pid)
    ) {
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {}
      items.push({ corrupt: true, filePath, name, mtimeMs });
      continue;
    }
    items.push({ corrupt: false, filePath, name, data: d });
  }
  return items;
}

function pruneAndSortTickets(queueDir, { pruneDead = true } = {}) {
  const { ticketsDir } = queuePaths(queueDir);
  const raw = loadRawTickets(ticketsDir);
  const candidatePids = [];
  for (const item of raw) {
    if (item.corrupt) continue;
    const isSelf =
      item.data.pid === process.pid &&
      cachedSelfCreatedAt &&
      item.data.processCreatedAt === cachedSelfCreatedAt;
    if (!isSelf && isPidAlive(item.data.pid) && item.data.processCreatedAt) {
      candidatePids.push(item.data.pid);
    }
  }
  const infoMap = candidatePids.length > 0 ? getProcessInfoMap(candidatePids) : new Map();
  const live = [];
  const pruned = [];

  for (const item of raw) {
    if (item.corrupt) {
      if (pruneDead && Date.now() - item.mtimeMs > CORRUPT_GRACE_MS) {
        if (safeUnlink(item.filePath)) pruned.push(item.name);
      }
      continue;
    }
    const alive = isSameProcessAlive(item.data.pid, item.data.processCreatedAt, infoMap);
    if (alive) {
      live.push(item.data);
    } else if (pruneDead) {
      if (safeUnlink(item.filePath)) pruned.push(item.name);
    }
  }
  live.sort(compareTickets);
  return { live, pruned };
}

function killExactOrphanChild(lease) {
  const childPid = lease?.childPid;
  const childCreatedAt = lease?.childCreatedAt;
  const childExe = lease?.childExe;
  if (!Number.isInteger(childPid) || childPid <= 0) return { killed: false, reason: 'no-child' };
  if (!childCreatedAt) return { killed: false, reason: 'missing-created-at' };
  if (!isPidAlive(childPid)) return { killed: false, reason: 'already-dead' };

  const info = getProcessInfo(childPid, { fresh: true });
  if (!info) return { killed: false, reason: 'not-found' };
  if (!info.createdAt || info.createdAt !== childCreatedAt) {
    return { killed: false, reason: 'created-at-mismatch' };
  }
  const exeLower = (info.exe || '').toLowerCase();
  if (!exeLower.endsWith('\\messa.exe') && !exeLower.endsWith('/messa.exe')) {
    return { killed: false, reason: `unexpected-exe:${info.exe || 'unknown'}` };
  }
  if (childExe && info.exe && childExe.toLowerCase() !== info.exe.toLowerCase()) {
    return { killed: false, reason: 'recorded-exe-mismatch' };
  }

  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill.exe', ['/PID', String(childPid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10000,
      });
    } else {
      process.kill(childPid, 'SIGKILL');
    }
    return { killed: true, pid: childPid, exe: info.exe };
  } catch (err) {
    return { killed: false, reason: `kill-failed:${err?.message || err}` };
  }
}

function tryAcquireReclaimLock(reclaimLockPath) {
  try {
    const fd = fs.openSync(reclaimLockPath, 'wx');
    fs.writeFileSync(
      fd,
      JSON.stringify({
        pid: process.pid,
        processCreatedAt: getSelfCreatedAt(),
        createdAt: new Date().toISOString(),
      }),
      'utf8',
    );
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if (err?.code !== 'EEXIST') return false;
  }
  const res = readJsonFile(reclaimLockPath);
  if (res.missing) return false;
  if (res.ok) {
    const alive = isSameProcessAlive(res.data?.pid, res.data?.processCreatedAt);
    const ageMs = Date.now() - (Date.parse(res.data?.createdAt) || 0);
    if (!alive || ageMs > RECLAIM_LOCK_STALE_MS) {
      safeUnlink(reclaimLockPath);
    }
  } else if (res.corrupt && Date.now() - res.mtimeMs > CORRUPT_GRACE_MS) {
    safeUnlink(reclaimLockPath);
  }
  return false;
}

function tryReclaimStaleLease(paths, observedToken, { killOrphan = true } = {}) {
  if (!tryAcquireReclaimLock(paths.reclaimLockPath)) return { reclaimed: false };
  try {
    const res = readJsonFile(paths.leasePath);
    if (res.missing) return { reclaimed: false };
    if (res.corrupt) {
      if (observedToken === '__corrupt__' && Date.now() - res.mtimeMs > CORRUPT_GRACE_MS) {
        safeUnlink(paths.leasePath);
        return { reclaimed: true, orphan: null };
      }
      return { reclaimed: false };
    }
    const lease = res.data;
    if (lease?.token !== observedToken) {
      return { reclaimed: false };
    }
    // Re-verify holder is dead inside the reclaim critical section.
    if (isSameProcessAlive(lease.runnerPid, lease.runnerCreatedAt, null, { fresh: true })) {
      return { reclaimed: false };
    }
    const orphan = killOrphan ? killExactOrphanChild(lease) : null;
    // Final token check before unlink.
    const check = readJsonFile(paths.leasePath);
    if (check.ok && check.data?.token === observedToken) {
      safeUnlink(paths.leasePath);
      return { reclaimed: true, orphan };
    }
    return { reclaimed: false, orphan };
  } finally {
    safeUnlink(paths.reclaimLockPath);
  }
}

export function getLeaseInfo(queueDir = DEFAULT_QUEUE_DIR) {
  const { leasePath } = queuePaths(queueDir);
  const res = readJsonFile(leasePath);
  if (res.missing) return null;
  if (res.corrupt) return { corrupt: true, mtimeMs: res.mtimeMs };
  return res.data;
}

export function updateLease(token, patch, queueDir = DEFAULT_QUEUE_DIR) {
  const { leasePath } = queuePaths(queueDir);
  const res = readJsonFile(leasePath);
  if (!res.ok || res.data?.token !== token) return false;
  const next = {
    ...res.data,
    ...patch,
    token,
    heartbeatAt: new Date().toISOString(),
  };
  writeFileAtomic(leasePath, JSON.stringify(next, null, 2));
  return true;
}

export function releaseLease(token, queueDir = DEFAULT_QUEUE_DIR) {
  const { leasePath } = queuePaths(queueDir);
  const res = readJsonFile(leasePath);
  if (!res.ok || res.data?.token !== token) return false;
  return safeUnlink(leasePath);
}

export function createTicket({
  queueDir = DEFAULT_QUEUE_DIR,
  priority = PRIORITY_NAMES.normal,
  label = 'probe',
  worktree = process.cwd(),
  pid = process.pid,
  processCreatedAt = undefined,
} = {}) {
  const paths = ensureQueueDirs(queueDir);
  const prio = parsePriority(priority);
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const createdAt =
    processCreatedAt !== undefined
      ? processCreatedAt
      : pid === process.pid
        ? getSelfCreatedAt()
        : getProcessInfo(pid)?.createdAt ?? null;
  const ticket = {
    id,
    priority: prio,
    enqueuedAt: new Date().toISOString(),
    pid,
    processCreatedAt: createdAt,
    label: String(label || 'probe'),
    worktree: String(worktree || ''),
  };
  const ticketPath = path.join(paths.ticketsDir, `${id}.json`);
  writeFileAtomic(ticketPath, JSON.stringify(ticket, null, 2));
  return { ticket, ticketPath };
}

export async function acquireLease({
  queueDir = DEFAULT_QUEUE_DIR,
  priority = PRIORITY_NAMES.normal,
  label = 'probe',
  worktree = process.cwd(),
  queueWaitSec = 120,
  pollMs = POLL_INTERVAL_MS,
  heartbeatMs = HEARTBEAT_INTERVAL_MS,
  killOrphan = true,
  onWait = null,
} = {}) {
  const paths = ensureQueueDirs(queueDir);
  const { ticket, ticketPath } = createTicket({ queueDir, priority, label, worktree });
  const token = crypto.randomUUID();
  const deadline = Date.now() + queueWaitSec * 1000;
  let lastWaitNote = 0;

  const removeTicket = () => {
    safeUnlink(ticketPath);
  };

  try {
    while (true) {
      const { live } = pruneAndSortTickets(queueDir, { pruneDead: true });
      // Ensure our own ticket is still tracked (re-check priority if bumped externally).
      const selfIdx = live.findIndex((t) => t.id === ticket.id);
      const effectivePriority = selfIdx >= 0 ? live[selfIdx].priority : ticket.priority;

      if (selfIdx === 0 || (selfIdx === -1 && live.length === 0)) {
        const leaseObj = {
          token,
          ticketId: ticket.id,
          priority: effectivePriority,
          label: ticket.label,
          worktree: ticket.worktree,
          runnerPid: process.pid,
          runnerCreatedAt: getSelfCreatedAt(),
          childPid: null,
          childCreatedAt: null,
          childExe: null,
          acquiredAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
        };
        try {
          const fd = fs.openSync(paths.leasePath, 'wx');
          fs.writeFileSync(fd, JSON.stringify(leaseObj, null, 2), 'utf8');
          fs.closeSync(fd);
          removeTicket();

          let released = false;
          let hbTimer = null;
          if (heartbeatMs > 0) {
            hbTimer = setInterval(() => {
              if (released) return;
              try {
                updateLease(token, {}, queueDir);
              } catch {
                // Best-effort heartbeat.
              }
            }, heartbeatMs);
            if (typeof hbTimer.unref === 'function') hbTimer.unref();
          }

          return {
            token,
            ticketId: ticket.id,
            priority: effectivePriority,
            leasePath: paths.leasePath,
            queueDir,
            updateChild(childInfo) {
              if (released) return false;
              return updateLease(
                token,
                {
                  childPid: childInfo?.childPid ?? null,
                  childCreatedAt: childInfo?.childCreatedAt ?? null,
                  childExe: childInfo?.childExe ?? null,
                },
                queueDir,
              );
            },
            clearChild() {
              if (released) return false;
              return updateLease(
                token,
                { childPid: null, childCreatedAt: null, childExe: null },
                queueDir,
              );
            },
            release() {
              if (released) return false;
              released = true;
              if (hbTimer) {
                clearInterval(hbTimer);
                hbTimer = null;
              }
              removeTicket();
              return releaseLease(token, queueDir);
            },
          };
        } catch (err) {
          if (err?.code !== 'EEXIST') throw err;
        }

        // Lease exists; check if the holder is dead and reclaim safely.
        const existingRes = readJsonFile(paths.leasePath);
        if (existingRes.corrupt) {
          if (Date.now() - existingRes.mtimeMs > CORRUPT_GRACE_MS) {
            tryReclaimStaleLease(paths, '__corrupt__', { killOrphan });
            continue;
          }
        } else if (existingRes.ok) {
          const holder = existingRes.data;
          const holderAlive = isSameProcessAlive(holder?.runnerPid, holder?.runnerCreatedAt);
          if (!holderAlive) {
            const reclaimed = tryReclaimStaleLease(paths, holder?.token, { killOrphan });
            if (reclaimed.reclaimed) continue;
          }
        }
      } else if (onWait && Date.now() - lastWaitNote >= 5000) {
        lastWaitNote = Date.now();
        onWait({ position: selfIdx + 1, waiting: live.length, ticketId: ticket.id });
      }

      if (Date.now() >= deadline) {
        throw new Error(
          `timed out waiting for probe queue (${paths.root}) after ${queueWaitSec}s (ticket=${ticket.id}, position=${selfIdx + 1}/${live.length})`,
        );
      }
      await sleep(pollMs);
    }
  } catch (err) {
    removeTicket();
    throw err;
  }
}

export function attachLease(token, queueDir = DEFAULT_QUEUE_DIR) {
  if (!token) throw new Error('missing lease token');
  const paths = queuePaths(queueDir);
  const res = readJsonFile(paths.leasePath);
  if (!res.ok) {
    throw new Error(`active lease not found at ${paths.leasePath}`);
  }
  if (res.data?.token !== token) {
    throw new Error(`lease token mismatch (expected ${token}, found ${res.data?.token || 'none'})`);
  }
  if (!isSameProcessAlive(res.data?.runnerPid, res.data?.runnerCreatedAt)) {
    throw new Error(`lease holder PID ${res.data?.runnerPid} is not alive`);
  }
  return {
    token,
    ticketId: res.data.ticketId,
    priority: res.data.priority,
    leasePath: paths.leasePath,
    queueDir,
    updateChild(childInfo) {
      return updateLease(
        token,
        {
          childPid: childInfo?.childPid ?? null,
          childCreatedAt: childInfo?.childCreatedAt ?? null,
          childExe: childInfo?.childExe ?? null,
        },
        queueDir,
      );
    },
    clearChild() {
      return updateLease(
        token,
        { childPid: null, childCreatedAt: null, childExe: null },
        queueDir,
      );
    },
    release() {
      // Caller does not own the outer lease.
      return false;
    },
  };
}

export function getQueueStatus(queueDir = DEFAULT_QUEUE_DIR) {
  const paths = queuePaths(queueDir);
  const lease = getLeaseInfo(queueDir);
  let leaseAlive = null;
  if (lease && !lease.corrupt) {
    leaseAlive = isSameProcessAlive(lease.runnerPid, lease.runnerCreatedAt);
  }
  const { live } = pruneAndSortTickets(queueDir, { pruneDead: false });
  return {
    queueDir: paths.root,
    lease: lease ? { ...lease, alive: leaseAlive } : null,
    waiting: live,
  };
}

export function bumpTicket(prefix, priority = PRIORITY_NAMES.high, queueDir = DEFAULT_QUEUE_DIR) {
  const prio = parsePriority(priority);
  const paths = queuePaths(queueDir);
  if (!prefix || typeof prefix !== 'string') {
    throw new Error('ticket ID or prefix is required');
  }
  const { live } = pruneAndSortTickets(queueDir, { pruneDead: false });
  const matches = live.filter((t) => t.id === prefix || t.id.startsWith(prefix));
  if (matches.length === 0) {
    throw new Error(`no live waiting ticket matches "${prefix}"`);
  }
  if (matches.length > 1) {
    throw new Error(
      `ambiguous ticket prefix "${prefix}" matched ${matches.length} tickets: ${matches.map((t) => t.id).join(', ')}`,
    );
  }
  const target = matches[0];
  const ticketPath = path.join(paths.ticketsDir, `${target.id}.json`);
  const res = readJsonFile(ticketPath);
  if (!res.ok) {
    throw new Error(`ticket ${target.id} disappeared before bump`);
  }
  const updated = {
    ...res.data,
    priority: prio,
    bumpedAt: new Date().toISOString(),
  };
  writeFileAtomic(ticketPath, JSON.stringify(updated, null, 2));
  return updated;
}

function fmtAge(iso) {
  const ms = Date.now() - (Date.parse(iso) || Date.now());
  if (!Number.isFinite(ms) || ms < 0) return '0.0s';
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

function runCli(argv) {
  const cmd = argv[0] || 'status';
  if (cmd === 'status') {
    const status = getQueueStatus();
    console.log(`Queue: ${status.queueDir}`);
    if (!status.lease) {
      console.log('Lease: (idle)');
    } else if (status.lease.corrupt) {
      console.log('Lease: (corrupt)');
    } else {
      const l = status.lease;
      console.log(
        `Lease: pid=${l.runnerPid} (${l.alive ? 'alive' : 'DEAD'}) label="${l.label}" priority=${formatPriority(l.priority)} age=${fmtAge(l.acquiredAt)} hb=${fmtAge(l.heartbeatAt)} childPid=${l.childPid ?? '-'} worktree="${l.worktree}"`,
      );
    }
    if (status.waiting.length === 0) {
      console.log('Waiting: (none)');
    } else {
      console.log(`Waiting (${status.waiting.length}):`);
      for (let i = 0; i < status.waiting.length; i += 1) {
        const t = status.waiting[i];
        console.log(
          `  ${i + 1}. id=${t.id} priority=${formatPriority(t.priority)} age=${fmtAge(t.enqueuedAt)} pid=${t.pid} label="${t.label}" worktree="${t.worktree}"`,
        );
      }
    }
    return;
  }

  if (cmd === 'bump') {
    const prefix = argv[1];
    const prioRaw = argv[2] ?? '0';
    if (!prefix) {
      console.error('Usage: node tests/app/probe-queue.mjs bump <ticketId-or-prefix> [priority=0]');
      process.exit(1);
    }
    const updated = bumpTicket(prefix, prioRaw);
    console.log(
      `Bumped ticket ${updated.id} (label="${updated.label}") -> priority=${formatPriority(updated.priority)}`,
    );
    return;
  }

  console.error(`Unknown subcommand "${cmd}". Usage: node tests/app/probe-queue.mjs status | bump <ticketId-or-prefix> [priority=0]`);
  process.exit(1);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`[probe-queue] ${err?.message || err}`);
    process.exit(1);
  }
}
