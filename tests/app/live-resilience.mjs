#!/usr/bin/env node
// Windows Node resilience runner (synthetic offline by default; --live opt-in).
// Includes a built-in HTTP + CONNECT loopback proxy supporting instant cut/restore.
// Usage:
//   node tests/app/live-resilience.mjs
//   node tests/app/live-resilience.mjs --live
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../fixture/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUN_PROBE = path.join(REPO_ROOT, 'tests', 'app', 'run-probe.mjs');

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

function startResilienceProxy({ allowControlRoutes = false } = {}) {
  let cut = false;
  const activeSockets = new Set();
  const stats = {
    httpRequests: 0,
    connectTunnels: 0,
    cutRejected: 0,
    controlCalls: 0,
  };

  const track = (sock) => {
    activeSockets.add(sock);
    sock.once('close', () => activeSockets.delete(sock));
    sock.on('error', () => {});
    return sock;
  };

  const setCut = (next, excludeSocket = null) => {
    cut = Boolean(next);
    if (cut) {
      for (const sock of [...activeSockets]) {
        if (sock === excludeSocket) continue;
        try {
          sock.destroy();
        } catch {}
      }
    }
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    let targetUrl;
    try {
      targetUrl = new URL(rawUrl.startsWith('http') ? rawUrl : `http://${req.headers.host || '127.0.0.1'}${rawUrl}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad proxy request');
      return;
    }

    if (allowControlRoutes && targetUrl.pathname.startsWith('/__resilience/')) {
      stats.controlCalls += 1;
      if (targetUrl.pathname === '/__resilience/cut') {
        setCut(true, req.socket);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
        res.end(JSON.stringify({ cut: true }));
        return;
      }
      if (targetUrl.pathname === '/__resilience/restore') {
        setCut(false);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
        res.end(JSON.stringify({ cut: false }));
        return;
      }
      if (targetUrl.pathname === '/__resilience/stats') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
        res.end(JSON.stringify({ cut, ...stats }));
        return;
      }
    }

    if (cut) {
      stats.cutRejected += 1;
      res.writeHead(503, {
        'Content-Type': 'text/plain',
        Connection: 'close',
        'Cache-Control': 'no-store',
      });
      res.end('Proxy cut (simulated offline)');
      req.socket?.destroySoon?.();
      return;
    }

    stats.httpRequests += 1;
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    headers.connection = 'close';

    const upReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: Number(targetUrl.port || 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: req.method,
        headers,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain', Connection: 'close' });
      }
      res.end('Upstream error');
    });
    req.pipe(upReq);
  });

  server.on('connect', (req, clientSocket, head) => {
    track(clientSocket);
    if (cut) {
      stats.cutRejected += 1;
      clientSocket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return;
    }

    const raw = req.url || '';
    const idx = raw.lastIndexOf(':');
    const host = (idx > 0 ? raw.slice(0, idx) : raw).replace(/^\[|\]$/g, '');
    const port = idx > 0 ? Number(raw.slice(idx + 1)) : 443;
    if (!host || !Number.isInteger(port) || port <= 0) {
      clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      clientSocket.destroy();
      return;
    }

    stats.connectTunnels += 1;
    const upstream = track(net.connect(port, host));
    let established = false;
    upstream.once('connect', () => {
      if (cut) {
        upstream.destroy();
        clientSocket.destroy();
        return;
      }
      established = true;
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => {
      if (!established && !clientSocket.destroyed) {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      }
      clientSocket.destroy();
    });
    clientSocket.on('close', () => upstream.destroy());
  });

  server.on('connection', (sock) => track(sock));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        stats,
        setCut,
        isCut: () => cut,
        close: () =>
          new Promise((done) => {
            setCut(true);
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function spawnRunProbe(args) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(process.execPath, [RUN_PROBE, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.once('close', (code) =>
      resolve({ code: code ?? 1, stdout, stderr, wallMs: Date.now() - start }),
    );
  });
}

async function runSynthetic() {
  const runId = crypto.randomBytes(4).toString('hex');
  const tempRoot = path.join(os.tmpdir(), `messa-resilience-${runId}`);
  const profileDir = path.join(tempRoot, 'profile');
  const probePath = path.join(tempRoot, 'synthetic-resilience.js');
  const reportPath = path.join(tempRoot, 'report.json');
  const logPath = `${reportPath}.log`;
  fs.mkdirSync(profileDir, { recursive: true });

  const fixture = await startFixtureServer({ port: 0, host: '127.0.0.1' });
  const proxy = await startResilienceProxy({ allowControlRoutes: true });

  // Phase 1 triggers 19-recover.js via triggerErrorScreen() and returns 'again'
  // so probe.rs waits for the page's own location.reload() (after settledMs=30s).
  // Phase 2 verifies reload completion, chat rows intact, restart suppression,
  // and proxy cut/restore fetch resilience.
  const probeScript = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const STATE_KEY = 'messa.resilience.state';
const savedRaw = sessionStorage.getItem(STATE_KEY);

if (!savedRaw) {
  const rowsBefore = document.querySelectorAll('[role="grid"] [role="row"]').length;
  assert(rowsBefore > 0, 'expected chat rows before error screen');
  const state = {
    timeOrigin0: performance.timeOrigin,
    rowsBefore,
  };
  sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
  const def = window.__fixture.triggerErrorScreen('SyntheticResilienceError');
  assert(def && def.action, 'triggerErrorScreen did not return action definition');
  return 'again';
}

const prev = JSON.parse(savedRaw);
sessionStorage.removeItem(STATE_KEY);

const timeOrigin1 = performance.timeOrigin;
assert(Math.abs(timeOrigin1 - prev.timeOrigin0) > 0.001, '19-recover.js did not trigger reload (timeOrigin unchanged)');

const rowsAfter = document.querySelectorAll('[role="grid"] [role="row"]').length;
assert(rowsAfter === prev.rowsBefore, 'chat row count changed after recovery reload: ' + prev.rowsBefore + ' -> ' + rowsAfter);

const recoveredRaw = sessionStorage.getItem('fmess.recovered');
const recovered = recoveredRaw ? JSON.parse(recoveredRaw) : null;
assert(recovered && recovered.reason === 'chats error', 'missing fmess.recovered marker: ' + String(recoveredRaw));

// Verify recover.rs restart suppression in probe/test mode.
const restartStarted = await window.__TAURI_INTERNALS__.invoke('restart_for_stuck_chats', { reason: 'synthetic-resilience-check' });
assert(restartStarted === false, 'expected restart_for_stuck_chats to be suppressed in synthetic mode');

// Verify proxy cut fails fetch cleanly and restore succeeds cleanly.
const cutCtrl = await fetch('/__resilience/cut', { method: 'POST', cache: 'no-store' });
assert(cutCtrl.ok, 'proxy control /__resilience/cut failed (HTTP ' + cutCtrl.status + '): traffic bypassed proxy?');

let cutFailedCleanly = false;
let cutDetail = '';
try {
  const resp = await fetch('/favicon.ico?resilience=cut-' + Date.now(), { cache: 'no-store' });
  cutFailedCleanly = !resp.ok;
  cutDetail = 'HTTP ' + resp.status;
} catch (err) {
  cutFailedCleanly = true;
  cutDetail = String(err?.message || err);
} finally {
  const restoreCtrl = await fetch('/__resilience/restore', { method: 'POST', cache: 'no-store' });
  assert(restoreCtrl.ok, 'proxy control /__resilience/restore failed (HTTP ' + restoreCtrl.status + ')');
}
assert(cutFailedCleanly, 'fetch unexpectedly succeeded while proxy was cut');

const afterRestore = await fetch('/favicon.ico?resilience=restore-' + Date.now(), { cache: 'no-store' });
assert(afterRestore.ok, 'fetch failed after proxy restore: HTTP ' + afterRestore.status);

const proxyStatsResp = await fetch('/__resilience/stats', { cache: 'no-store' });
const proxyStats = await proxyStatsResp.json();
assert(proxyStats.httpRequests > 0, 'proxy recorded zero HTTP requests');
assert(proxyStats.cutRejected > 0, 'proxy recorded zero cut rejections');

return {
  timeOriginDeltaMs: Math.round(timeOrigin1 - prev.timeOrigin0),
  rowsBefore: prev.rowsBefore,
  rowsAfter,
  recoveredReason: recovered.reason,
  restartSuppressed: restartStarted === false,
  cutFailedCleanly,
  cutDetail,
  restoreStatus: afterRestore.status,
  proxyStats,
};
`;
  fs.writeFileSync(probePath, probeScript, 'utf8');

  let exitCode = 1;
  try {
    const proc = await spawnRunProbe([
      '--test-url', fixture.url,
      '--test-profile', profileDir,
      '--proxy', proxy.url,
      '--probe', probePath,
      '--out', reportPath,
      '--ready', 'chats',
      '--delay', '0.5',
      '--ready-wait', '60',
      '--wait', '90',
      '--window-size', '1200x800',
    ]);
    if (!fs.existsSync(reportPath)) {
      throw new Error(`missing report (exit ${proc.code}): ${proc.stderr.trim() || proc.stdout.trim()}`);
    }
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    if (proc.code !== 0 || report.status !== 'ok') {
      throw new Error(`resilience probe failed: status=${report.status} phase=${report.phase} error=${report.error || proc.stderr.trim()}`);
    }
    const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    const rustSuppressed = logText.includes('[probe] suppressed restart: synthetic-resilience-check');
    if (!rustSuppressed) {
      throw new Error('Rust log missing [probe] suppressed restart line');
    }
    console.log(
      JSON.stringify(
        {
          mode: 'synthetic',
          ok: true,
          wallMs: proc.wallMs,
          rustRestartSuppressedLog: rustSuppressed,
          ...report.result,
        },
        null,
        2,
      ),
    );
    exitCode = 0;
  } finally {
    await proxy.close();
    await fixture.close();
    const cleaned = await rmDirWithRetry(tempRoot);
    if (!cleaned) {
      console.error(`[live-resilience] failed to clean tempRoot: ${tempRoot}`);
      exitCode = 1;
    }
  }
  process.exit(exitCode);
}

async function runLive() {
  const runId = crypto.randomBytes(4).toString('hex');
  const tempRoot = path.join(os.tmpdir(), `messa-resilience-live-${runId}`);
  const probePath = path.join(tempRoot, 'live-resilience-probe.js');
  const reportPath = path.join(tempRoot, 'report.json');
  fs.mkdirSync(tempRoot, { recursive: true });

  const proxy = await startResilienceProxy({ allowControlRoutes: false });

  const probeScript = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const pre = await fetch('/favicon.ico?live=pre-' + Date.now(), { cache: 'no-store' });
assert(pre.ok, 'pre-cut fetch failed: HTTP ' + pre.status);

// Wait for external proxy cut window triggered by runner after startup.
await sleep(4500);
let cutFailed = false;
let cutDetail = '';
try {
  const during = await fetch('/favicon.ico?live=cut-' + Date.now(), { cache: 'no-store' });
  cutFailed = !during.ok;
  cutDetail = 'HTTP ' + during.status;
} catch (err) {
  cutFailed = true;
  cutDetail = String(err?.message || err);
}

// Wait for external restore window.
await sleep(6000);
const post = await fetch('/favicon.ico?live=post-' + Date.now(), { cache: 'no-store' });
assert(post.ok, 'post-restore fetch failed: HTTP ' + post.status);

return {
  preStatus: pre.status,
  cutFailed,
  cutDetail,
  postStatus: post.status,
};
`;
  fs.writeFileSync(probePath, probeScript, 'utf8');

  let exitCode = 1;
  try {
    const cutTimer = setTimeout(() => proxy.setCut(true), 12000);
    const restoreTimer = setTimeout(() => proxy.setCut(false), 18000);
    const proc = await spawnRunProbe([
      '--proxy', proxy.url,
      '--probe', probePath,
      '--out', reportPath,
      '--ready', 'chats',
      '--delay', '1',
      '--wait', '90',
      '--window-size', '1280x800',
    ]);
    clearTimeout(cutTimer);
    clearTimeout(restoreTimer);

    if (!fs.existsSync(reportPath)) {
      throw new Error(`missing live report (exit ${proc.code}): ${proc.stderr.trim() || proc.stdout.trim()}`);
    }
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    if (proc.code !== 0 || report.status !== 'ok') {
      throw new Error(`live resilience failed: status=${report.status} error=${report.error || proc.stderr.trim()}`);
    }
    if (!report.result?.cutFailed) {
      throw new Error(`live fetch did not fail during proxy cut window: ${JSON.stringify(report.result)}`);
    }
    console.log(
      JSON.stringify(
        {
          mode: 'live',
          ok: true,
          wallMs: proc.wallMs,
          proxyStats: proxy.stats,
          ...report.result,
        },
        null,
        2,
      ),
    );
    exitCode = 0;
  } finally {
    await proxy.close();
    await rmDirWithRetry(tempRoot);
  }
  process.exit(exitCode);
}

const isLive = process.argv.slice(2).includes('--live');
(isLive ? runLive() : runSynthetic()).catch((err) => {
  console.error(`[live-resilience] fatal: ${err?.stack || err}`);
  process.exit(1);
});
