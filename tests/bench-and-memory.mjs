import assert from 'node:assert/strict';
import {
  buildMarkdown,
  buildProbeScript,
  extractThreadIdFromHref,
  normalizeComposerText,
  parseArgs as parseBenchArgs,
  revalidateReadRowByHref,
  runSafeTypingPhase,
  summarizeGroup,
} from './app/bench.mjs';
import {
  extractUserDataDir,
  filterMessaProcesses,
  normalizeUserDataDir,
  parseArgs as parseMemArgs,
  summarizeMessaProcesses,
} from './app/sample-memory.mjs';

const MIB = 1024 * 1024;

// --- sample-memory.mjs tests ---

assert.equal(
  normalizeUserDataDir('"C:/Users/Test User/AppData/Local/io.github.miles2542.messa/EBWebView/"'),
  'c:\\users\\test user\\appdata\\local\\io.github.miles2542.messa\\ebwebview',
);
assert.equal(
  extractUserDataDir(
    'msedgewebview2.exe --type=renderer --user-data-dir="C:\\Users\\Test\\AppData\\Local\\io.github.miles2542.messa-probe\\EBWebView" --lang=en-US',
  ),
  'c:\\users\\test\\appdata\\local\\io.github.miles2542.messa-probe\\ebwebview',
);
assert.equal(
  extractUserDataDir(
    'msedgewebview2.exe --user-data-dir=C:\\Users\\Test\\AppData\\Local\\io.github.miles2542.messa\\EBWebView --foo=1',
  ),
  'c:\\users\\test\\appdata\\local\\io.github.miles2542.messa\\ebwebview',
);
assert.equal(extractUserDataDir('messa.exe'), null);

const MOCK_PROCS = [
  // Release tree
  {
    ProcessId: 1000,
    ParentProcessId: 500,
    Name: 'messa.exe',
    WorkingSetSize: 50 * MIB,
    PrivatePageCount: 30 * MIB,
    CommandLine: '"C:\\Program Files\\Messa\\messa.exe"',
  },
  {
    ProcessId: 1001,
    ParentProcessId: 1000,
    Name: 'msedgewebview2.exe',
    WorkingSetSize: 80 * MIB,
    PrivatePageCount: 40 * MIB,
    CommandLine:
      'msedgewebview2.exe --user-data-dir="C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa\\EBWebView"',
  },
  {
    ProcessId: 1002,
    ParentProcessId: 1001,
    Name: 'msedgewebview2.exe',
    WorkingSetSize: 220 * MIB,
    PrivatePageCount: 160 * MIB,
    CommandLine:
      'msedgewebview2.exe --type=renderer --user-data-dir=C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa\\EBWebView',
  },
  // Probe tree (shared prefix io.github.miles2542.messa!)
  {
    ProcessId: 2000,
    ParentProcessId: 600,
    Name: 'messa.exe',
    WorkingSetSize: 45 * MIB,
    PrivatePageCount: 25 * MIB,
    CommandLine: '"X:\\repo\\src-tauri\\target\\debug\\messa.exe"',
  },
  {
    ProcessId: 2001,
    ParentProcessId: 2000,
    Name: 'msedgewebview2.exe',
    WorkingSetSize: 70 * MIB,
    PrivatePageCount: 35 * MIB,
    CommandLine:
      'msedgewebview2.exe --user-data-dir="C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa-probe\\EBWebView"',
  },
  {
    ProcessId: 2002,
    ParentProcessId: 2001,
    Name: 'msedgewebview2.exe',
    WorkingSetSize: 150 * MIB,
    PrivatePageCount: 110 * MIB,
    CommandLine: 'msedgewebview2.exe --type=gpu-process', // no --user-data-dir; caught by --root-pid subtree!
  },
  // Unrelated app WebView2
  {
    ProcessId: 3000,
    ParentProcessId: 700,
    Name: 'msedgewebview2.exe',
    WorkingSetSize: 500 * MIB,
    PrivatePageCount: 400 * MIB,
    CommandLine: 'msedgewebview2.exe --user-data-dir="C:\\Users\\u\\AppData\\Local\\OtherApp\\EBWebView"',
  },
];

