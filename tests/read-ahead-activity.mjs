// Tests dom/activity.ts idle tracking/scheduling and features/read-ahead.ts idle
// gating, 15 s boot delay, one-shot list trigger, and warmSecureChat cooldown.
// `node tests/read-ahead-activity.mjs`
import { createActivityTracker } from '../src-tauri/src/inject/dom/activity.ts';
import { installReadAhead } from '../src-tauri/src/inject/features/read-ahead.ts';

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

function makeFakeClock(startNow = 0) {
  let nowMs = startNow;
  let nextId = 1;
  const timers = new Map();
  const cleared = [];
  const intervals = new Map();
  const idleCallbacks = [];

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: nowMs + Math.max(0, ms), ms: Math.max(0, ms), fn });
    return id;
  };
  const clearTimeoutFn = (id) => {
    if (timers.delete(id)) cleared.push(id);
  };
  const setIntervalFn = (fn, ms = 0) => {
    const id = nextId++;
    const entry = { at: nowMs + Math.max(1, ms), every: Math.max(1, ms), fn };
    intervals.set(id, entry);
    return id;
  };
  const clearIntervalFn = (id) => {
    intervals.delete(id);
  };
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  };
  const advance = async (ms, { idleRemaining = 50, didTimeout = false } = {}) => {
    const end = nowMs + ms;
    for (;;) {
      await settle();
      if (idleCallbacks.length > 0) {
        const cb = idleCallbacks.shift();
        cb({ timeRemaining: () => idleRemaining, didTimeout });
        continue;
      }
      let best = null;
      for (const [id, entry] of timers) {
        if (entry.at <= end && (!best || entry.at < best.entry.at)) best = { kind: 't', id, entry };
      }
      for (const [id, entry] of intervals) {
        if (entry.at <= end && (!best || entry.at < best.entry.at)) best = { kind: 'i', id, entry };
      }
      if (!best) break;
      nowMs = best.entry.at;
      if (best.kind === 't') {
        timers.delete(best.id);
        best.entry.fn();
      } else {
        best.entry.at += best.entry.every;
        best.entry.fn();
      }
    }
    nowMs = end;
    await settle();
  };
  return {
    get now() {
      return nowMs;
    },
    set now(v) {
      nowMs = v;
    },
    timers,
    cleared,
    intervals,
    idleCallbacks,
    setTimeoutFn,
    clearTimeoutFn,
    setIntervalFn,
    clearIntervalFn,
    advance,
    settle,
  };
}

function makeFakeDoc() {
  const listeners = new Map();
  const doc = {
    hidden: false,
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, opts });
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((e) => e.fn !== fn),
      );
    },
    emit(type) {
      for (const e of listeners.get(type) ?? []) e.fn({ type });
    },
    listeners,
  };
  return doc;
}

