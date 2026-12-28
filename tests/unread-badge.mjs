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
let moCreated = 0;
let moDisconnectCalls = 0;
let lastMO = null;
globalThis.MutationObserver = class FakeMO {
  constructor(cb) {
    this.cb = cb;
    moCreated += 1;
    lastMO = this;
  }
  observe(target, opts) {
    moObserveCalls.push({ target, opts });
  }
  disconnect() {
    moDisconnectCalls += 1;
  }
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

  // Hidden in tray: badge still updates on new unread messages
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
    'ReQL updates badge while hidden in tray',
    queryCount === 3 && invoked.at(-1)?.args?.count === 4,
    { queryCount, count: invoked.at(-1)?.args?.count },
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
    },
  );
  fbUserReady('100', 'Test');
  await fbClock.advance(2_100);
  check(
    'fallback observer omits attributes: true',
    moObserveCalls.length === 1 && moObserveCalls[0].opts.attributes === undefined && fbUnreadCalls === 1,
    { opts: moObserveCalls[0]?.opts, fbUnreadCalls },
  );

  // 3. ReQL subscribe() throw keeps fallback polling & observer active, then recovers on retry
  moObserveCalls = [];
  moDisconnectCalls = 0;
  lastMO = null;
  const retryClock = makeFakeClock(20_000);
  const retryInvoked = [];
  const retryAttrs = new Map();
  let retryUserReady = null;
  let retrySubAttempts = 0;
  let retrySubscriber = null;
  let retryDomUnread = 1;
  let retryReqlUnread = 3;
  let retryQueryCount = 0;
  const retryGrid = { closest: () => retryGrid };
  const retryAnchor = { closest: () => retryGrid };

  installUnreadBadge(
    {
      win: {
        require(name) {
          if (name === 'ReQL') {
            return {
              fromTableDescending: () => ({ take: () => ({}) }),
              fromTableAscending: () => ({
                subscribe: (cb) => {
                  retrySubAttempts += 1;
                  if (retrySubAttempts === 1) throw new Error('subscribe failed');
                  retrySubscriber = cb;
                  return () => {};
                },
              }),
              toArrayAsync: async () => {
                retryQueryCount += 1;
                return [
                  {
                    threadKey: 10n,
                    folderName: 'inbox',
                    threadType: 1,
                    isHidden: false,
                    isUnread: true,
                    muteExpireTimeMs: 0n,
                  },
                ].concat(
                  Array.from({ length: Math.max(0, retryReqlUnread - 1) }, (_, i) => ({
                    threadKey: BigInt(11 + i),
                    folderName: 'inbox',
                    threadType: 1,
                    isHidden: false,
                    isUnread: true,
                    muteExpireTimeMs: 0n,
                  })),
                );
              },
            };
          }
          if (name === 'LSDatabaseSingleton') {
            return { LSDatabaseSingleton: Promise.resolve({ tables: { threads: { index: () => ({}) } } }) };
          }
          if (name === 'MWPIsThreadUnread') return { isThreadUnreadForViewer: (c) => Boolean(c.isUnread) };
          if (name === 'LSMessagingThreadTypeUtil') {
            return {
              isMessengerOrE2EEInbox: () => true,
              isOpenOrArmadilloFnFThread: () => true,
              isArmadilloSecure: () => false,
            };
          }
          return {};
        },
      },
      doc: {
        hidden: false,
        documentElement: {
          setAttribute: (k, v) => retryAttrs.set(k, v),
          removeAttribute: (k) => retryAttrs.delete(k),
        },
        hasFocus: () => true,
        addEventListener() {},
        querySelector: () => retryAnchor,
        querySelectorAll: () => [],
      },
      perf: { now: () => retryClock.now },
      setTimeout: retryClock.setTimeoutFn,
      clearTimeout: retryClock.clearTimeoutFn,
      setInterval: retryClock.setIntervalFn,
      clearInterval: retryClock.clearIntervalFn,
      loadModules: async () => {},
      onCurrentUserReady: (cb) => {
        retryUserReady = cb;
        return () => {};
      },
      serverNow: () => serverNowMs,
      invoke: async (cmd, args) => {
        retryInvoked.push({ cmd, args });
      },
    },
    {
      activity: { isIdle: () => true },
      onChatsPage: () => true,
      getLastScrollAt: () => 0,
      unreadChats: async () => Array.from({ length: retryDomUnread }, () => ({})),
    },
  );

  retryUserReady('100', 'Test');
  await retryClock.advance(2_100);
  check(
    'subscribe() throw keeps fallback poll and observer active',
    retrySubAttempts === 1 &&
      retryClock.intervals.size === 1 &&
      moObserveCalls.length === 1 &&
      retryInvoked.at(-1)?.args?.count === 1 &&
      retryAttrs.get('data-fmess-unread') === '1',
    {
      retrySubAttempts,
      intervals: retryClock.intervals.size,
      observers: moObserveCalls.length,
      invoked: retryInvoked,
      attr: retryAttrs.get('data-fmess-unread'),
    },
  );

  // Trigger a DOM mutation while still in fallback mode
  const retryMO = lastMO;
  retryDomUnread = 2;
  retryMO.cb();
  await retryClock.advance(2_100);
  check(
    'fallback observer still updates unread count after subscribe() throw',
    retryInvoked.at(-1)?.args?.count === 2 && retryAttrs.get('data-fmess-unread') === '2',
    { invoked: retryInvoked, attr: retryAttrs.get('data-fmess-unread') },
  );

  // Advance past the 15s retry window so ReQL retries and recovers
  const disconnectsBeforeRecovery = moDisconnectCalls;
  await retryClock.advance(14_000);
  check(
    'ReQL recovers after earlier subscribe() throw and clears fallback',
    retrySubAttempts === 2 &&
      retryClock.intervals.size === 0 &&
      moDisconnectCalls > disconnectsBeforeRecovery &&
      retryQueryCount === 1 &&
      retryInvoked.at(-1)?.args?.count === 3,
    {
      retrySubAttempts,
      intervals: retryClock.intervals.size,
      disconnectsBeforeRecovery,
      moDisconnectCalls,
      retryQueryCount,
      invoked: retryInvoked,
    },
  );

  retryReqlUnread = 5;
  retrySubscriber();
  await retryClock.advance(1_200);
  check(
    'recovered ReQL subscription handles subsequent updates',
    retryQueryCount === 2 && retryInvoked.at(-1)?.args?.count === 5,
    { retryQueryCount, invoked: retryInvoked },
  );

  // 4. Invalid subscribe() return values (undefined / rejected promise) leave fallback active
  for (const [label, makeReturn] of [
    ['undefined', () => undefined],
    ['rejected promise', () => Promise.reject(new Error('async subscribe failure'))],
  ]) {
    const invClock = makeFakeClock(20_000);
    const invInvoked = [];
    let invUserReady = null;
    installUnreadBadge(
      {
        win: {
          require(name) {
            if (name === 'ReQL') {
              return {
                fromTableDescending: () => ({ take: () => ({}) }),
                fromTableAscending: () => ({ subscribe: makeReturn }),
                toArrayAsync: async () => [],
              };
            }
            if (name === 'LSDatabaseSingleton') {
              return { LSDatabaseSingleton: Promise.resolve({ tables: { threads: { index: () => ({}) } } }) };
            }
            if (name === 'MWPIsThreadUnread') return { isThreadUnreadForViewer: () => false };
            if (name === 'LSMessagingThreadTypeUtil') {
              return {
                isMessengerOrE2EEInbox: () => true,
                isOpenOrArmadilloFnFThread: () => true,
                isArmadilloSecure: () => false,
              };
            }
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
        perf: { now: () => invClock.now },
        setTimeout: invClock.setTimeoutFn,
        clearTimeout: invClock.clearTimeoutFn,
        setInterval: invClock.setIntervalFn,
        clearInterval: invClock.clearIntervalFn,
        loadModules: async () => {},
        onCurrentUserReady: (cb) => {
          invUserReady = cb;
          return () => {};
        },
        serverNow: () => serverNowMs,
        invoke: async (cmd, args) => {
          invInvoked.push({ cmd, args });
        },
      },
      {
        activity: { isIdle: () => true },
        onChatsPage: () => true,
        getLastScrollAt: () => 0,
        unreadChats: async () => [{}],
      },
    );
    invUserReady('100', 'Test');
    await invClock.advance(2_100);
    check(
      `invalid subscribe() handle (${label}) keeps fallback active`,
      invClock.intervals.size === 1 && invInvoked.at(-1)?.args?.count === 1,
      { intervals: invClock.intervals.size, invInvoked },
    );
  }

  // 5. Object-form unsubscribe handle ({ unsubscribe }) is accepted
  const objClock = makeFakeClock(20_000);
  let objUserReady = null;
  const objInvoked = [];
  installUnreadBadge(
    {
      win: {
        require(name) {
          if (name === 'ReQL') {
            return {
              fromTableDescending: () => ({ take: () => ({}) }),
              fromTableAscending: () => ({ subscribe: () => ({ unsubscribe() {} }) }),
              toArrayAsync: async () => [
                {
                  threadKey: 20n,
                  folderName: 'inbox',
                  threadType: 1,
                  isHidden: false,
                  isUnread: true,
                  muteExpireTimeMs: 0n,
                },
              ],
            };
          }
          if (name === 'LSDatabaseSingleton') {
            return { LSDatabaseSingleton: Promise.resolve({ tables: { threads: { index: () => ({}) } } }) };
          }
          if (name === 'MWPIsThreadUnread') return { isThreadUnreadForViewer: (c) => Boolean(c.isUnread) };
          if (name === 'LSMessagingThreadTypeUtil') {
            return {
              isMessengerOrE2EEInbox: () => true,
              isOpenOrArmadilloFnFThread: () => true,
              isArmadilloSecure: () => false,
            };
          }
          return {};
        },
      },
      doc: {
        hidden: false,
        documentElement: { setAttribute() {}, removeAttribute() {} },
        hasFocus: () => true,
        addEventListener() {},
        querySelector: () => null,
      },
      perf: { now: () => objClock.now },
      setTimeout: objClock.setTimeoutFn,
      clearTimeout: objClock.clearTimeoutFn,
      setInterval: objClock.setIntervalFn,
      clearInterval: objClock.clearIntervalFn,
      loadModules: async () => {},
      onCurrentUserReady: (cb) => {
        objUserReady = cb;
        return () => {};
      },
      serverNow: () => serverNowMs,
      invoke: async (cmd, args) => {
        objInvoked.push({ cmd, args });
      },
    },
    {
      activity: { isIdle: () => true },
      onChatsPage: () => true,
      getLastScrollAt: () => 0,
      unreadChats: async () => {
        throw new Error('DOM fallback must not run for { unsubscribe } handle');
      },
    },
  );
  objUserReady('100', 'Test');
  await objClock.advance(100);
  check(
    'object unsubscribe handle clears fallback and updates badge',
    objClock.intervals.size === 0 && objInvoked.at(-1)?.args?.count === 1,
    { intervals: objClock.intervals.size, objInvoked },
  );

  // 6. Popup windows (opener or __fmessIsPopup) do not poll, subscribe, or invoke set_unread_count
  for (const [label, popupFlags] of [
    ['win.opener', { opener: {} }],
    ['__fmessIsPopup without opener', { opener: null, __fmessIsPopup: true }],
  ]) {
    moCreated = 0;
    moObserveCalls = [];
    const popClock = makeFakeClock(20_000);
    const popInvoked = [];
    const popAttrs = new Map();
    let popLoadCalls = 0;
    let popSubCalls = 0;
    let popUserReadyCalls = 0;
    let popUserReady = null;
    installUnreadBadge(
      {
        win: {
          ...popupFlags,
          require(name) {
            if (name === 'ReQL') {
              return {
                fromTableDescending: () => ({ take: () => ({}) }),
                fromTableAscending: () => ({
                  subscribe: () => {
                    popSubCalls += 1;
                    return () => {};
                  },
                }),
                toArrayAsync: async () => [],
              };
            }
            if (name === 'LSDatabaseSingleton') {
              return { LSDatabaseSingleton: Promise.resolve({ tables: { threads: { index: () => ({}) } } }) };
            }
            return {};
          },
        },
        doc: {
          hidden: false,
          documentElement: {
            setAttribute: (k, v) => popAttrs.set(k, v),
            removeAttribute: (k) => popAttrs.delete(k),
          },
          hasFocus: () => true,
          addEventListener() {},
          querySelector: () => fakeAnchor,
          querySelectorAll: () => [],
        },
        perf: { now: () => popClock.now },
        setTimeout: popClock.setTimeoutFn,
        clearTimeout: popClock.clearTimeoutFn,
        setInterval: popClock.setIntervalFn,
        clearInterval: popClock.clearIntervalFn,
        loadModules: async () => {
          popLoadCalls += 1;
        },
        onCurrentUserReady: (cb) => {
          popUserReadyCalls += 1;
          popUserReady = cb;
          return () => {};
        },
        serverNow: () => serverNowMs,
        invoke: async (cmd, args) => {
          popInvoked.push({ cmd, args });
        },
      },
      {
        activity: { isIdle: () => true },
        onChatsPage: () => true,
        getLastScrollAt: () => 0,
        unreadChats: async () => [{}],
      },
    );
    if (popUserReady) popUserReady('100', 'Test');
    await popClock.advance(20_000);
    check(
      `popup guard (${label}) skips polling, ReQL subscribe, and set_unread_count`,
      popClock.intervals.size === 0 &&
        popUserReadyCalls === 0 &&
        popLoadCalls === 0 &&
        popSubCalls === 0 &&
        popInvoked.length === 0 &&
        moCreated === 0 &&
        moObserveCalls.length === 0 &&
        popAttrs.size === 0,
      {
        intervals: popClock.intervals.size,
        popUserReadyCalls,
        popLoadCalls,
        popSubCalls,
        popInvoked,
        moCreated,
        observers: moObserveCalls.length,
        attrs: popAttrs.size,
      },
    );
  }
} finally {
  globalThis.MutationObserver = origMO;
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