// --root-pid isolates strictly to probe tree (including child missing --user-data-dir)
{
  const s = summarizeMessaProcesses(MOCK_PROCS, { rootPid: 2000, timestamp: '2026-01-01T00:00:00.000Z' });
  assert.equal(s.running, true);
  assert.deepEqual(s.hostPids, [2000]);
  assert.equal(s.hostCount, 1);
  assert.equal(s.hostWorkingSetMB, 45);
  assert.equal(s.webviewCount, 2);
  assert.equal(s.webviewWorkingSetMB, 220);
  assert.equal(s.webviewPrivateMB, 145);
  assert.equal(s.totalWorkingSetMB, 265);
  assert.equal(s.totalPrivateMB, 170);
  assert.equal('profiles' in s, false);
}

// Dead/missing --root-pid never falls back to release messa.exe
{
  const s = summarizeMessaProcesses(MOCK_PROCS, { rootPid: 99999 });
  assert.equal(s.running, false);
  assert.deepEqual(s.hostPids, []);
  assert.equal(s.totalWorkingSetMB, 0);
}

// --profile-dir on release does NOT prefix-match messa-probe
{
  const s = summarizeMessaProcesses(MOCK_PROCS, {
    profileDir: 'C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa',
  });
  assert.equal(s.running, true);
  assert.deepEqual(s.hostPids, [1000]);
  assert.equal(s.webviewCount, 2);
  assert.equal(s.webviewWorkingSetMB, 300);
  assert.equal(s.totalWorkingSetMB, 350);
}

// --profile-dir on probe root or EBWebView subdir matches ONLY probe tree
{
  for (const dir of [
    'C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa-probe',
    'C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa-probe\\EBWebView',
    'C:/Users/u/AppData/Local/io.github.miles2542.messa-probe/EBWebView/',
  ]) {
    const s = summarizeMessaProcesses(MOCK_PROCS, { profileDir: dir });
    assert.equal(s.running, true);
    assert.deepEqual(s.hostPids, [2000]);
    assert.equal(s.webviewCount, 1);
    assert.equal(s.webviewWorkingSetMB, 70);
    assert.equal(s.hostWorkingSetMB, 45);
  }
}

// Unused --profile-dir returns empty
{
  const s = summarizeMessaProcesses(MOCK_PROCS, {
    profileDir: 'C:\\Users\\u\\AppData\\Local\\io.github.miles2542.messa-probe-2',
  });
  assert.equal(s.running, false);
  assert.equal(s.hostCount, 0);
  assert.equal(s.webviewCount, 0);
}

// Default mode with multiple profiles exposes profiles breakdown while preserving legacy keys
{
  const s = summarizeMessaProcesses(MOCK_PROCS);
  assert.equal(s.running, true);
  assert.equal(s.hostCount, 2);
  assert.deepEqual(s.hostPids, [1000, 2000]);
  assert.equal(s.webviewCount, 3);
  assert.ok(Array.isArray(s.profiles));
  assert.equal(s.profiles.length, 2);
  const releaseProf = s.profiles.find((p) => p.userDataDir.endsWith('io.github.miles2542.messa\\ebwebview'));
  const probeProf = s.profiles.find((p) => p.userDataDir.endsWith('io.github.miles2542.messa-probe\\ebwebview'));
  assert.ok(releaseProf);
  assert.ok(probeProf);
  assert.deepEqual(releaseProf.hostPids, [1000]);
  assert.equal(releaseProf.totalWorkingSetMB, 350);
  assert.deepEqual(probeProf.hostPids, [2000]);
  assert.equal(probeProf.totalWorkingSetMB, 115);
}

// Default mode with single profile omits profiles key
{
  const single = MOCK_PROCS.slice(0, 3);
  const s = summarizeMessaProcesses(single);
  assert.equal(s.running, true);
  assert.equal('profiles' in s, false);
}

