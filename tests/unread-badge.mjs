// Tests features/unread-badge.ts ReQL primary path (single batched query,
// inbox/hidden/mute filtering, idle/hidden deferral, zero DOM observer) and
// DOM fallback behavior when LS thread type helpers are absent.
// `node tests/unread-badge.mjs`
import { installUnreadBadge } from '../src-tauri/src/inject/features/unread-badge.ts';

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

function makeFakeClock(startNow = 20_000) {
  let nowMs = startNow;
  let nextId = 1;
  const timers = new Map();
  const intervals = new Map();

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: nowMs + Math.max(0, ms), fn });
    return id;
  };
  const clearTimeoutFn = (id) => timers.delete(id);
  const setIntervalFn = (fn, ms = 0) => {
    const id = nextId++;
    intervals.set(id, { at: nowMs + Math.max(1, ms), every: Math.max(1, ms), fn });
    return id;
  };
  const clearIntervalFn = (id) => intervals.delete(id);
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  const advance = async (ms) => {
    const end = nowMs + ms;
    for (;;) {
      await settle();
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
    timers,
    intervals,
    setTimeoutFn,
    clearTimeoutFn,
    setIntervalFn,
    clearIntervalFn,
    advance,
    settle,
  };
}

const origMO = globalThis.MutationObserver;
let moObserveCalls = [];
globalThis.MutationObserver = class FakeMO {
  constructor(cb) {
    this.cb = cb;
  }
  observe(target, opts) {
    moObserveCalls.push({ target, opts });
  }
  disconnect() {}
};

