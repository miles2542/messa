#!/usr/bin/env node
// Repeatable Injection ON vs OFF live benchmark with CDP Performance.getMetrics deltas.
// Alternating pairs: ON1, OFF1, ON2, OFF2, ... with zero screenshots during timed intervals.
//
// Live-account safeguards:
//   - NEVER sends messages (no Enter in composer, no Send button clicks).
//   - NEVER opens unread chats (live href re-lookup + hit-target check + isReadRow guard immediately before click).
//   - NEVER clicks call/video buttons.
//   - NEVER logs contact names, message text, thread IDs, or auth tokens.
//   - Refuses to type into a composer with a pre-existing draft, and strictly asserts connected empty composer after clear.
//
// Usage:
//   node tests/app/bench.mjs [--runs 2] [--window-size 1280x800] [--priority normal] [--probe-profile <dir>] [--out <file.json>] [--md <file.md>]
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROBE_PROFILE, acquireLease, getLeaseInfo, parsePriority } from './probe-queue.mjs';
import { queryMessaMemory } from './sample-memory.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUN_PROBE = path.join(REPO_ROOT, 'tests', 'app', 'run-probe.mjs');

function fail(msg) {
  console.error(`[bench] ${msg}`);
  process.exit(1);
}

export function parseArgs(argv) {
  const opts = {
    runs: 2,
    windowSize: '1280x800',
    priority: 'normal',
    queueWait: 300,
    probeProfile: DEFAULT_PROBE_PROFILE,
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
      case '--probe-profile':
        opts.probeProfile = path.resolve(next());
        break;
      case '--out':
        opts.out = path.resolve(next());
        break;
      case '--md':
        opts.md = path.resolve(next());
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: node tests/app/bench.mjs [--runs 2] [--window-size 1280x800] [--priority high|normal|low|0..9] [--queue-wait <s>] [--probe-profile <dir>] [--out <file.json>] [--md <file.md>]',
        );
        process.exit(0);
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

// Self-contained helpers exported for unit tests AND serialized verbatim into PROBE_SCRIPT.
export function normalizeComposerText(text) {
  return String(text || '').replace(/[\u200b\ufeff]/g, '').trim();
}

export function extractThreadIdFromHref(href) {
  const m = String(href || '').match(/\/t\/(\d+)/);
  return m ? m[1] : null;
}

export async function revalidateReadRowByHref(href, deps = {}) {
  const doc = deps.doc || document;
  const win = deps.win || window;
  const isReadRow = deps.isReadRow || win.__messaTest?.isReadRow;
  const expectedId = deps.expectedThreadId ?? extractThreadIdFromHref(href);
  if (!href || typeof href !== 'string') {
    return { ok: false, reason: 'missing-href' };
  }

  const links = [...doc.querySelectorAll('[role="navigation"] [role="grid"] a[href]')];
  const link = links.find((el) => el.getAttribute('href') === href) || null;
  if (!link) return { ok: false, reason: 'link-disappeared' };
  if (link.isConnected === false) return { ok: false, reason: 'link-disconnected' };

  const actualId = extractThreadIdFromHref(link.getAttribute('href'));
  if (expectedId && actualId !== expectedId) {
    return { ok: false, reason: 'thread-id-mismatch' };
  }

  const r = link.getBoundingClientRect();
  if (
    r.width < 20 ||
    r.height < 20 ||
    r.top < 0 ||
    r.bottom > win.innerHeight ||
    r.left < 0 ||
    r.left >= win.innerWidth
  ) {
    return { ok: false, reason: 'link-out-of-view' };
  }

  const cx = Math.round(r.left + Math.min(r.width / 2, 120));
  const cy = Math.round(r.top + r.height / 2);
  if (cx < 0 || cy < 0 || cx >= win.innerWidth || cy >= win.innerHeight) {
    return { ok: false, reason: 'click-point-out-of-view' };
  }

  if (typeof doc.elementFromPoint === 'function') {
    const hit = doc.elementFromPoint(cx, cy);
    if (!hit || (hit !== link && !link.contains(hit))) {
      return { ok: false, reason: 'hit-target-mismatch' };
    }
  }

  // Catch any unread marker placed on the enclosing row wrapper outside the anchor.
  const row = link.closest?.('[role="row"]');
  if (
    row &&
    row !== link &&
    (row.matches?.('[data-fmess-unread], [aria-label*="unread" i]') ||
      row.querySelector?.('[data-fmess-unread], [aria-label*="unread" i]'))
  ) {
    return { ok: false, reason: 'row-unread-marker' };
  }

  if (typeof isReadRow !== 'function') {
    return { ok: false, reason: 'missing-isReadRow' };
  }
  let check;
  try {
    check = await isReadRow(link);
  } catch {
    return { ok: false, reason: 'isReadRow-error' };
  }
  if (!check || check.read !== true) {
    return { ok: false, reason: check?.reason || 'became-unread' };
  }

  return { ok: true, link, cx, cy, href, readReason: check.reason || 'read' };
}

export async function runSafeTypingPhase({
  queryComposer,
  sendInput,
  sleep,
  chunks = ['bench ', 'draft ', 'probe ', '12345'],
}) {
  const tb = queryComposer();
  if (!tb || tb.isConnected === false) {
    return {
      skipped: true,
      skipReason: 'missing-composer',
      composerCleared: true,
      composerConfirmedEmpty: true,
      remainingLength: 0,
    };
  }

  const preExisting = normalizeComposerText(tb.textContent);
  if (preExisting.length > 0) {
    return {
      skipped: true,
      skipReason: 'pre-existing-draft',
      preExistingDraftLength: preExisting.length,
      composerCleared: true,
      composerConfirmedEmpty: false,
      remainingLength: preExisting.length,
    };
  }

  const r = tb.getBoundingClientRect();
  await sendInput([
    { click: [Math.round(r.left + Math.min(40, r.width / 2)), Math.round(r.top + r.height / 2)] },
  ]);
  await sleep(100);

  // Re-verify after focusing in case a saved draft hydrated into the composer.
  const focusedTb = queryComposer();
  if (!focusedTb || focusedTb.isConnected === false) {
    return {
      skipped: true,
      skipReason: 'composer-disconnected-before-type',
      composerCleared: true,
      composerConfirmedEmpty: true,
      remainingLength: 0,
    };
  }
  const draftAfterFocus = normalizeComposerText(focusedTb.textContent);
  if (draftAfterFocus.length > 0) {
    return {
      skipped: true,
      skipReason: 'pre-existing-draft',
      preExistingDraftLength: draftAfterFocus.length,
      composerCleared: true,
      composerConfirmedEmpty: false,
      remainingLength: draftAfterFocus.length,
    };
  }

  for (const c of chunks) {
    await sendInput([{ type: c }]);
    await sleep(80);
  }

  const clearComposer = async (refocus) => {
    if (refocus) {
      const target = queryComposer();
      if (target && target.isConnected !== false) {
        const cr = target.getBoundingClientRect();
        await sendInput([
          { click: [Math.round(cr.left + Math.min(40, cr.width / 2)), Math.round(cr.top + cr.height / 2)] },
        ]);
        await sleep(60);
      }
    }
    await sendInput([
      { key: 'a', modifiers: ['ctrl'] },
      { key: 'Backspace' },
    ]);
    await sleep(120);
  };

  await clearComposer(false);
  let currentTb = queryComposer();
  let remaining = currentTb && currentTb.isConnected !== false ? normalizeComposerText(currentTb.textContent) : null;
  if (remaining !== null && remaining.length > 0) {
    await clearComposer(true);
    currentTb = queryComposer();
    remaining = currentTb && currentTb.isConnected !== false ? normalizeComposerText(currentTb.textContent) : null;
  }

  if (!currentTb || currentTb.isConnected === false || remaining === null) {
    return {
      skipped: false,
      composerCleared: false,
      composerConfirmedEmpty: false,
      remainingLength: null,
      clearError: 'composer-disconnected',
    };
  }

  const confirmedEmpty = remaining.length === 0;
  return {
    skipped: false,
    composerCleared: confirmedEmpty,
    composerConfirmedEmpty: confirmedEmpty,
    remainingLength: remaining.length,
  };
}

export function buildProbeScript() {
  return `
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

${normalizeComposerText.toString()}
${extractThreadIdFromHref.toString()}
${revalidateReadRowByHref.toString()}
${runSafeTypingPhase.toString()}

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

const afterNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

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

const pickReadChats = async (limit = 3) => {
  const isReadRow = window.__messaTest?.isReadRow;
  if (typeof isReadRow !== 'function') {
    return { picked: [], skippedUnread: 0, unreadGuardMode: 'missing-isReadRow', totalVisibleLinks: 0 };
  }

  const currentId = extractThreadIdFromHref(location.pathname);
  const links = [...document.querySelectorAll('[role="navigation"] [role="grid"] a[href*="/t/"]')];
  const seen = new Set();
  const picked = [];
  let skippedUnread = 0;
  let sawMwpRead = false;

  for (const link of links) {
    if (picked.length >= limit) break;
    const href = link.getAttribute('href') || '';
    const id = extractThreadIdFromHref(href);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (id === currentId) continue;

    const r = link.getBoundingClientRect();
    if (r.width < 20 || r.height < 20 || r.top < 0 || r.bottom > window.innerHeight) continue;

    const check = await revalidateReadRowByHref(href, { expectedThreadId: id, isReadRow });
    if (!check.ok) {
      skippedUnread += 1;
      continue;
    }
    if (check.readReason === 'dom+mwp-read') sawMwpRead = true;
    // Store only href and thread id; never retain stale DOM references or coordinates.
    picked.push({ id, href });
  }

  return {
    picked,
    skippedUnread,
    unreadGuardMode: sawMwpRead ? 'dom+MWPIsThreadUnread' : 'messaTest.isReadRow(dom-only)',
    totalVisibleLinks: seen.size,
  };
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

const isScrollableY = (el) => {
  if (!el || !(el instanceof Element)) return false;
  const st = getComputedStyle(el);
  return /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 20;
};

const findScrollable = (startEl) => {
  if (!startEl) return null;
  for (let el = startEl; el && el !== document.body; el = el.parentElement) {
    if (isScrollableY(el)) return el;
  }
  let best = null;
  let bestRange = 0;
  for (const el of startEl.querySelectorAll('*')) {
    if (!isScrollableY(el)) continue;
    const range = el.scrollHeight - el.clientHeight;
    if (range > bestRange) {
      best = el;
      bestRange = range;
    }
  }
  return best || startEl;
};

const startPerf = await getPerfMetrics();
const { picked, skippedUnread, unreadGuardMode, totalVisibleLinks } = await pickReadChats(3);

// Phase 1: Verified chat switching with immediate href/coordinate/isReadRow revalidation before each click.
const chatSwitchPhase = await measurePhase(async () => {
  const attempts = [];
  let revalidatedCount = 0;
  let skippedOnRevalidate = 0;

  for (const cand of picked) {
    const check = await revalidateReadRowByHref(cand.href, { expectedThreadId: cand.id });
    if (!check.ok) {
      skippedOnRevalidate += 1;
      attempts.push({
        succeeded: false,
        revalidated: false,
        skipReason: check.reason,
        pathChanged: false,
        fpChanged: false,
        settleMs: null,
      });
      continue;
    }
    revalidatedCount += 1;

    const prevPath = location.pathname;
    const prevFp = mainFingerprint();
    const t0 = performance.now();
    await sendInput([{ click: [check.cx, check.cy] }]);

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
    attempts.push({
      succeeded: changed,
      revalidated: true,
      readReason: check.readReason,
      pathChanged,
      fpChanged,
      settleMs,
    });
    await sleep(300);
  }

  const succeededLatencies = attempts.filter((a) => a.succeeded && a.settleMs !== null).map((a) => a.settleMs);
  return {
    unreadGuardMode,
    skippedUnread,
    totalVisibleLinks,
    revalidatedCount,
    skippedOnRevalidate,
    switchesAttempted: attempts.length,
    switchesSucceeded: attempts.filter((a) => a.succeeded).length,
    medianSettleMs: round2(median(succeededLatencies)),
    meanSettleMs: round2(mean(succeededLatencies)),
    attempts,
  };
});

// Phase 2: Composer typing with pre-existing draft guard + guaranteed connected empty check (never sends!).
const typingPhase = await measurePhase(async () =>
  runSafeTypingPhase({
    queryComposer: () => document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]'),
    sendInput,
    sleep,
  }),
);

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
  const mid = scroller.scrollTop;
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, 420] }]);
    await sleep(60);
  }
  await sleep(150);
  return {
    skipped: false,
    scrollableFound: scroller.scrollHeight > scroller.clientHeight + 20,
    beforeScrollTop: Math.round(before),
    midScrollTop: Math.round(mid),
    afterScrollTop: Math.round(scroller.scrollTop),
    maxScrollDelta: Math.round(Math.abs(mid - before)),
  };
});

// Phase 4: Chat list scroll.
const listScrollPhase = await measurePhase(async () => {
  const listRoot =
    document.querySelector('[data-fmess-list]') ||
    document.querySelector('[role="navigation"] [role="grid"]');
  const scroller = findScrollable(listRoot);
  if (!scroller) return { skipped: true };
  const r = scroller.getBoundingClientRect();
  const cx = Math.round(r.left + r.width / 2);
  const cy = Math.round(r.top + r.height / 2);
  const before = scroller.scrollTop;
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, 420] }]);
    await sleep(60);
  }
  const mid = scroller.scrollTop;
  for (let i = 0; i < 6; i += 1) {
    await sendInput([{ wheel: [cx, cy, 0, -420] }]);
    await sleep(60);
  }
  await sleep(150);
  return {
    skipped: false,
    scrollableFound: scroller.scrollHeight > scroller.clientHeight + 20,
    beforeScrollTop: Math.round(before),
    midScrollTop: Math.round(mid),
    afterScrollTop: Math.round(scroller.scrollTop),
    maxScrollDelta: Math.round(Math.abs(mid - before)),
  };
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
}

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

async function runSingle(label, injectOn, opts, probePath, tmpDir, leaseToken, queueDir) {
  const outPath = path.join(tmpDir, `${label}.report.json`);
  const args = [
    '--probe', probePath,
    '--probe-profile', opts.probeProfile,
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
        const leaseInfo = getLeaseInfo(queueDir);
        const activeChildPid =
          leaseInfo &&
          !leaseInfo.corrupt &&
          leaseInfo.token === leaseToken &&
          Number.isInteger(leaseInfo.childPid) &&
          leaseInfo.childPid > 0
            ? leaseInfo.childPid
            : null;
        const isolationMode = activeChildPid !== null ? 'root-pid' : 'profile-dir';
        const sample =
          activeChildPid !== null
            ? queryMessaMemory({ rootPid: activeChildPid })
            : queryMessaMemory({ profileDir: opts.probeProfile });
        if (sample.running) {
          memSamples.push({ ...sample, isolationMode, rootPid: activeChildPid });
        }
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
  const typingExtra = report.result?.phases?.typing?.extra;
  if (typingExtra && !typingExtra.skipped && typingExtra.composerConfirmedEmpty !== true) {
    throw new Error(
      `${label}: composer was NOT confirmed empty after typing (remainingLength=${typingExtra.remainingLength ?? 'unknown'})!`,
    );
  }
  if (typingExtra?.composerCleared === false) {
    throw new Error(`${label}: composer draft was NOT cleared!`);
  }

  const hostPids = [...new Set(memSamples.flatMap((s) => s.hostPids || []))].sort((a, b) => a - b);
  const isolationModes = [...new Set(memSamples.map((s) => s.isolationMode).filter(Boolean))].sort();
  const mem = {
    sampleCount: memSamples.length,
    isolationMode: isolationModes.length === 1 ? isolationModes[0] : (isolationModes.join('+') || 'none'),
    profileDir: opts.probeProfile,
    hostPids,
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

export function summarizeGroup(runs) {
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

export function buildMarkdown(summary, meta) {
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
  const queueDir = path.join(opts.probeProfile, 'probe-queue');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(probePath, buildProbeScript(), 'utf8');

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
      queueDir,
      queueWaitSec: opts.queueWait,
      onWait: ({ position, waiting, ticketId }) => {
        console.error(`[bench] queued (${ticketId}, position ${position}/${waiting}, priority=${opts.priority})`);
      },
    });
    for (let i = 1; i <= opts.runs; i += 1) {
      for (const [tag, injectOn] of [[`ON${i}`, true], [`OFF${i}`, false]]) {
        sequence.push(tag);
        console.error(`[bench] running ${tag} (inject=${injectOn ? 'ON' : 'OFF'}, window=${opts.windowSize})...`);
        const res = await runSingle(tag, injectOn, opts, probePath, tmpDir, lease.token, queueDir);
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

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => fail(err?.stack || String(err)));
}
