#!/usr/bin/env node
// Samples host (messa.exe) and WebView2 memory for Messa on Windows.
// Usage:
//   node tests/app/sample-memory.mjs --once
//   node tests/app/sample-memory.mjs --once --root-pid <pid>
//   node tests/app/sample-memory.mjs --once --profile-dir <path>
//   node tests/app/sample-memory.mjs --interval 60 --out .scratch/mem.jsonl
//   node tests/app/sample-memory.mjs --interval 5 --count 12 --out .scratch/mem.jsonl
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROFILE_MARKER = 'io.github.miles2542.messa';
const BYTES_PER_MIB = 1024 * 1024;

function fail(msg) {
  console.error(`[sample-memory] ${msg}`);
  process.exit(1);
}

export function parseArgs(argv) {
  const opts = {
    once: false,
    interval: 60,
    count: null,
    out: null,
    label: null,
    rootPid: null,
    profileDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--once':
        opts.once = true;
        break;
      case '--interval': {
        const val = Number(next());
        if (!Number.isFinite(val) || val <= 0) fail('invalid --interval value (seconds > 0)');
        opts.interval = val;
        break;
      }
      case '--count': {
        const val = Number(next());
        if (!Number.isInteger(val) || val <= 0) fail('invalid --count value (integer > 0)');
        opts.count = val;
        break;
      }
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--label':
        opts.label = next();
        break;
      case '--root-pid': {
        const val = Number(next());
        if (!Number.isInteger(val) || val <= 0) fail('invalid --root-pid value (integer > 0)');
        opts.rootPid = val;
        break;
      }
      case '--profile-dir':
      case '--exact-profile':
        opts.profileDir = path.resolve(next());
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: node tests/app/sample-memory.mjs [--once | --interval <sec>] [--count <n>] [--out <file.jsonl>] [--label <tag>] [--root-pid <pid>] [--profile-dir <path>]',
        );
        process.exit(0);
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function roundMb(bytes) {
  return Math.round((Number(bytes || 0) / BYTES_PER_MIB) * 100) / 100;
}

export function normalizeUserDataDir(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;
  cleaned = cleaned.replaceAll('/', '\\').replace(/\\+/g, '\\');
  if (!/^[a-zA-Z]:\\$/.test(cleaned)) {
    cleaned = cleaned.replace(/\\+$/, '');
  }
  return cleaned.toLowerCase();
}

export function extractUserDataDir(commandLine) {
  if (!commandLine || typeof commandLine !== 'string') return null;
  const match = commandLine.match(/--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (!match) return null;
  return normalizeUserDataDir(match[1] ?? match[2] ?? match[3] ?? null);
}

function buildTargetUserDataDirs(profileDir) {
  const norm = normalizeUserDataDir(profileDir);
  if (!norm) return new Set();
  const targets = new Set([norm]);
  if (!norm.endsWith('\\ebwebview')) {
    targets.add(`${norm}\\ebwebview`);
  }
  return targets;
}

function isHostRow(row) {
  return String(row?.Name || '').toLowerCase() === 'messa.exe';
}

function isWebviewRow(row) {
  return String(row?.Name || '').toLowerCase() === 'msedgewebview2.exe';
}

function collectSubtreePids(rows, rootPids) {
  const byParent = new Map();
  for (const row of rows) {
    const ppid = Number(row.ParentProcessId);
    if (!Number.isInteger(ppid)) continue;
    let list = byParent.get(ppid);
    if (!list) {
      list = [];
      byParent.set(ppid, list);
    }
    list.push(Number(row.ProcessId));
  }
  const visited = new Set();
  const queue = [];
  for (const pid of rootPids) {
    if (Number.isInteger(pid) && !visited.has(pid)) {
      visited.add(pid);
      queue.push(pid);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    const children = byParent.get(cur);
    if (!children) continue;
    for (const childPid of children) {
      if (!visited.has(childPid)) {
        visited.add(childPid);
        queue.push(childPid);
      }
    }
  }
  return visited;
}

function findOwningHostPids(byPid, startPids) {
  const hostPids = new Set();
  for (const pid of startPids) {
    let cur = byPid.get(pid);
    const seen = new Set();
    while (cur && !seen.has(Number(cur.ProcessId))) {
      seen.add(Number(cur.ProcessId));
      if (isHostRow(cur)) {
        hostPids.add(Number(cur.ProcessId));
        break;
      }
      cur = byPid.get(Number(cur.ParentProcessId));
    }
  }
  return hostPids;
}

function summarizeRows(hosts, webviews, timestamp, extra = {}) {
  const hostWs = hosts.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
  const hostPriv = hosts.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);
  const wvWs = webviews.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
  const wvPriv = webviews.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);
  return {
    timestamp,
    running: hosts.length > 0 || webviews.length > 0,
    hostCount: hosts.length,
    hostPids: hosts.map((p) => Number(p.ProcessId)),
    hostWorkingSetMB: roundMb(hostWs),
    hostPrivateMB: roundMb(hostPriv),
    webviewCount: webviews.length,
    webviewWorkingSetMB: roundMb(wvWs),
    webviewPrivateMB: roundMb(wvPriv),
    totalWorkingSetMB: roundMb(hostWs + wvWs),
    totalPrivateMB: roundMb(hostPriv + wvPriv),
    ...extra,
  };
}

export function filterMessaProcesses(rows, { rootPid = null, profileDir = null } = {}) {
  const normalizedRows = (Array.isArray(rows) ? rows : []).filter(
    (p) => p && Number.isInteger(Number(p.ProcessId)) && (isHostRow(p) || isWebviewRow(p)),
  );
  const byPid = new Map(normalizedRows.map((p) => [Number(p.ProcessId), p]));

  if (rootPid !== null && rootPid !== undefined) {
    if (!Number.isInteger(rootPid) || rootPid <= 0) {
      throw new Error(`invalid rootPid: ${rootPid}`);
    }
    if (!byPid.has(rootPid)) {
      return { hosts: [], webviews: [], filterMode: 'root-pid', profileBreakdown: [] };
    }
    const subtree = collectSubtreePids(normalizedRows, [rootPid]);
    const matched = normalizedRows.filter((p) => subtree.has(Number(p.ProcessId)));
    return {
      hosts: matched.filter(isHostRow),
      webviews: matched.filter(isWebviewRow),
      filterMode: 'root-pid',
      profileBreakdown: [],
    };
  }

  if (profileDir) {
    const targets = buildTargetUserDataDirs(profileDir);
    const matchingWebviews = normalizedRows.filter((p) => {
      if (!isWebviewRow(p)) return false;
      const dir = extractUserDataDir(p.CommandLine);
      return dir !== null && targets.has(dir);
    });
    if (matchingWebviews.length === 0) {
      return { hosts: [], webviews: [], filterMode: 'profile-dir', profileBreakdown: [] };
    }
    const ownerHostPids = findOwningHostPids(
      byPid,
      matchingWebviews.map((p) => Number(p.ProcessId)),
    );
    const matchedPids = new Set(matchingWebviews.map((p) => Number(p.ProcessId)));
    for (const hostPid of ownerHostPids) matchedPids.add(hostPid);
    const hosts = normalizedRows.filter((p) => isHostRow(p) && matchedPids.has(Number(p.ProcessId)));
    const webviews = normalizedRows.filter((p) => isWebviewRow(p) && matchedPids.has(Number(p.ProcessId)));
    return { hosts, webviews, filterMode: 'profile-dir', profileBreakdown: [] };
  }

  const markerLower = PROFILE_MARKER.toLowerCase();
  const hosts = normalizedRows.filter(isHostRow);
  const webviews = normalizedRows.filter((p) => {
    if (!isWebviewRow(p)) return false;
    const cmd = typeof p.CommandLine === 'string' ? p.CommandLine.toLowerCase() : '';
    return cmd.includes(markerLower);
  });

  // Group by distinct user-data-dir so simultaneous release and probe profiles stay distinguishable.
  const groups = new Map();
  for (const wv of webviews) {
    const dir = extractUserDataDir(wv.CommandLine) || 'unknown';
    let entry = groups.get(dir);
    if (!entry) {
      entry = { dir, webviews: [], hostPids: new Set() };
      groups.set(dir, entry);
    }
    entry.webviews.push(wv);
    for (const hp of findOwningHostPids(byPid, [Number(wv.ProcessId)])) {
      entry.hostPids.add(hp);
    }
  }
  const profileBreakdown = [...groups.values()]
    .sort((a, b) => a.dir.localeCompare(b.dir))
    .map((entry) => {
      const groupHosts = hosts.filter((h) => entry.hostPids.has(Number(h.ProcessId)));
      const hostWs = groupHosts.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
      const hostPriv = groupHosts.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);
      const wvWs = entry.webviews.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
      const wvPriv = entry.webviews.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);
      return {
        userDataDir: entry.dir,
        hostCount: groupHosts.length,
        hostPids: groupHosts.map((p) => Number(p.ProcessId)),
        hostWorkingSetMB: roundMb(hostWs),
        hostPrivateMB: roundMb(hostPriv),
        webviewCount: entry.webviews.length,
        webviewWorkingSetMB: roundMb(wvWs),
        webviewPrivateMB: roundMb(wvPriv),
        totalWorkingSetMB: roundMb(hostWs + wvWs),
        totalPrivateMB: roundMb(hostPriv + wvPriv),
      };
    });

  return { hosts, webviews, filterMode: 'default', profileBreakdown };
}

