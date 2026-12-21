#!/usr/bin/env node
// Repeatable Injection ON vs OFF live benchmark with CDP Performance.getMetrics deltas.
// Alternating pairs: ON1, OFF1, ON2, OFF2, ... with zero screenshots during timed intervals.
//
// Live-account safeguards:
//   - NEVER sends messages (no Enter in composer, no Send button clicks).
//   - NEVER opens unread chats (strict DOM + MWPIsThreadUnread guard).
//   - NEVER clicks call/video buttons.
//   - NEVER logs contact names, message text, thread IDs, or auth tokens.
//   - Always clears composer draft (Ctrl+A + Backspace) and verifies empty.
//
// Usage:
//   node tests/app/bench.mjs [--runs 2] [--window-size 1280x800] [--priority normal] [--out <file.json>] [--md <file.md>]
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLease, parsePriority } from './probe-queue.mjs';
import { queryMessaMemory } from './sample-memory.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUN_PROBE = path.join(REPO_ROOT, 'tests', 'app', 'run-probe.mjs');

function fail(msg) {
  console.error(`[bench] ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {
    runs: 2,
    windowSize: '1280x800',
    priority: 'normal',
    queueWait: 300,
    out: null,
    md: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--runs': {
        const val = Number(next());
        if (!Number.isInteger(val) || val < 1 || val > 10) {
          fail('--runs must be an integer between 1 and 10');
        }
        opts.runs = val;
        break;
      }
      case '--window-size':
        opts.windowSize = next();
        break;
      case '--priority': {
        try {
          opts.priority = parsePriority(next());
        } catch (err) {
          fail(err.message);
        }
        break;
      }
      case '--queue-wait': {
        const val = Number(next());
        if (!Number.isFinite(val) || val < 0) fail('invalid --queue-wait value');
        opts.queueWait = val;
        break;
      }
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--md':
        opts.md = path.resolve(next());
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: node tests/app/bench.mjs [--runs 2] [--window-size 1280x800] [--priority high|normal|low|0..9] [--queue-wait <s>] [--out <file.json>] [--md <file.md>]',
        );
        process.exit(0);
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

const PROBE_SCRIPT = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const round2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const percentile = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
};

// Anonymized 32-bit FNV-1a fingerprint so raw names/messages are never logged or returned.
const fnv1a = (input) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

const sendInput = async (steps) => {
  const prev = window.__fmessInputDone || 0;
  window.__fmessInputError = null;
  window.__fmessInputRequest = steps;
  const deadline = Date.now() + 10000;
  while ((window.__fmessInputDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('CDP input timed out');
    await sleep(30);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};

const getPerfMetrics = async () => {
  const prev = window.__messaPerfMetricsDone || 0;
  window.__messaPerfMetricsError = null;
  window.__messaPerfMetricsRequest = true;
  const deadline = Date.now() + 10000;
  while ((window.__messaPerfMetricsDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('Performance.getMetrics timed out');
    await sleep(30);
  }
  if (window.__messaPerfMetricsError) throw new Error(String(window.__messaPerfMetricsError));
  return window.__messaPerfMetricsResult || {};
};

const metricDelta = (before, after) => ({
  LayoutCount: round2((after.LayoutCount ?? 0) - (before.LayoutCount ?? 0)),
  LayoutDurationMs: round2(((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000),
  RecalcStyleCount: round2((after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0)),
  RecalcStyleDurationMs: round2(((after.RecalcStyleDuration ?? 0) - (before.RecalcStyleDuration ?? 0)) * 1000),
  ScriptDurationMs: round2(((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000),
  TaskDurationMs: round2(((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000),
  NodesDelta: round2((after.Nodes ?? 0) - (before.Nodes ?? 0)),
  JSEventListenersDelta: round2((after.JSEventListeners ?? 0) - (before.JSEventListeners ?? 0)),
  JSHeapUsedMBDelta: round2(((after.JSHeapUsedSize ?? 0) - (before.JSHeapUsedSize ?? 0)) / (1024 * 1024)),
});

const measurePhase = async (fn) => {
  const perfBefore = await getPerfMetrics();
  const rafIntervals = [];
  const longTasks = [];
  let active = true;
  let lastTs = null;

  let po = null;
  try {
    if (typeof PerformanceObserver === 'function') {
      po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          longTasks.push(entry.duration);
        }
      });
      po.observe({ type: 'longtask', buffered: false });
    }
  } catch {}

  const rafTick = (ts) => {
    if (!active) return;
    if (lastTs !== null) rafIntervals.push(ts - lastTs);
    lastTs = ts;
    requestAnimationFrame(rafTick);
  };
  requestAnimationFrame(rafTick);

  const t0 = performance.now();
  let extra = null;
  try {
    extra = await fn();
  } finally {
    active = false;
    try { po?.disconnect(); } catch {}
  }
  const durationMs = round2(performance.now() - t0);
  const perfAfter = await getPerfMetrics();

  return {
    durationMs,
    rafCount: rafIntervals.length,
    rafP50Ms: round2(percentile(rafIntervals, 50)),
    rafP95Ms: round2(percentile(rafIntervals, 95)),
    rafMaxMs: round2(rafIntervals.length ? Math.max(...rafIntervals) : null),
    longTaskCount: longTasks.length,
    longTaskTotalMs: round2(longTasks.reduce((a, b) => a + b, 0)),
    longTaskMaxMs: round2(longTasks.length ? Math.max(...longTasks) : null),
    perfDelta: metricDelta(perfBefore, perfAfter),
    perfAfterGauges: {
      Nodes: afterNum(perfAfter.Nodes),
      JSEventListeners: afterNum(perfAfter.JSEventListeners),
      JSHeapUsedMB: round2((perfAfter.JSHeapUsedSize ?? 0) / (1024 * 1024)),
    },
    extra,
  };
};

const afterNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

// Safe DOM unread check matching features/notifications.ts hidden-text logic.
const rowTexts = (row) => {
  const texts = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const isEmoji = node instanceof HTMLImageElement && node.alt && node.getBoundingClientRect().width <= 24;
    if (node.nodeType !== Node.TEXT_NODE && !isEmoji) continue;
    const text = isEmoji ? node.alt : node.textContent.trim();
    const box = (isEmoji ? node : node.parentElement)?.getBoundingClientRect();
    if (text && box) texts.push({ text, visible: box.width > 1 && box.height > 1 });
  }
  return texts;
};

const isDomUnread = (row) => {
  const texts = rowTexts(row);
  const nameIdx = texts.findIndex((part) => part.visible);
  if (nameIdx < 0) return true; // fail closed: unknown structure treated as unread
  if (texts.slice(nameIdx + 1).some((part) => !part.visible)) return true;
  // Also fail closed on bold name/preview spans (Messenger marks unread rows bold).
  const spans = [...row.querySelectorAll('span')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && el.childElementCount === 0 && el.textContent.trim().length > 0;
  });
  return spans.some((el) => {
    const w = parseInt(getComputedStyle(el).fontWeight, 10);
    return Number.isFinite(w) && w >= 600;
  });
};

const loadModules = (names) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, 10000);
    try {
      window.require('Bootloader').loadModules(names, () => {
        clearTimeout(timer);
        resolve();
      }, 'messa-bench');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });

const int64Key = (id) => [Number(BigInt(id) >> 32n), Number(BigInt(id) & 0xffffffffn)];

const pickReadChats = async (limit = 3) => {
  let db = null;
  let ReQL = null;
  let isThreadUnreadForViewer = null;
  let unreadGuardMode = 'dom-only';

  try {
    await loadModules(['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread']);
    ReQL = window.require('ReQL');
    db = await window.require('LSDatabaseSingleton').LSDatabaseSingleton;
    const mod = window.require('MWPIsThreadUnread');
    if (typeof mod?.isThreadUnreadForViewer === 'function') {
      isThreadUnreadForViewer = mod.isThreadUnreadForViewer;
      unreadGuardMode = 'dom+MWPIsThreadUnread';
    }
  } catch {}

  const currentId = location.pathname.match(/\\/t\\/(\\d+)/)?.[1] ?? null;
  const links = [...document.querySelectorAll('[role="navigation"] [role="grid"] a[href*="/t/"]')];
  const seen = new Set();
  const picked = [];
  let skippedUnread = 0;

  for (const link of links) {
    if (picked.length >= limit) break;
    const href = link.getAttribute('href') || '';
    const id = href.match(/\\/t\\/(\\d+)/)?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (id === currentId) continue;

    const r = link.getBoundingClientRect();
    if (r.width < 20 || r.height < 20 || r.top < 0 || r.bottom > window.innerHeight) continue;

    if (isDomUnread(link)) {
      skippedUnread += 1;
      continue;
    }

    if (isThreadUnreadForViewer && ReQL && db?.tables?.threads) {
      try {
        const thread = await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.threads).getKeyRange(int64Key(id)));
        if (!thread || isThreadUnreadForViewer(thread)) {
          skippedUnread += 1;
          continue;
        }
      } catch {
        skippedUnread += 1;
        continue;
      }
    }

    picked.push({ id, link });
  }

  return { picked, skippedUnread, unreadGuardMode, totalVisibleLinks: seen.size };
};

const mainFingerprint = () => {
  const main = document.querySelector('[role="main"]');
  if (!main) return null;
  const header = main.querySelector('h1, h2, [role="heading"]')?.textContent || '';
  const log = main.querySelector('[role="log"]')?.textContent || '';
  const combined = (header + '\\n' + log).replace(/\\s+/g, ' ').trim();
  if (!combined) return null;
  return fnv1a(combined);
};

const findScrollable = (startEl) => {
  for (let el = startEl; el && el !== document.body; el = el.parentElement) {
    const st = getComputedStyle(el);
    if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 20) {
      return el;
    }
  }
  return startEl;
};

const startPerf = await getPerfMetrics();
const { picked, skippedUnread, unreadGuardMode, totalVisibleLinks } = await pickReadChats(3);

// Phase 1: Verified chat switching (anonymized header/log fingerprint OR pathname change).
const chatSwitchPhase = await measurePhase(async () => {
  const attempts = [];
  for (const cand of picked) {
    const prevPath = location.pathname;
    const prevFp = mainFingerprint();
    const r = cand.link.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) {
      attempts.push({ succeeded: false, pathChanged: false, fpChanged: false, settleMs: null });
      continue;
    }

    const t0 = performance.now();
    await sendInput([{ click: [Math.round(r.left + Math.min(r.width / 2, 120)), Math.round(r.top + r.height / 2)] }]);

    let changed = false;
    let pathChanged = false;
    let fpChanged = false;
    let stableCount = 0;
    let lastFp = prevFp;
    let settleMs = null;

    for (let i = 0; i < 160; i += 1) {
      await sleep(50);
      const currPath = location.pathname;
      const currFp = mainFingerprint();
      if (currPath !== prevPath) pathChanged = true;
      if (currFp !== null && prevFp !== null && currFp !== prevFp) fpChanged = true;
      else if (currFp !== null && prevFp === null) fpChanged = true;

      if (pathChanged || fpChanged) {
        changed = true;
        if (currFp !== null && currFp === lastFp) {
          stableCount += 1;
          if (stableCount >= 4) {
            settleMs = round2(performance.now() - t0);
            break;
          }
        } else {
          stableCount = 0;
        }
        lastFp = currFp;
      }
    }

    if (changed && settleMs === null) {
      settleMs = round2(performance.now() - t0);
    }
    attempts.push({ succeeded: changed, pathChanged, fpChanged, settleMs });
    await sleep(300);
  }

  const succeededLatencies = attempts.filter((a) => a.succeeded && a.settleMs !== null).map((a) => a.settleMs);
  return {
    unreadGuardMode,
    skippedUnread,
    totalVisibleLinks,
    switchesAttempted: attempts.length,
    switchesSucceeded: attempts.filter((a) => a.succeeded).length,
    medianSettleMs: round2(median(succeededLatencies)),
    meanSettleMs: round2(mean(succeededLatencies)),
    attempts,
  };
});

// Phase 2: Composer typing + guaranteed Ctrl+A + Backspace draft clear (never sends!).
const typingPhase = await measurePhase(async () => {
  const tb = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
  if (!tb) return { skipped: true, composerCleared: true };
  const r = tb.getBoundingClientRect();
  await sendInput([{ click: [Math.round(r.left + Math.min(40, r.width / 2)), Math.round(r.top + r.height / 2)] }]);
  await sleep(100);

  const chunks = ['bench ', 'draft ', 'probe ', '12345'];
  for (const c of chunks) {
    await sendInput([{ type: c }]);
    await sleep(80);
  }

  const clearComposer = async () => {
    await sendInput([
      { key: 'a', modifiers: ['ctrl'] },
      { key: 'Backspace' },
    ]);
    await sleep(120);
  };
  await clearComposer();
  let remaining = (tb.textContent || '').replace(/\\u200b/g, '').trim();
  if (remaining.length > 0) {
    await clearComposer();
    remaining = (tb.textContent || '').replace(/\\u200b/g, '').trim();
  }
  return {
    skipped: false,
    composerCleared: remaining.length === 0,
    remainingLength: remaining.length,
  };
});

// Phase 3: Message log scroll.
const logScrollPhase = await measurePhase(async () => {
  const logEl = document.querySelector('[role="main"] [role="log"]');
  const scroller = findScrollable(logEl);
  if (!scroller) return { skipped: true };
  const r = scroller.getBoundingClientRect();
  const cx = Math.round(r.left + r.width / 2);
  const cy = Math.round(r.top + r.height / 2);
  const before = scroller.scrollTop;
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, -420] }]);
    await sleep(60);
  }
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, 420] }]);
    await sleep(60);
  }
  await sleep(150);
  return { skipped: false, beforeScrollTop: Math.round(before), afterScrollTop: Math.round(scroller.scrollTop) };
});

// Phase 4: Chat list scroll.
const listScrollPhase = await measurePhase(async () => {
  const grid = document.querySelector('[role="navigation"] [role="grid"]');
  const scroller = findScrollable(grid);
  if (!scroller) return { skipped: true };
  const r = scroller.getBoundingClientRect();
  const cx = Math.round(r.left + r.width / 2);
  const cy = Math.round(r.top + r.height / 2);
  const before = scroller.scrollTop;
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, 420] }]);
    await sleep(60);
  }
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, -420] }]);
    await sleep(60);
  }
  await sleep(150);
  return { skipped: false, beforeScrollTop: Math.round(before), afterScrollTop: Math.round(scroller.scrollTop) };
});

const endPerf = await getPerfMetrics();
return {
  injected: Boolean(document.getElementById('fmess-splash') || window.__fmessSettings),
  phases: {
    chatSwitch: chatSwitchPhase,
    typing: typingPhase,
    logScroll: logScrollPhase,
    listScroll: listScrollPhase,
  },
  overallPerfDelta: metricDelta(startPerf, endPerf),
  endGauges: {
    Nodes: afterNum(endPerf.Nodes),
    JSEventListeners: afterNum(endPerf.JSEventListeners),
    JSHeapUsedMB: round2((endPerf.JSHeapUsedSize ?? 0) / (1024 * 1024)),
  },
};
`;

function mean(nums) {
  const valid = nums.filter((n) => typeof n === 'number' && Number.isFinite(n));
  return valid.length ? Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 100) / 100 : null;
}

function median(nums) {
  const valid = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  const v = valid.length % 2 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return Math.round(v * 100) / 100;
}

function fmt(v, unit = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
  return `${v}${unit}`;
}

function fmtDelta(onVal, offVal, unit = '') {
  if (!Number.isFinite(onVal) || !Number.isFinite(offVal)) return 'n/a';
  const diff = Math.round((onVal - offVal) * 100) / 100;
  const sign = diff > 0 ? '+' : '';
  const pct = offVal !== 0 ? ` (${sign}${Math.round(((onVal - offVal) / offVal) * 100)}%)` : '';
  return `${sign}${diff}${unit}${pct}`;
}

async function runSingle(label, injectOn, opts, probePath, tmpDir, leaseToken) {
  const outPath = path.join(tmpDir, `${label}.report.json`);
  const args = [
    '--probe', probePath,
    '--out', outPath,
    '--perf-metrics',
    '--ready', 'chats',
    '--delay', '2',
    '--wait', '120',
    '--window-size', opts.windowSize,
    '--lease-token', leaseToken,
    '--label', `bench:${label}`,
  ];
  if (!injectOn) args.push('--no-inject');

  const memSamples = [];
  let sampling = true;
  const sampleLoop = (async () => {
    while (sampling) {
      try {
        const sample = queryMessaMemory();
        if (sample.running) memSamples.push(sample);
      } catch {}
      await new Promise((r) => setTimeout(r, 1200));
    }
  })();

  const start = Date.now();
  const proc = await new Promise((resolve) => {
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
  sampling = false;
  await sampleLoop;

  const wallMs = Date.now() - start;
  if (!fs.existsSync(outPath)) {
    throw new Error(`${label}: missing report (exit ${proc.code}): ${proc.stderr.trim() || proc.stdout.trim()}`);
  }
  const report = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  if (proc.code !== 0 || report.status !== 'ok') {
    throw new Error(`${label}: probe failed (status=${report.status}, error=${report.error || proc.stderr.trim()})`);
  }
  if (report.result?.phases?.typing?.extra?.composerCleared === false) {
    throw new Error(`${label}: composer draft was NOT cleared!`);
  }

  const mem = {
    sampleCount: memSamples.length,
    hostWorkingSetMB: median(memSamples.map((s) => s.hostWorkingSetMB)),
    webviewWorkingSetMB: median(memSamples.map((s) => s.webviewWorkingSetMB)),
    webviewPrivateMB: median(memSamples.map((s) => s.webviewPrivateMB)),
    totalWorkingSetMB: median(memSamples.map((s) => s.totalWorkingSetMB)),
    totalPrivateMB: median(memSamples.map((s) => s.totalPrivateMB)),
    peakWebviewWorkingSetMB: memSamples.length ? Math.max(...memSamples.map((s) => s.webviewWorkingSetMB)) : null,
    peakTotalPrivateMB: memSamples.length ? Math.max(...memSamples.map((s) => s.totalPrivateMB)) : null,
  };

  return {
    label,
    injectOn,
    wallMs,
    readyMs: report.readyMs,
    pageErrorCount: Array.isArray(report.pageErrors) ? report.pageErrors.length : 0,
    result: report.result,
    memory: mem,
  };
}

function summarizeGroup(runs) {
  const sumPhase = (key) => {
    const phases = runs.map((r) => r.result.phases[key]);
    return {
      durationMs: mean(phases.map((p) => p.durationMs)),
      rafCount: mean(phases.map((p) => p.rafCount)),
      rafP50Ms: mean(phases.map((p) => p.rafP50Ms)),
      rafP95Ms: mean(phases.map((p) => p.rafP95Ms)),
      rafMaxMs: mean(phases.map((p) => p.rafMaxMs)),
      longTaskCount: mean(phases.map((p) => p.longTaskCount)),
      longTaskTotalMs: mean(phases.map((p) => p.longTaskTotalMs)),
      LayoutCount: mean(phases.map((p) => p.perfDelta.LayoutCount)),
      LayoutDurationMs: mean(phases.map((p) => p.perfDelta.LayoutDurationMs)),
      RecalcStyleCount: mean(phases.map((p) => p.perfDelta.RecalcStyleCount)),
      RecalcStyleDurationMs: mean(phases.map((p) => p.perfDelta.RecalcStyleDurationMs)),
      recalcPerFrame: mean(
        phases.map((p) =>
          p.rafCount > 0 && Number.isFinite(p.perfDelta.RecalcStyleCount)
            ? p.perfDelta.RecalcStyleCount / p.rafCount
            : null,
        ),
      ),
      ScriptDurationMs: mean(phases.map((p) => p.perfDelta.ScriptDurationMs)),
      TaskDurationMs: mean(phases.map((p) => p.perfDelta.TaskDurationMs)),
    };
  };
  return {
    count: runs.length,
    readyMs: mean(runs.map((r) => r.readyMs)),
    switchesAttempted: runs.reduce((a, r) => a + (r.result.phases.chatSwitch.extra.switchesAttempted || 0), 0),
    switchesSucceeded: runs.reduce((a, r) => a + (r.result.phases.chatSwitch.extra.switchesSucceeded || 0), 0),
    switchMedianMs: mean(runs.map((r) => r.result.phases.chatSwitch.extra.medianSettleMs)),
    switchMeanMs: mean(runs.map((r) => r.result.phases.chatSwitch.extra.meanSettleMs)),
    phases: {
      chatSwitch: sumPhase('chatSwitch'),
      typing: sumPhase('typing'),
      logScroll: sumPhase('logScroll'),
      listScroll: sumPhase('listScroll'),
    },
    overallPerfDelta: {
      LayoutCount: mean(runs.map((r) => r.result.overallPerfDelta.LayoutCount)),
      LayoutDurationMs: mean(runs.map((r) => r.result.overallPerfDelta.LayoutDurationMs)),
      RecalcStyleCount: mean(runs.map((r) => r.result.overallPerfDelta.RecalcStyleCount)),
      RecalcStyleDurationMs: mean(runs.map((r) => r.result.overallPerfDelta.RecalcStyleDurationMs)),
      ScriptDurationMs: mean(runs.map((r) => r.result.overallPerfDelta.ScriptDurationMs)),
      TaskDurationMs: mean(runs.map((r) => r.result.overallPerfDelta.TaskDurationMs)),
    },
    endGauges: {
      Nodes: mean(runs.map((r) => r.result.endGauges.Nodes)),
      JSEventListeners: mean(runs.map((r) => r.result.endGauges.JSEventListeners)),
      JSHeapUsedMB: mean(runs.map((r) => r.result.endGauges.JSHeapUsedMB)),
    },
    memory: {
      hostWorkingSetMB: mean(runs.map((r) => r.memory.hostWorkingSetMB)),
      webviewWorkingSetMB: mean(runs.map((r) => r.memory.webviewWorkingSetMB)),
      webviewPrivateMB: mean(runs.map((r) => r.memory.webviewPrivateMB)),
      totalPrivateMB: mean(runs.map((r) => r.memory.totalPrivateMB)),
      peakWebviewWorkingSetMB: mean(runs.map((r) => r.memory.peakWebviewWorkingSetMB)),
    },
  };
}

function buildMarkdown(summary, meta) {
  const { on, off } = summary;
  const rows = [
    ['Ready time', fmt(on.readyMs, ' ms'), fmt(off.readyMs, ' ms'), fmtDelta(on.readyMs, off.readyMs, ' ms')],
    ['Chat switches verified', `${on.switchesSucceeded}/${on.switchesAttempted}`, `${off.switchesSucceeded}/${off.switchesAttempted}`, '-'],
    ['Chat switch median settle', fmt(on.switchMedianMs, ' ms'), fmt(off.switchMedianMs, ' ms'), fmtDelta(on.switchMedianMs, off.switchMedianMs, ' ms')],
    ['Chat switch mean settle', fmt(on.switchMeanMs, ' ms'), fmt(off.switchMeanMs, ' ms'), fmtDelta(on.switchMeanMs, off.switchMeanMs, ' ms')],
    ['Overall LayoutCount Δ', fmt(on.overallPerfDelta.LayoutCount), fmt(off.overallPerfDelta.LayoutCount), fmtDelta(on.overallPerfDelta.LayoutCount, off.overallPerfDelta.LayoutCount)],
    ['Overall LayoutDuration Δ', fmt(on.overallPerfDelta.LayoutDurationMs, ' ms'), fmt(off.overallPerfDelta.LayoutDurationMs, ' ms'), fmtDelta(on.overallPerfDelta.LayoutDurationMs, off.overallPerfDelta.LayoutDurationMs, ' ms')],
    ['Overall RecalcStyleCount Δ', fmt(on.overallPerfDelta.RecalcStyleCount), fmt(off.overallPerfDelta.RecalcStyleCount), fmtDelta(on.overallPerfDelta.RecalcStyleCount, off.overallPerfDelta.RecalcStyleCount)],
    ['Overall RecalcStyleDuration Δ', fmt(on.overallPerfDelta.RecalcStyleDurationMs, ' ms'), fmt(off.overallPerfDelta.RecalcStyleDurationMs, ' ms'), fmtDelta(on.overallPerfDelta.RecalcStyleDurationMs, off.overallPerfDelta.RecalcStyleDurationMs, ' ms')],
    ['Overall ScriptDuration Δ', fmt(on.overallPerfDelta.ScriptDurationMs, ' ms'), fmt(off.overallPerfDelta.ScriptDurationMs, ' ms'), fmtDelta(on.overallPerfDelta.ScriptDurationMs, off.overallPerfDelta.ScriptDurationMs, ' ms')],
    ['Overall TaskDuration Δ', fmt(on.overallPerfDelta.TaskDurationMs, ' ms'), fmt(off.overallPerfDelta.TaskDurationMs, ' ms'), fmtDelta(on.overallPerfDelta.TaskDurationMs, off.overallPerfDelta.TaskDurationMs, ' ms')],
    ['End Nodes (gauge)', fmt(on.endGauges.Nodes), fmt(off.endGauges.Nodes), fmtDelta(on.endGauges.Nodes, off.endGauges.Nodes)],
    ['End JSEventListeners (gauge)', fmt(on.endGauges.JSEventListeners), fmt(off.endGauges.JSEventListeners), fmtDelta(on.endGauges.JSEventListeners, off.endGauges.JSEventListeners)],
    ['End JSHeapUsedSize (gauge)', fmt(on.endGauges.JSHeapUsedMB, ' MB'), fmt(off.endGauges.JSHeapUsedMB, ' MB'), fmtDelta(on.endGauges.JSHeapUsedMB, off.endGauges.JSHeapUsedMB, ' MB')],
    ['Host Working Set (median)', fmt(on.memory.hostWorkingSetMB, ' MB'), fmt(off.memory.hostWorkingSetMB, ' MB'), fmtDelta(on.memory.hostWorkingSetMB, off.memory.hostWorkingSetMB, ' MB')],
    ['WebView2 Working Set (median)', fmt(on.memory.webviewWorkingSetMB, ' MB'), fmt(off.memory.webviewWorkingSetMB, ' MB'), fmtDelta(on.memory.webviewWorkingSetMB, off.memory.webviewWorkingSetMB, ' MB')],
    ['WebView2 Private (median)', fmt(on.memory.webviewPrivateMB, ' MB'), fmt(off.memory.webviewPrivateMB, ' MB'), fmtDelta(on.memory.webviewPrivateMB, off.memory.webviewPrivateMB, ' MB')],
    ['WebView2 Working Set (peak)', fmt(on.memory.peakWebviewWorkingSetMB, ' MB'), fmt(off.memory.peakWebviewWorkingSetMB, ' MB'), fmtDelta(on.memory.peakWebviewWorkingSetMB, off.memory.peakWebviewWorkingSetMB, ' MB')],
  ];

  const lines = [
    `# Messa Injection ON vs OFF Benchmark`,
    '',
    `- Pairs: ${meta.runsPerMode} (${meta.sequence.join(', ')}) | Window: ${meta.windowSize} | Timestamp: ${meta.timestamp}`,
    '',
    '## Summary',
    '',
    '| Metric | Injection ON | Injection OFF | Delta (ON - OFF) |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} |`),
    '',
    '## Phase Breakdown (CDP `Performance.getMetrics` deltas & rAF)',
    '',
    '| Phase | Mode | rAF (n) | rAF p50/p95/max (ms) | LongTasks (n / ms) | Layout Δ | Layout Δ (ms) | RecalcStyle Δ | Style Δ (ms) | Recalc/frame | Script Δ (ms) | Task Δ (ms) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const phase of ['chatSwitch', 'typing', 'logScroll', 'listScroll']) {
    for (const [label, grp] of [['ON', on], ['OFF', off]]) {
      const p = grp.phases[phase];
      lines.push(
        `| ${phase} | ${label} | ${fmt(p.rafCount)} | ${fmt(p.rafP50Ms)} / ${fmt(p.rafP95Ms)} / ${fmt(p.rafMaxMs)} | ${fmt(p.longTaskCount)} / ${fmt(p.longTaskTotalMs)} | ${fmt(p.LayoutCount)} | ${fmt(p.LayoutDurationMs)} | ${fmt(p.RecalcStyleCount)} | ${fmt(p.RecalcStyleDurationMs)} | ${fmt(p.recalcPerFrame)} | ${fmt(p.ScriptDurationMs)} | ${fmt(p.TaskDurationMs)} |`,
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runId = crypto.randomBytes(4).toString('hex');
  const tmpDir = path.join(os.tmpdir(), `messa-bench-${runId}`);
  const probePath = path.join(tmpDir, 'bench-probe.js');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(probePath, PROBE_SCRIPT, 'utf8');

  const sequence = [];
  const runResults = [];
  let lease = null;
  const onSignal = () => {
    try { lease?.release(); } catch {}
    process.exit(1);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    lease = await acquireLease({
      priority: opts.priority,
      label: 'bench',
      worktree: REPO_ROOT,
      queueWaitSec: opts.queueWait,
      onWait: ({ position, waiting, ticketId }) => {
        console.error(`[bench] queued (${ticketId}, position ${position}/${waiting}, priority=${opts.priority})`);
      },
    });
    for (let i = 1; i <= opts.runs; i += 1) {
      for (const [tag, injectOn] of [[`ON${i}`, true], [`OFF${i}`, false]]) {
        sequence.push(tag);
        console.error(`[bench] running ${tag} (inject=${injectOn ? 'ON' : 'OFF'}, window=${opts.windowSize})...`);
        const res = await runSingle(tag, injectOn, opts, probePath, tmpDir, lease.token);
        runResults.push(res);
      }
    }
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try { lease?.release(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const onRuns = runResults.filter((r) => r.injectOn);
  const offRuns = runResults.filter((r) => !r.injectOn);
  const summary = {
    on: summarizeGroup(onRuns),
    off: summarizeGroup(offRuns),
  };
  const meta = {
    timestamp: new Date().toISOString(),
    runsPerMode: opts.runs,
    windowSize: opts.windowSize,
    sequence,
  };
  const payload = { meta, summary, runs: runResults };
  const md = buildMarkdown(summary, meta);

  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(payload, null, 2), 'utf8');
  }
  if (opts.md) {
    fs.mkdirSync(path.dirname(opts.md), { recursive: true });
    fs.writeFileSync(opts.md, md, 'utf8');
  }
  console.log(md);
}

main().catch((err) => fail(err?.stack || String(err)));
