#!/usr/bin/env node
// Samples host (messa.exe) and WebView2 memory for Messa on Windows.
// Usage:
//   node tests/app/sample-memory.mjs --once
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

function parseArgs(argv) {
  const opts = {
    once: false,
    interval: 60,
    count: null,
    out: null,
    label: null,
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
      case '--help':
      case '-h':
        console.log(
          'Usage: node tests/app/sample-memory.mjs [--once | --interval <sec>] [--count <n>] [--out <file.jsonl>] [--label <tag>]',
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

export function queryMessaMemory() {
  if (process.platform !== 'win32') {
    throw new Error('sample-memory.mjs supports Windows (Win32_Process) only');
  }
  // Match messa.exe and only msedgewebview2.exe processes belonging to Messa's profile.
  const psScript = [
    `$marker = '${PROFILE_MARKER}';`,
    "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='messa.exe' OR Name='msedgewebview2.exe'\" -ErrorAction SilentlyContinue |",
    '  Where-Object {',
    "    $_.Name -ieq 'messa.exe' -or ($_.CommandLine -and $_.CommandLine.IndexOf($marker, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)",
    '  } |',
    '  Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount);',
    'if ($procs.Count -eq 0) { "[]" } else { $procs | ConvertTo-Json -Compress }',
  ].join(' ');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  ).trim();
  const parsed = out ? JSON.parse(out) : [];
  const rows = Array.isArray(parsed) ? parsed : [parsed];

  const hosts = rows.filter((p) => String(p.Name).toLowerCase() === 'messa.exe');
  const webviews = rows.filter((p) => String(p.Name).toLowerCase() === 'msedgewebview2.exe');

  const hostWs = hosts.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
  const hostPriv = hosts.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);
  const wvWs = webviews.reduce((sum, p) => sum + Number(p.WorkingSetSize || 0), 0);
  const wvPriv = webviews.reduce((sum, p) => sum + Number(p.PrivatePageCount || 0), 0);

  return {
    timestamp: new Date().toISOString(),
    running: hosts.length > 0 || webviews.length > 0,
    hostCount: hosts.length,
    hostPids: hosts.map((p) => p.ProcessId),
    hostWorkingSetMB: roundMb(hostWs),
    hostPrivateMB: roundMb(hostPriv),
    webviewCount: webviews.length,
    webviewWorkingSetMB: roundMb(wvWs),
    webviewPrivateMB: roundMb(wvPriv),
    totalWorkingSetMB: roundMb(hostWs + wvWs),
    totalPrivateMB: roundMb(hostPriv + wvPriv),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.out) fs.mkdirSync(path.dirname(opts.out), { recursive: true });

  const emit = (sample) => {
    const row = opts.label ? { label: opts.label, ...sample } : sample;
    const line = JSON.stringify(row);
    if (opts.out) fs.appendFileSync(opts.out, `${line}\n`, 'utf8');
    console.log(line);
  };

  if (opts.once) {
    emit(queryMessaMemory());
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
    emit(queryMessaMemory());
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