// Cyclic ParentProcessId graph terminates cleanly
{
  const cyclic = [
    { ProcessId: 10, ParentProcessId: 11, Name: 'messa.exe', WorkingSetSize: 10 * MIB, PrivatePageCount: 5 * MIB },
    { ProcessId: 11, ParentProcessId: 10, Name: 'msedgewebview2.exe', WorkingSetSize: 20 * MIB, PrivatePageCount: 10 * MIB },
  ];
  const res = filterMessaProcesses(cyclic, { rootPid: 10 });
  assert.equal(res.hosts.length, 1);
  assert.equal(res.webviews.length, 1);
}

// sample-memory CLI args
{
  const p1 = parseMemArgs(['--once', '--root-pid', '4242', '--exact-profile', 'C:\\tmp\\prof']);
  assert.equal(p1.once, true);
  assert.equal(p1.rootPid, 4242);
  assert.ok(p1.profileDir.endsWith('prof'));
  const p2 = parseMemArgs(['--profile-dir', 'C:\\tmp\\prof2']);
  assert.ok(p2.profileDir.endsWith('prof2'));
}

// --- bench.mjs tests ---

assert.equal(normalizeComposerText(' \u200b\ufeff '), '');
assert.equal(normalizeComposerText(' \u200bhello '), 'hello');
assert.equal(extractThreadIdFromHref('/messages/t/123456789/'), '123456789');
assert.equal(extractThreadIdFromHref('/messages/e2ee/t/987654321/'), '987654321');
assert.equal(extractThreadIdFromHref('/messages/requests/'), null);

// Generated probe script compiles cleanly as async JS and drops legacy duplicate unread logic
{
  const script = buildProbeScript();
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  assert.doesNotThrow(() => new AsyncFunction(script));
  assert.ok(script.includes('revalidateReadRowByHref'));
  assert.ok(script.includes('runSafeTypingPhase'));
  assert.ok(script.includes('window.__messaTest?.isReadRow'));
  assert.ok(script.includes('midScrollTop'));
  assert.ok(script.includes('maxScrollDelta'));
  assert.ok(!script.includes('isDomUnread'));
}

// revalidateReadRowByHref unit helper
function makeLink({
  href = '/messages/t/111/',
  isConnected = true,
  rect = { left: 10, top: 100, width: 280, height: 60, right: 290, bottom: 160 },
  row = null,
} = {}) {
  const el = {
    isConnected,
    getAttribute: (name) => (name === 'href' ? href : null),
    getBoundingClientRect: () => rect,
    contains: (node) => node === el,
    closest: (sel) => (sel === '[role="row"]' ? row : null),
  };
  return el;
}

function makeDoc(links, hitTarget = undefined) {
  return {
    querySelectorAll: () => links,
    elementFromPoint: () => (hitTarget === undefined ? links[0] || null : hitTarget),
  };
}

const win = { innerWidth: 1280, innerHeight: 800 };

// Valid read row returns fresh click coordinates
{
  const link = makeLink();
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.cx, 130);
  assert.equal(res.cy, 130);
  assert.equal(res.readReason, 'dom+mwp-read');
}

// Disappeared link fails closed
{
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([makeLink({ href: '/messages/t/222/' })]),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'link-disappeared');
}

// Disconnected link fails closed
{
  const link = makeLink({ isConnected: false });
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'link-disconnected');
}

// Out-of-view link fails closed
{
  const link = makeLink({ rect: { left: 10, top: 780, width: 280, height: 60, right: 290, bottom: 840 } });
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'link-out-of-view');
}

// Hit-target mismatch (shifted row/overlay at coordinates) fails closed
{
  const link = makeLink();
  const otherRow = makeLink({ href: '/messages/t/999/' });
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link], otherRow),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'hit-target-mismatch');
}

