// Tests intent-based hover/focus/pointerdown pre-warming and optimistic
// data-fmess-switching row highlight in features/read-ahead.ts.
// `node tests/read-ahead-intent.mjs`
import { installReadAhead } from '../src-tauri/src/inject/features/read-ahead.ts';
import { int64 } from '../src-tauri/src/inject/runtime.ts';

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

function makeFakeClock(startNow = 10_000) {
  let nowMs = startNow;
  let nextId = 1;
  const timers = new Map();
  const intervals = new Map();

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: nowMs + Math.max(0, ms), fn });
    return id;
  };
  const clearTimeoutFn = (id) => {
    timers.delete(id);
  };
  const setIntervalFn = (fn, ms = 0) => {
    const id = nextId++;
    intervals.set(id, { at: nowMs + Math.max(1, ms), every: Math.max(1, ms), fn });
    return id;
  };
  const clearIntervalFn = (id) => {
    intervals.delete(id);
  };
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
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
    set now(v) {
      nowMs = v;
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

function makeFakeLink(href) {
  const attrs = new Map([['href', href]]);
  const child = {
    closest(sel) {
      return sel === '[data-fmess-list] a[href*="/t/"]' ? link : null;
    },
  };
  const link = {
    href,
    child,
    attrs,
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    closest(sel) {
      return sel === '[data-fmess-list] a[href*="/t/"]' ? link : null;
    },
    contains(node) {
      return node === link || node === child;
    },
  };
  return link;
}

function makeIntentWorld(chats, { cachedMessageCount = 0, rangeOverride, onPreload } = {}) {
  const clock = makeFakeClock(10_000);
  let wallNow = 1_700_000_000_000;
  let lastScrollAt = 0;
  let onLine = true;
  const loc = { pathname: '/messages/t/999/' };
  const preloadCalls = [];
  const plainCalls = [];
  const styles = [];
  const listeners = new Map();

  const doc = {
    hidden: false,
    head: {
      appendChild(el) {
        styles.push(el);
      },
    },
    documentElement: {
      appendChild(el) {
        styles.push(el);
      },
    },
    getElementById(id) {
      return styles.find((s) => s.id === id) ?? null;
    },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), id: '', textContent: '' };
    },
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
    emit(type, event = {}) {
      for (const e of listeners.get(type) ?? []) e.fn({ type, ...event });
    },
    listeners,
  };

  const chatById = new Map(chats.map((c) => [String(int64(c.threadKey)), c]));
  const history = {
    pushState(_state, _title, url) {
      if (typeof url === 'string') loc.pathname = url;
    },
    replaceState(_state, _title, url) {
      if (typeof url === 'string') loc.pathname = url;
    },
  };

  const win = Object.assign(new EventTarget(), {
    opener: null,
    history,
    require(name) {
      if (name === 'ReQL') {
        return {
          fromTableDescending: (table) => ({
            take: (n) => ({ _rows: () => (table.rows ?? []).slice(0, n) }),
            getKeyRange: (key) => ({
              _rows: () => table.getByKey(key),
              take: (n) => ({ _rows: () => table.getByKey(key).slice(0, n) }),
            }),
          }),
          fromTableAscending: (table) => ({
            getKeyRange: (key) => ({ _rows: () => table.getByKey(key) }),
            subscribe: () => () => {},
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
                getByKey: (key) => {
                  const hit = chatById.get(String(int64(key)));
                  return hit ? [hit] : [];
                },
              },
              messages_ranges_v2__generated: {
                getByKey: (key) => {
                  const id = String(int64(key));
                  const r = rangeOverride?.(id) ?? { hasMoreBefore: true, isLoadingBefore: false, minTimestampMs: 100 };
                  return r ? [r] : [];
                },
              },
              messages: {
                getByKey: () =>
                  Array.from({ length: cachedMessageCount }, (_, i) => ({
                    timestampMs: 200 + i,
                    isCollapsed: false,
                    messageRenderingType: 0n,
                  })),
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
          plainCalls.push(String(int64(args.threadKey)));
        };
      }
      if (name === 'MAWPreloadSecureMessages') {
        return {
          preloadSecureMessages: async (_db, threadKey, count, authorityLevel) => {
            const id = String(int64(threadKey));
            preloadCalls.push({ id, count, authorityLevel });
            if (onPreload) await onPreload(id);
          },
        };
      }
      return {};
    },
  });

  const rt = {
    win,
    doc,
    nav: {
      get onLine() {
        return onLine;
      },
    },
    loc,
    perf: { now: () => clock.now },
    setTimeout: clock.setTimeoutFn,
    clearTimeout: clock.clearTimeoutFn,
    setInterval: clock.setIntervalFn,
    clearInterval: clock.clearIntervalFn,
    withRoot: (fn) => fn(doc.documentElement),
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
    isIdle: () => true,
    waitUntilIdle: async () => true,
    lastScrollAt: () => lastScrollAt,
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
    loc,
    history,
    handle,
    styles,
    preloadCalls,
    plainCalls,
    setLastScrollAt: (ts) => {
      lastScrollAt = ts;
    },
    setOnLine: (v) => {
      onLine = v;
    },
    advanceWall: (ms) => {
      wallNow += ms;
    },
  };
}

// 1. pointerover debounces 90 ms and cancels on pointerout (fast sweep = 0 preloads)
{
  const w = makeIntentWorld([
    { threadKey: 1001n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n },
    { threadKey: 1002n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n },
  ]);
  const link1 = makeFakeLink('/messages/e2ee/t/1001/');
  const link2 = makeFakeLink('/messages/e2ee/t/1002/');

  // Fast sweep across link1 (50 ms) -> cancelled by pointerout
  w.doc.emit('pointerover', { target: link1.child, relatedTarget: null });
  await w.clock.advance(50);
  w.doc.emit('pointerout', { target: link1.child, relatedTarget: link2 });
  await w.clock.advance(100);
  check('fast pointer sweep cancels hover preload', w.preloadCalls.length === 0, w.preloadCalls);

  // Dwell >= 90 ms on link2 (including internal child move) -> fires once with 25 messages
  w.doc.emit('pointerover', { target: link2, relatedTarget: null });
  await w.clock.advance(40);
  w.doc.emit('pointerout', { target: link2, relatedTarget: link2.child });
  w.doc.emit('pointerover', { target: link2.child, relatedTarget: link2 });
  await w.clock.advance(40);
  check('hover does not fire before 90 ms', w.preloadCalls.length === 0, w.preloadCalls);
  await w.clock.advance(15);
  check(
    'hover fires at 90 ms with 25 secure messages',
    w.preloadCalls.length === 1 && w.preloadCalls[0].id === '1002' && w.preloadCalls[0].count === 25,
    w.preloadCalls,
  );
}

// 2. focusin debounces 50 ms and cancels on focusout
{
  const w = makeIntentWorld([
    { threadKey: 2001n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n },
  ]);
  const link = makeFakeLink('/messages/e2ee/t/2001/');

  w.doc.emit('focusin', { target: link });
  await w.clock.advance(30);
  w.doc.emit('focusout', { target: link });
  await w.clock.advance(50);
  check('focusout before 50 ms cancels focus preload', w.preloadCalls.length === 0, w.preloadCalls);

  w.doc.emit('focusin', { target: link });
  await w.clock.advance(45);
  check('focusin does not fire before 50 ms', w.preloadCalls.length === 0, w.preloadCalls);
  await w.clock.advance(10);
  check('focusin fires at 50 ms', w.preloadCalls.length === 1 && w.preloadCalls[0].id === '2001', w.preloadCalls);
}

// 3. pointerdown (button 0) triggers immediate 0 ms preload; button 2 ignored; offline E2EE still warms
{
  const w = makeIntentWorld([
    { threadKey: 3001n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n },
  ]);
  const link = makeFakeLink('/messages/e2ee/t/3001/');

  w.doc.emit('pointerdown', { target: link, button: 2 });
  await w.clock.settle();
  check('right-click pointerdown does not preload', w.preloadCalls.length === 0, w.preloadCalls);

  w.setOnLine(false);
  w.setLastScrollAt(w.clock.now); // even right after scroll, pointerdown allows local E2EE warm
  w.doc.emit('pointerdown', { target: link, button: 0 });
  await w.clock.settle();
  check(
    'primary pointerdown triggers 0 ms local E2EE preload even offline/after scroll',
    w.preloadCalls.length === 1 && w.preloadCalls[0].id === '3001',
    w.preloadCalls,
  );
}

// 4. Single-flight cap (1 concurrent intent preload), cooldown skip, and current open thread skip
{
  let releaseFirst;
  const firstDone = new Promise((r) => {
    releaseFirst = r;
  });
  const chat1 = { threadKey: 4001n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n };
  const chat2 = { threadKey: 4002n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n };
  const openChat = { threadKey: 999n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n };
  const w = makeIntentWorld([chat1, chat2, openChat], {
    onPreload: async (id) => {
      if (id === '4001') await firstDone;
    },
  });
  const linkOpen = makeFakeLink('/messages/t/999/');
  const link1 = makeFakeLink('/messages/e2ee/t/4001/');
  const link2 = makeFakeLink('/messages/e2ee/t/4002/');

  // Current open thread skipped
  w.doc.emit('pointerdown', { target: linkOpen, button: 0 });
  await w.clock.settle();
  check('currently open thread is skipped', w.preloadCalls.length === 0, w.preloadCalls);

  // Start first intent preload and keep it in-flight
  w.doc.emit('pointerdown', { target: link1, button: 0 });
  await w.clock.settle();
  // Attempt second intent preload concurrently -> dropped by single-flight guard
  w.doc.emit('pointerdown', { target: link2, button: 0 });
  await w.clock.settle();
  check('single-flight cap blocks concurrent second intent preload', w.preloadCalls.length === 1, w.preloadCalls);

  // Finish first -> second can now run
  releaseFirst();
  await w.clock.settle();
  w.doc.emit('pointerdown', { target: link2, button: 0 });
  await w.clock.settle();
  check('subsequent intent preload runs after first finishes', w.preloadCalls.length === 2, w.preloadCalls);

  // Cooldown skips recently warmed thread (within 10 min, unchanged activity)
  w.advanceWall(2 * 60 * 1000);
  w.doc.emit('pointerdown', { target: link2, button: 0 });
  await w.clock.settle();
  check('cooldown skips recently warmed thread', w.preloadCalls.length === 2, w.preloadCalls);

  // Activity change busts cooldown
  chat2.lastActivityTimestampMs = 600n;
  w.doc.emit('pointerdown', { target: link2, button: 0 });
  await w.clock.settle();
  check('activity change allows re-warm within cooldown', w.preloadCalls.length === 3, w.preloadCalls);
}

// 5. Active scrolling suppresses pointerover pre-warm
{
  const w = makeIntentWorld([
    { threadKey: 5001n, folderName: 'inbox', threadType: 15, authorityLevel: 80n, lastActivityTimestampMs: 500n },
  ]);
  const link = makeFakeLink('/messages/e2ee/t/5001/');

  // Scrolled 50 ms ago -> pointerover ignored
  w.setLastScrollAt(w.clock.now - 50);
  w.doc.emit('pointerover', { target: link, relatedTarget: null });
  await w.clock.advance(120);
  check('recent scroll suppresses pointerover pre-warm', w.preloadCalls.length === 0, w.preloadCalls);

  // Scrolled mid-debounce -> timer aborts at 90 ms
  w.setLastScrollAt(w.clock.now - 500);
  w.doc.emit('pointerover', { target: link, relatedTarget: null });
  await w.clock.advance(40);
  w.setLastScrollAt(w.clock.now);
  await w.clock.advance(60);
  check('scroll during 90 ms debounce suppresses pre-warm', w.preloadCalls.length === 0, w.preloadCalls);

  // 300 ms after scroll -> pointerover warms normally
  await w.clock.advance(300);
  w.doc.emit('pointerover', { target: link, relatedTarget: null });
  await w.clock.advance(95);
  check('pointerover warms once scroll settles (>= 250 ms)', w.preloadCalls.length === 1, w.preloadCalls);
}

// 6. Plain thread: local-first (<20 cached), 1 round cap, offline skip, plainAgainMs & plainPerHour budget
{
  // Already >= 20 cached -> 0 network queries
  const wCached = makeIntentWorld(
    [{ threadKey: 6001n, folderName: 'inbox', threadType: 1, authorityLevel: 80n, lastActivityTimestampMs: 500n }],
    { cachedMessageCount: 20 },
  );
  wCached.doc.emit('pointerdown', { target: makeFakeLink('/messages/t/6001/'), button: 0 });
  await wCached.clock.settle();
  check('plain thread with >= 20 cached messages skips range query', wCached.plainCalls.length === 0, wCached.plainCalls);

  // < 20 cached -> at most 1 round, respects offline, plainAgainMs (5 min), and plainPerHour (60)
  const chats = Array.from({ length: 65 }, (_, i) => ({
    threadKey: BigInt(6100 + i),
    folderName: 'inbox',
    threadType: 1,
    authorityLevel: 80n,
    lastActivityTimestampMs: 500n,
  }));
  const w = makeIntentWorld(chats, { cachedMessageCount: 5 });

  // Offline skips plain warm
  w.setOnLine(false);
  w.doc.emit('pointerdown', { target: makeFakeLink('/messages/t/6100/'), button: 0 });
  await w.clock.settle();
  check('offline skips plain thread network warm', w.plainCalls.length === 0, w.plainCalls);

  // Online runs exactly 1 round and enforces 5 min plainAgainMs cooldown
  w.setOnLine(true);
  w.doc.emit('pointerdown', { target: makeFakeLink('/messages/t/6100/'), button: 0 });
  await w.clock.settle();
  check('plain thread intent warm runs 1 round', w.plainCalls.length === 1, w.plainCalls);

  w.advanceWall(2 * 60 * 1000);
  w.doc.emit('pointerdown', { target: makeFakeLink('/messages/t/6100/'), button: 0 });
  await w.clock.settle();
  check('plain thread skipped within 5 min plainAgainMs', w.plainCalls.length === 1, w.plainCalls);

  // Exhaust 60/hour plainPerHour budget across distinct threads
  for (let i = 1; i < 64; i += 1) {
    w.doc.emit('pointerdown', { target: makeFakeLink(`/messages/t/${6100 + i}/`), button: 0 });
    await w.clock.settle();
  }
  check('plain thread intent warm enforces plainPerHour=60 cap', w.plainCalls.length === 60, w.plainCalls.length);
}

// 7. Optimistic data-fmess-switching highlight: style, primary click, route change clear, 600 ms fallback
{
  const w = makeIntentWorld([]);
  const linkOpen = makeFakeLink('/messages/t/999/');
  const linkA = makeFakeLink('/messages/t/7001/');
  const linkB = makeFakeLink('/messages/t/7002/');

  check(
    'installs switching highlight style element',
    w.styles.some((s) => s.id === 'fmess-switching-style' && s.textContent.includes('data-fmess-switching')),
    w.styles,
  );

  // Clicking already-open thread or modifier click does not stamp
  w.doc.emit('click', { target: linkOpen, button: 0 });
  w.doc.emit('click', { target: linkA, button: 0, ctrlKey: true });
  w.doc.emit('click', { target: linkA, button: 2 });
  check(
    'open-thread, modifier, and non-primary clicks do not set data-fmess-switching',
    !linkOpen.hasAttribute('data-fmess-switching') && !linkA.hasAttribute('data-fmess-switching'),
  );

  // Primary click stamps linkA; clicking linkB moves attribute from linkA to linkB
  w.doc.emit('click', { target: linkA, button: 0 });
  check('primary click sets data-fmess-switching', linkA.hasAttribute('data-fmess-switching'));
  w.doc.emit('click', { target: linkB, button: 0 });
  check(
    'subsequent click clears prior switching link and stamps new one',
    !linkA.hasAttribute('data-fmess-switching') && linkB.hasAttribute('data-fmess-switching'),
  );

  // Route change via history.pushState clears immediately
  w.history.pushState({}, '', '/messages/t/7002/');
  check('pathname change via pushState clears data-fmess-switching', !linkB.hasAttribute('data-fmess-switching'));

  // Route change via popstate clears immediately
  w.doc.emit('click', { target: linkA, button: 0 });
  check('stamped again before popstate', linkA.hasAttribute('data-fmess-switching'));
  w.loc.pathname = '/messages/t/7001/';
  w.win.dispatchEvent(new Event('popstate'));
  check('pathname change via popstate clears data-fmess-switching', !linkA.hasAttribute('data-fmess-switching'));

  // Fallback timeout clears after 600 ms if route never changes
  w.doc.emit('click', { target: linkB, button: 0 });
  await w.clock.advance(550);
  check('still stamped before 600 ms fallback', linkB.hasAttribute('data-fmess-switching'));
  await w.clock.advance(60);
  check('600 ms fallback clears data-fmess-switching', !linkB.hasAttribute('data-fmess-switching'));
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