// --- Activity tracker tests ---
{
  const clock = makeFakeClock(500);
  const doc = makeFakeDoc();
  const win = {};
  const activity = createActivityTracker({
    win,
    doc,
    perf: { now: () => clock.now },
    setTimeout: clock.setTimeoutFn,
    clearTimeout: clock.clearTimeoutFn,
  });

  const allPassiveCapture = ['keydown', 'input', 'pointerdown', 'wheel', 'scroll'].every((ev) => {
    const entry = doc.listeners.get(ev)?.[0];
    return entry && entry.opts?.capture === true && entry.opts?.passive === true;
  });
  check('activity attaches passive capture listeners', allPassiveCapture);
  check('not idle during initial 3 s window', activity.isIdle(3000) === false);

  clock.now = 4000;
  check('idle once 3 s elapsed', activity.isIdle(3000) === true);

  doc.emit('keydown');
  check('keydown records input and interaction', activity.lastInputAt() === 4000 && activity.lastInteractionAt() === 4000);
  check('keydown resets idle state', activity.isIdle(3000) === false);

  clock.now = 5500;
  doc.emit('scroll');
  check('scroll records scroll timestamp', activity.lastScrollAt() === 5500 && activity.lastInteractionAt() === 5500);

  clock.now = 6000;
  activity.markSwitch();
  check('markSwitch records switch and interaction', activity.lastSwitchAt() === 6000 && activity.lastInteractionAt() === 6000);

  // Fallback waitUntilIdle without requestIdleCallback
  clock.now = 10_000;
  let fallbackResult = null;
  activity.waitUntilIdle(3000, 1000).then((v) => {
    fallbackResult = v;
  });
  await clock.advance(20);
  check('waitUntilIdle resolves true via setTimeout fallback when idle', fallbackResult === true, fallbackResult);

  // Active user causes timeout to resolve false quickly
  activity.markInteraction();
  let busyResult = null;
  activity.waitUntilIdle(3000, 1000).then((v) => {
    busyResult = v;
  });
  await clock.advance(20);
  check('waitUntilIdle resolves false when idle window exceeds timeout', busyResult === false, busyResult);

  // requestIdleCallback respects timeRemaining() > 8
  const ricCalls = [];
  win.requestIdleCallback = (cb, opts) => {
    ricCalls.push(opts);
    clock.idleCallbacks.push(cb);
    return ricCalls.length;
  };
  clock.now = 12_000;
  let ricResult = null;
  activity.waitUntilIdle(1000, 2000).then((v) => {
    ricResult = v;
  });
  await clock.settle();
  // First callback has only 3ms remaining -> should retry
  clock.idleCallbacks.shift()({ timeRemaining: () => 3, didTimeout: false });
  await clock.settle();
  check('waitUntilIdle retries when timeRemaining <= 8', ricResult === null && ricCalls.length === 2, {
    ricResult,
    ricCalls: ricCalls.length,
  });
  // Second callback has 15ms remaining -> resolves true
  clock.idleCallbacks.shift()({ timeRemaining: () => 15, didTimeout: false });
  await clock.settle();
  check('waitUntilIdle resolves true when timeRemaining > 8', ricResult === true, ricResult);

  activity.dispose();
  const remaining = [...doc.listeners.values()].reduce((acc, list) => acc + list.length, 0);
  check('activity dispose removes all listeners', remaining === 0, remaining);
}

// --- Read-ahead tests ---
function makeReadAheadWorld(chats, { onBeforePreload, preloadImpl } = {}) {
  const clock = makeFakeClock(20_000);
  let wallNow = 1_700_000_000_000;
  const doc = makeFakeDoc();
  let idle = true;
  const preloadCalls = [];
  const plainCalls = [];
  let subscribed = false;

  const win = Object.assign(new EventTarget(), {
    opener: null,
    require(name) {
      if (name === 'ReQL') {
        return {
          fromTableDescending: (table) => ({
            take: () => ({ _rows: () => table.rows }),
            getKeyRange: (key) => ({ _rows: () => table.getByKey(key) }),
          }),
          fromTableAscending: (table) => ({
            getKeyRange: (key) => ({ _rows: () => table.getByKey(key) }),
            subscribe: () => {
              subscribed = true;
              return () => {};
            },
          }),
          toArrayAsync: async (q) => q._rows(),
          firstAsync: async (q) => q._rows()[0] ?? null,
        };
      }
      if (name === 'LSDatabaseSingleton') {
        return {
          LSDatabaseSingleton: Promise.resolve({
            tables: {
              threads: {
                index: () => ({ rows: chats }),
                rows: chats,
              },
              messages_ranges_v2__generated: {
                getByKey: () => [{ hasMoreBefore: true, isLoadingBefore: false, minTimestampMs: 100 }],
              },
              messages: {
                getByKey: () => [],
              },
              mi_act_mapping_table: {
                getByKey: () => [{}],
              },
            },
            runInTransaction: async (fn) => fn({}),
          }),
        };
      }
      if (name === 'LSMessagingThreadTypeUtil') {
        return {
          isMessengerOrE2EEInbox: () => true,
          isOpenOrArmadilloFnFThread: () => true,
          isArmadilloSecure: (t) => t === 15,
        };
      }
      if (name === 'LSFactory') return () => ({});
      if (name === 'LSIntEnum') return { ofNumber: (n) => n };
      if (name === 'LSIssueMessagesRangeQueryStoredProcedure') {
        return (_store, args) => {
          plainCalls.push(String(args.threadKey));
        };
      }
      if (name === 'MAWPreloadSecureMessages') {
        return {
          preloadSecureMessages: async (_db, threadKey) => {
            const id = String(threadKey);
            preloadCalls.push(id);
            onBeforePreload?.(id);
            if (preloadImpl) return preloadImpl(id);
          },
        };
      }
      return {};
    },
  });

  const rt = {
    win,
    doc,
    nav: { onLine: true },
    loc: { pathname: '/messages/' },
    perf: { now: () => clock.now },
    setTimeout: clock.setTimeoutFn,
    clearTimeout: clock.clearTimeoutFn,
    setInterval: clock.setIntervalFn,
    clearInterval: clock.clearIntervalFn,
    loadModules: async () => {},
    pause: (ms) => new Promise((resolve) => clock.setTimeoutFn(resolve, ms)),
    within: (promise, ms) =>
      new Promise((resolve, reject) => {
        let settled = false;
        const timer = clock.setTimeoutFn(() => {
          if (settled) return;
          settled = true;
          resolve(null);
        }, ms);
        promise.then(
          (value) => {
            if (settled) return;
            settled = true;
            clock.clearTimeoutFn(timer);
            resolve(value);
          },
          (err) => {
            if (settled) return;
            settled = true;
            clock.clearTimeoutFn(timer);
            reject(err);
          },
        );
      }),
  };

  const activity = {
    isIdle: () => idle,
    waitUntilIdle: async () => idle,
  };

  const handle = installReadAhead(rt, { warmChats: true }, {
    activity,
    onChatsPage: () => true,
    now: () => wallNow,
  });

  return {
    clock,
    doc,
    win,
    handle,
    preloadCalls,
    plainCalls,
    setIdle: (v) => {
      idle = v;
    },
    advanceWall: (ms) => {
      wallNow += ms;
    },
    get subscribed() {
      return subscribed;
    },
  };
}