// Unread marker on enclosing row wrapper fails closed
{
  const row = {
    matches: (sel) => sel.includes('data-fmess-unread'),
    querySelector: () => null,
  };
  const link = makeLink({ row });
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => ({ read: true, reason: 'dom+mwp-read' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'row-unread-marker');
}

// Newly unread row fails closed
{
  const link = makeLink();
  const res = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => ({ read: false, reason: 'mwp-unread' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'mwp-unread');
}

// Missing or throwing isReadRow fails closed
{
  const link = makeLink();
  const missing = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: null,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'missing-isReadRow');

  const threw = await revalidateReadRowByHref('/messages/t/111/', {
    doc: makeDoc([link]),
    win,
    isReadRow: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(threw.ok, false);
  assert.equal(threw.reason, 'isReadRow-error');
}

// runSafeTypingPhase guards
const noopSleep = async () => {};
const mkComposer = (text = '', isConnected = true) => ({
  textContent: text,
  isConnected,
  getBoundingClientRect: () => ({ left: 400, top: 700, width: 300, height: 40 }),
});

// Pre-existing draft refuses to type and sends zero inputs
{
  const sent = [];
  const tb = mkComposer('user draft do not clobber');
  const res = await runSafeTypingPhase({
    queryComposer: () => tb,
    sendInput: async (steps) => sent.push(steps),
    sleep: noopSleep,
  });
  assert.equal(res.skipped, true);
  assert.equal(res.skipReason, 'pre-existing-draft');
  assert.equal(res.preExistingDraftLength, 'user draft do not clobber'.length);
  assert.equal(res.composerCleared, true);
  assert.equal(res.composerConfirmedEmpty, false);
  assert.equal(sent.length, 0);
}

// Draft hydrating after focus click aborts before typing any chunk
{
  const sent = [];
  let queries = 0;
  const emptyTb = mkComposer('');
  const hydratedTb = mkComposer('late draft');
  const res = await runSafeTypingPhase({
    queryComposer: () => (++queries === 1 ? emptyTb : hydratedTb),
    sendInput: async (steps) => sent.push(steps),
    sleep: noopSleep,
  });
  assert.equal(res.skipped, true);
  assert.equal(res.skipReason, 'pre-existing-draft');
  assert.equal(sent.length, 1); // only focus click
  assert.ok('click' in sent[0][0]);
}

// Normal empty composer types, clears, re-queries connected composer, confirms empty
{
  const sent = [];
  let tb = mkComposer('');
  const res = await runSafeTypingPhase({
    queryComposer: () => tb,
    sendInput: async (steps) => {
      sent.push(steps);
      for (const s of steps) {
        if (s.type) tb = mkComposer(tb.textContent + s.type);
        if (s.key === 'Backspace') tb = mkComposer('\u200b'); // remounted with ZWSP
      }
    },
    sleep: noopSleep,
    chunks: ['a', 'b'],
  });
  assert.equal(res.skipped, false);
  assert.equal(res.composerCleared, true);
  assert.equal(res.composerConfirmedEmpty, true);
  assert.equal(res.remainingLength, 0);
}

// Retries clear once with refocus if first clear fails
{
  let clearAttempts = 0;
  let tb = mkComposer('');
  const res = await runSafeTypingPhase({
    queryComposer: () => tb,
    sendInput: async (steps) => {
      for (const s of steps) {
        if (s.type) tb = mkComposer(tb.textContent + s.type);
        if (s.key === 'Backspace') {
          clearAttempts += 1;
          if (clearAttempts >= 2) tb = mkComposer('');
        }
      }
    },
    sleep: noopSleep,
    chunks: ['hi'],
  });
  assert.equal(clearAttempts, 2);
  assert.equal(res.composerConfirmedEmpty, true);
}

// Disconnected composer after clear fails closed
{
  let tb = mkComposer('');
  const res = await runSafeTypingPhase({
    queryComposer: () => tb,
    sendInput: async (steps) => {
      for (const s of steps) {
        if (s.type) tb = mkComposer(tb.textContent + s.type);
        if (s.key === 'Backspace') tb = mkComposer('', false);
      }
    },
    sleep: noopSleep,
    chunks: ['x'],
  });
  assert.equal(res.skipped, false);
  assert.equal(res.composerCleared, false);
  assert.equal(res.composerConfirmedEmpty, false);
  assert.equal(res.remainingLength, null);
  assert.equal(res.clearError, 'composer-disconnected');
}

// Leftover text after retry fails closed
{
  let tb = mkComposer('');
  const res = await runSafeTypingPhase({
    queryComposer: () => tb,
    sendInput: async (steps) => {
      for (const s of steps) {
        if (s.type) tb = mkComposer(tb.textContent + s.type);
      }
    },
    sleep: noopSleep,
    chunks: ['stuck'],
  });
  assert.equal(res.skipped, false);
  assert.equal(res.composerCleared, false);
  assert.equal(res.composerConfirmedEmpty, false);
  assert.equal(res.remainingLength, 5);
}

// Schema backwards-compatibility for summarizeGroup & buildMarkdown
{
  const mkPhase = (extra = {}) => ({
    durationMs: 100,
    rafCount: 10,
    rafP50Ms: 16,
    rafP95Ms: 24,
    rafMaxMs: 30,
    longTaskCount: 1,
    longTaskTotalMs: 55,
    perfDelta: {
      LayoutCount: 2,
      LayoutDurationMs: 4,
      RecalcStyleCount: 5,
      RecalcStyleDurationMs: 8,
      ScriptDurationMs: 12,
      TaskDurationMs: 20,
    },
    extra,
  });
  const mkRun = (injectOn) => ({
    injectOn,
    readyMs: 1200,
    result: {
      phases: {
        chatSwitch: mkPhase({
          switchesAttempted: 2,
          switchesSucceeded: 2,
          medianSettleMs: 300,
          meanSettleMs: 320,
        }),
        typing: mkPhase({ skipped: false, composerCleared: true, composerConfirmedEmpty: true }),
        logScroll: mkPhase({ beforeScrollTop: 500, midScrollTop: 100, afterScrollTop: 500, maxScrollDelta: 400 }),
        listScroll: mkPhase({ beforeScrollTop: 0, midScrollTop: 400, afterScrollTop: 0, maxScrollDelta: 400 }),
      },
      overallPerfDelta: {
        LayoutCount: 8,
        LayoutDurationMs: 16,
        RecalcStyleCount: 20,
        RecalcStyleDurationMs: 32,
        ScriptDurationMs: 48,
        TaskDurationMs: 80,
      },
      endGauges: { Nodes: 5000, JSEventListeners: 1200, JSHeapUsedMB: 90 },
    },
    memory: {
      hostWorkingSetMB: 45,
      webviewWorkingSetMB: 220,
      webviewPrivateMB: 145,
      totalPrivateMB: 170,
      peakWebviewWorkingSetMB: 240,
    },
  });

  const summary = {
    on: summarizeGroup([mkRun(true)]),
    off: summarizeGroup([mkRun(false)]),
  };
  const md = buildMarkdown(summary, {
    timestamp: '2026-01-01T00:00:00.000Z',
    runsPerMode: 1,
    windowSize: '1280x800',
    sequence: ['ON1', 'OFF1'],
  });
  assert.ok(md.includes('# Messa Injection ON vs OFF Benchmark'));
  assert.ok(md.includes('| Metric | Injection ON | Injection OFF | Delta (ON - OFF) |'));
  assert.ok(md.includes('| Chat switches verified | 2/2 | 2/2 | - |'));
  assert.ok(md.includes('| Phase | Mode | rAF (n) | rAF p50/p95/max (ms) |'));
  assert.ok(md.includes('| chatSwitch | ON |'));
  assert.ok(md.includes('| listScroll | OFF |'));

  const benchOpts = parseBenchArgs(['--runs', '1', '--probe-profile', 'C:\\tmp\\my-probe']);
  assert.equal(benchOpts.runs, 1);
  assert.ok(benchOpts.probeProfile.endsWith('my-probe'));
}

console.log('bench-and-memory: all assertions passed');