export function summarizeMessaProcesses(rows, opts = {}) {
  const { hosts, webviews, profileBreakdown } = filterMessaProcesses(rows, opts);
  const extra = profileBreakdown.length > 1 ? { profiles: profileBreakdown } : {};
  return summarizeRows(hosts, webviews, opts.timestamp || new Date().toISOString(), extra);
}

export function queryMessaMemory(opts = {}) {
  if (process.platform !== 'win32') {
    throw new Error('sample-memory.mjs supports Windows (Win32_Process) only');
  }
  const psScript = [
    "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='messa.exe' OR Name='msedgewebview2.exe'\" -ErrorAction SilentlyContinue |",
    '  Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount, CommandLine);',
    'if ($procs.Count -eq 0) { "[]" } else { $procs | ConvertTo-Json -Compress }',
  ].join(' ');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
  ).trim();
  const parsed = out ? JSON.parse(out) : [];
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return summarizeMessaProcesses(rows, opts);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.out) fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const queryOpts = {
    rootPid: opts.rootPid,
    profileDir: opts.profileDir,
  };

  const emit = (sample) => {
    const row = opts.label ? { label: opts.label, ...sample } : sample;
    const line = JSON.stringify(row);
    if (opts.out) fs.appendFileSync(opts.out, `${line}\n`, 'utf8');
    console.log(line);
  };

  if (opts.once) {
    emit(queryMessaMemory(queryOpts));
    return;
  }

  let stop = false;
  process.on('SIGINT', () => {
    stop = true;
  });
  process.on('SIGTERM', () => {
    stop = true;
  });

  let taken = 0;
  while (!stop) {
    emit(queryMessaMemory(queryOpts));
    taken += 1;
    if (opts.count !== null && taken >= opts.count) break;
    await sleep(opts.interval * 1000);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => fail(err?.message || String(err)));
}