// 1. No boot polling interval before onListReady; boot warm delay is 15_000 ms
{
  const w = makeReadAheadWorld([
    { threadKey: 101n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 1000n },
  ]);
  check('no boot poll interval before onListReady', w.clock.intervals.size === 0, w.clock.intervals.size);

  w.handle.onListReady();
  w.handle.onListReady(); // duplicate call must be a no-op
  await w.clock.advance(8_500);
  check('does not warm at 8.5 s (delay raised to 15 s)', w.preloadCalls.length === 0, w.preloadCalls);
  await w.clock.advance(6_400);
  check('does not warm just before 15 s', w.preloadCalls.length === 0, w.preloadCalls);
  await w.clock.advance(500);
  check('warms at 15 s once idle', w.preloadCalls.length === 1 && w.preloadCalls[0] === '101', w.preloadCalls);
  check('subscribes to threads after onListReady', w.subscribed === true);
}

// 2. Hidden tab and non-idle state defer warming; mid-loop interruption bails and reschedules in 5 s
{
  let w;
  w = makeReadAheadWorld(
    [
      { threadKey: 201n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 1000n },
      { threadKey: 202n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 900n },
    ],
    {
      onBeforePreload(id) {
        if (id === '201') w.setIdle(false);
      },
    },
  );
  w.doc.hidden = true;
  w.handle.onListReady();
  await w.clock.advance(16_000);
  check('hidden tab skips warming without looping timers', w.preloadCalls.length === 0 && w.clock.timers.size === 0, {
    preloadCalls: w.preloadCalls,
    timers: w.clock.timers.size,
  });

  w.doc.hidden = false;
  w.doc.emit('visibilitychange');
  await w.clock.advance(5_000);
  check('warms chat 201 and bails before chat 202 when user becomes active mid-loop', w.preloadCalls.join(',') === '201', w.preloadCalls);

  w.setIdle(true);
  await w.clock.advance(5_500);
  check('reschedules after mid-loop bail and warms chat 202 once idle', w.preloadCalls.includes('202'), w.preloadCalls);
}