try {
  // 1. Primary ReQL path
  moObserveCalls = [];
  const clock = makeFakeClock(20_000);
  const invoked = [];
  const attrs = new Map();
  let queryCount = 0;
  let takeArgs = [];
  let subscriber = null;
  let idle = true;
  let userReady = null;
  const serverNowMs = 1_700_000_000_000;

  const threadsRows = [
    { threadKey: 1n, folderName: 'inbox', threadType: 1, isHidden: false, isUnread: true, muteExpireTimeMs: 0n },
    { threadKey: 2n, folderName: 'inbox', threadType: 1, isHidden: false, isUnread: true, muteExpireTimeMs: -1n }, // muted forever
    { threadKey: 3n, folderName: 'inbox', threadType: 1, isHidden: false, isUnread: true, muteExpireTimeMs: BigInt(serverNowMs + 60_000) }, // muted future
    { threadKey: 4n, folderName: 'inbox', threadType: 1, isHidden: true, isUnread: true, muteExpireTimeMs: 0n }, // hidden plain
    { threadKey: 5n, folderName: 'inbox', threadType: 15, isHidden: true, isUnread: true, muteExpireTimeMs: 0n }, // hidden E2EE (counted)
    { threadKey: 6n, folderName: 'spam', threadType: 1, isHidden: false, isUnread: true, muteExpireTimeMs: 0n }, // non-inbox
    { threadKey: 7n, folderName: 'inbox', threadType: 1, isHidden: false, isUnread: false, muteExpireTimeMs: 0n }, // read
  ];

  let focused = true;
  let notifyCalls = 0;
  const doc = {
    hidden: false,
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    },
    hasFocus: () => focused,
    addEventListener() {},
    querySelector: () => null,
  };

  const win = {
    require(name) {
      if (name === 'ReQL') {
        return {
          fromTableDescending: () => ({
            take: (n) => {
              takeArgs.push(n);
              return { _rows: () => threadsRows };
            },
          }),
          fromTableAscending: () => ({
            subscribe: (cb) => {
              subscriber = cb;
              return () => {};
            },
          }),
          toArrayAsync: async (q) => {
            queryCount += 1;
            return q._rows();
          },
        };
      }
      if (name === 'LSDatabaseSingleton') {
        return {
          LSDatabaseSingleton: Promise.resolve({
            tables: { threads: { index: () => ({}) } },
          }),
        };
      }
      if (name === 'MWPIsThreadUnread') {
        return { isThreadUnreadForViewer: (c) => Boolean(c.isUnread) };
      }
      if (name === 'LSMessagingThreadTypeUtil') {
        return {
          isMessengerOrE2EEInbox: (folder) => folder === 'inbox',
          isOpenOrArmadilloFnFThread: () => true,
          isArmadilloSecure: (t) => t === 15,
        };
      }
      return {};
    },
  };

  installUnreadBadge(
    {
      win,
      doc,
      perf: { now: () => clock.now },
      setTimeout: clock.setTimeoutFn,
      clearTimeout: clock.clearTimeoutFn,
      setInterval: clock.setIntervalFn,
      clearInterval: clock.clearIntervalFn,
      loadModules: async () => {},
      onCurrentUserReady: (cb) => {
        userReady = cb;
        return () => {};
      },
      serverNow: () => serverNowMs,
      invoke: async (cmd, args) => {
        invoked.push({ cmd, args });
      },
    },
    {
      activity: { isIdle: () => idle },
      onChatsPage: () => true,
      getLastScrollAt: () => 0,
      unreadChats: async () => {
        throw new Error('DOM fallback must not run on ReQL path');
      },
      notifyNewestChat: async () => {
        notifyCalls += 1;
      },
    },
  );

  userReady('100', 'Test');
  await clock.advance(100);
  check('ReQL primary path counts unread non-muted inbox + hidden E2EE threads', invoked.at(-1)?.args?.count === 2, invoked);
  check('ReQL uses single batched take(100) query', queryCount === 1 && takeArgs[0] === 100, { queryCount, takeArgs });
  check('ReQL clears DOM fallback interval and uses zero MutationObservers', clock.intervals.size === 0 && moObserveCalls.length === 0, {
    intervals: clock.intervals.size,
    observers: moObserveCalls.length,
  });

  // Burst of thread changes debounces to 1 query and defers while active
  idle = false;
  threadsRows[6].isUnread = true;
  subscriber();
  subscriber();
  subscriber();
  await clock.advance(1_200);
  check('ReQL defers query while user is active', queryCount === 1, queryCount);

  idle = true;
  await clock.advance(1_600);
  check('ReQL runs single debounced query after becoming idle', queryCount === 2 && invoked.at(-1)?.args?.count === 3, {
    queryCount,
    invoked,
  });

  // Hidden in tray: badge and fallback notification still fire on new unread messages
  doc.hidden = true;
  focused = false;
  threadsRows.push({
    threadKey: 8n,
    folderName: 'inbox',
    threadType: 1,
    isHidden: false,
    isUnread: true,
    muteExpireTimeMs: 0n,
  });
  subscriber();
  await clock.advance(3_000);
  check(
    'ReQL updates badge and fires fallback notification while hidden in tray',
    queryCount === 3 && invoked.at(-1)?.args?.count === 4 && notifyCalls === 1,
    { queryCount, count: invoked.at(-1)?.args?.count, notifyCalls },
  );

  // 2. Fallback path drops attributes: true when ReQL helpers are missing
  moObserveCalls = [];
  const fbClock = makeFakeClock(20_000);
  let fbUserReady = null;
  let fbUnreadCalls = 0;
  const fakeGrid = { closest: () => fakeGrid };
  const fakeAnchor = { closest: () => fakeGrid };
  installUnreadBadge(
    {
      win: {
        require(name) {
          if (name === 'ReQL') {
            return {
              fromTableDescending: () => ({ take: () => ({}) }),
              fromTableAscending: () => ({ subscribe: () => () => {} }),
              toArrayAsync: async () => [],
            };
          }
          if (name === 'LSDatabaseSingleton') {
            return { LSDatabaseSingleton: Promise.resolve({ tables: { threads: { index: () => ({}) } } }) };
          }
          if (name === 'MWPIsThreadUnread') return { isThreadUnreadForViewer: () => false };
          if (name === 'LSMessagingThreadTypeUtil') return { isGroup: () => false }; // missing inbox helpers
          return {};
        },
      },
      doc: {
        hidden: false,
        documentElement: { setAttribute() {}, removeAttribute() {} },
        hasFocus: () => true,
        addEventListener() {},
        querySelector: () => fakeAnchor,
        querySelectorAll: () => [],
      },
      perf: { now: () => fbClock.now },
      setTimeout: fbClock.setTimeoutFn,
      clearTimeout: fbClock.clearTimeoutFn,
      setInterval: fbClock.setIntervalFn,
      clearInterval: fbClock.clearIntervalFn,
      loadModules: async () => {},
      onCurrentUserReady: (cb) => {
        fbUserReady = cb;
        return () => {};
      },
      serverNow: () => serverNowMs,
      invoke: async () => {},
    },
    {
      activity: { isIdle: () => true },
      onChatsPage: () => true,
      getLastScrollAt: () => 0,
      unreadChats: async () => {
        fbUnreadCalls += 1;
        return [];
      },
      notifyNewestChat: async () => {
        notifyCalls += 1;
      },
    },
  );
  fbUserReady('100', 'Test');
  await fbClock.advance(2_100);
  check(
    'fallback observer omits attributes: true',
    moObserveCalls.length === 1 && moObserveCalls[0].opts.attributes === undefined && fbUnreadCalls === 1,
    { opts: moObserveCalls[0]?.opts, fbUnreadCalls },
  );
} finally {
  globalThis.MutationObserver = origMO;
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