// 3. warmSecureChat cooldown skips unchanged thread within 10 min, re-warms on activity change or after 10 min
{
  const chat = {
    threadKey: 301n,
    folderName: 'inbox',
    threadType: 15,
    authorityLevel: 80n,
    lastActivityTimestampMs: 5000n,
  };
  const w = makeReadAheadWorld([chat]);
  w.handle.onListReady();
  await w.clock.advance(15_500);
  check('secure chat warmed initially', w.preloadCalls.length === 1, w.preloadCalls);

  // Trigger another warm 2 min later with unchanged lastActivityTimestampMs
  w.advanceWall(2 * 60 * 1000);
  w.win.dispatchEvent(new Event('blur'));
  await w.clock.advance(2_500);
  check('unchanged secure chat skipped within 10 min cooldown', w.preloadCalls.length === 1, w.preloadCalls);

  // Activity timestamp changes -> re-warms immediately on next pass
  chat.lastActivityTimestampMs = 6000n;
  w.advanceWall(30 * 1000);
  w.win.dispatchEvent(new Event('blur'));
  await w.clock.advance(2_500);
  check('secure chat re-warms when lastActivityTimestampMs changes', w.preloadCalls.length === 2, w.preloadCalls);

  // 11 min later with unchanged activity -> cooldown expired, re-warms again
  w.advanceWall(11 * 60 * 1000);
  w.win.dispatchEvent(new Event('blur'));
  await w.clock.advance(2_500);
  check('secure chat re-warms after 10 min cooldown', w.preloadCalls.length === 3, w.preloadCalls);
}

// 4. warmSecureChat clears 15 s timeout on early resolve/reject and settles cleanly at 15 s
{
  // 4a. Early resolve clears the 15 s timer immediately
  const wResolve = makeReadAheadWorld([
    { threadKey: 401n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 1000n },
  ]);
  const clearedBefore = wResolve.clock.cleared.length;
  wResolve.handle.onListReady();
  await wResolve.clock.advance(15_250);
  const lingering15sResolve = [...wResolve.clock.timers.values()].filter((t) => t.ms === 15_000).length;
  check(
    'warmSecureChat clears 15 s timer immediately on resolve',
    wResolve.preloadCalls.length === 1 && lingering15sResolve === 0 && wResolve.clock.cleared.length === clearedBefore + 1,
    { preloadCalls: wResolve.preloadCalls, lingering15sResolve, clearedDelta: wResolve.clock.cleared.length - clearedBefore },
  );

  // 4b. Early reject clears the 15 s timer immediately
  const wReject = makeReadAheadWorld(
    [{ threadKey: 402n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 1000n }],
    { preloadImpl: () => Promise.reject(new Error('preload boom')) },
  );
  const clearedBeforeReject = wReject.clock.cleared.length;
  wReject.handle.onListReady();
  await wReject.clock.advance(15_100);
  const lingering15sReject = [...wReject.clock.timers.values()].filter((t) => t.ms === 15_000).length;
  check(
    'warmSecureChat clears 15 s timer immediately on reject',
    wReject.preloadCalls.length === 1 && lingering15sReject === 0 && wReject.clock.cleared.length === clearedBeforeReject + 1,
    { preloadCalls: wReject.preloadCalls, lingering15sReject, clearedDelta: wReject.clock.cleared.length - clearedBeforeReject },
  );

  // 4c. Hanging preload times out cleanly at 15 s with zero unhandled rejections on late settle
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  let rejectLate;
  const wHang = makeReadAheadWorld(
    [
      { threadKey: 403n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 1000n },
      { threadKey: 404n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 900n },
    ],
    {
      preloadImpl: (id) =>
        id === '403'
          ? new Promise((_res, rej) => {
              rejectLate = rej;
            })
          : Promise.resolve(),
    },
  );
  try {
    wHang.handle.onListReady();
    await wHang.clock.advance(15_000);
    // Still waiting on 403 at t=15_000
    await wHang.clock.advance(14_500);
    check('hanging preload has not timed out before 15 s', wHang.preloadCalls.join(',') === '403', wHang.preloadCalls);
    await wHang.clock.advance(1_000);
    check(
      'hanging preload settles at 15 s and proceeds to next chat',
      wHang.preloadCalls.join(',') === '403,404',
      wHang.preloadCalls,
    );
    rejectLate(new Error('late preload error'));
    await new Promise((r) => setTimeout(r, 20));
    check('late rejection after 15 s timeout causes zero unhandledRejection', unhandled.length === 0, unhandled);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
