// Runs Messa's recovery (src-tauri/src/inject/features/recover.ts) against a fake
// clock, fake WebSockets and a fake Facebook. `node tests/recover.mjs`
import { installRecover } from '../src-tauri/src/inject/features/recover.ts';

function world({ online = true, stored = null } = {}) {
  const w = {
    now: 1_000_000_000,
    timers: [],
    reloads: 0,
    online,
    notes: [],
    typing: '',
    rows: [],
    loadedAt: 1_000_000_000 - 10 * 60_000,
    path: '/messages/',
    chat: null,
  };
  const later = (fn, ms, every) => {
    const timer = { at: w.now + ms, fn, every };
    w.timers.push(timer);
    return timer;
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  w.advance = async (ms) => {
    const end = w.now + ms;
    for (;;) {
      await settle();
      w.timers.sort((a, b) => a.at - b.at);
      const next = w.timers[0];
      if (!next || next.at > end) break;
      w.now = next.at;
      if (next.every) next.at += next.every;
      else w.timers.shift();
      await next.fn();
    }
    w.now = end;
    await settle();
  };
  w.sleep = (ms) => {
    w.now += ms;
    for (const timer of w.timers) timer.at += ms;
  };
  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
    }
    open() {
      this.dispatchEvent(new Event('open'));
    }
    close() {
      this.dispatchEvent(new Event('close'));
    }
  }
  const storage = new Map(stored ? [['fmess.recovered', JSON.stringify(stored(w.now))]] : []);
  const win = Object.assign(new EventTarget(), {
    WebSocket: FakeSocket,
    __fmessDebug: true,
    __fmessErrors: w.notes,
    opener: null,
  });
  w.window = win;
  w.restarts = 0;
  w.restartAllowed = true;
  const invoke = async (command) => {
    if (command !== 'restart_for_stuck_chats' || !w.restartAllowed) return false;
    w.restarts += 1;
    return true;
  };
  const box = { isContentEditable: true, get textContent() { return w.typing; } };
  const rt = {
    win,
    doc: {
      get activeElement() { return w.typing ? box : null; },
      querySelectorAll: () => w.rows.map((innerText) => ({ innerText, getBoundingClientRect: () => ({ width: 300 }) })),
      querySelector: (selector) =>
        (selector.includes('loading-state') && w.chat === 'spinning') || (selector.includes('data-message-id') && w.chat === 'messages')
          ? {}
          : null,
    },
    nav: { onLine: true },
    loc: { reload: () => { w.reloads += 1; }, get pathname() { return w.path; } },
    perf: { now: () => w.now - w.loadedAt },
    setTimeout: (fn, ms) => later(fn, ms),
    clearTimeout: (timer) => { w.timers = w.timers.filter((t) => t !== timer); },
    setInterval: (fn, ms) => later(fn, ms, ms),
    pushError: (entry) => w.notes.push(entry),
    invoke,
  };
  w.page = installRecover(rt, {
    now: () => w.now,
    fetchFn: async () => {
      if (!w.online) throw new Error('offline');
      return { ok: true };
    },
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
    AbortControllerCtor: AbortController,
  });
  w.socket = (kind) => new win.WebSocket(`wss://gateway.facebook.com/ws/${kind}?x=1`);
  return w;
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const MIN = 60_000;

{
  const w = world();
  w.sleep(6 * MIN);
  await w.advance(30_000);
  const soon = w.reloads;
  await w.advance(15_000);
  check('a 6-minute sleep reloads, once awake 20 s', soon === 0 && w.reloads === 1, { soon, notes: w.notes });
}
{
  const w = world();
  w.sleep(2 * MIN);
  await w.advance(60_000);
  check("a 2-minute sleep doesn't", w.reloads === 0, w.notes);
}
{
  const w = world();
  w.typing = 'hello';
  w.sleep(6 * MIN);
  await w.advance(30_000);
  const whileTyping = w.reloads;
  w.typing = '';
  await w.advance(10_000);
  check('after sleep, no reload while typing; once sent, it reloads', whileTyping === 0 && w.reloads === 1, { whileTyping, reloads: w.reloads });
}
{
  const w = world({ online: false });
  w.sleep(6 * MIN);
  await w.advance(60_000);
  const offline = w.reloads;
  w.online = true;
  await w.advance(5_000);
  check('after sleep while offline, it reloads once Facebook answers', offline === 0 && w.reloads === 1, { offline, reloads: w.reloads });
}
{
  const w = world();
  const socket = w.socket('lightspeed');
  socket.open();
  await w.advance(MIN);
  socket.close();
  await w.advance(20_000);
  const early = w.reloads;
  await w.advance(90_000);
  check('a socket that worked and stays down gets a reload (not at once)', early === 0 && w.reloads === 1, { early, reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  const socket = w.socket('lightspeed');
  socket.open();
  await w.advance(MIN);
  socket.close();
  await w.advance(15_000);
  w.socket('lightspeed').open();
  await w.advance(2 * MIN);
  check('Messenger reconnecting by itself: no reload', w.reloads === 0, w.notes);
}
{
  const w = world();
  w.socket('rpsignaling');
  await w.advance(3 * MIN);
  check('a socket that never worked (blocked): no reload', w.reloads === 0, w.notes);
}
{
  const w = world({ online: false });
  const socket = w.socket('lightspeed');
  socket.open();
  socket.close();
  await w.advance(5 * MIN);
  const offline = w.reloads;
  w.online = true;
  await w.advance(20_000);
  const justBack = w.reloads;
  await w.advance(70_000);
  check('offline: no reload; back: a grace for Messenger, then a reload', offline === 0 && justBack === 0 && w.reloads === 1, { offline, justBack, reloads: w.reloads });
}
{
  const w = world({ stored: (now) => ({ at: now, reason: 'slept 400 s' }) });
  const socket = w.socket('lightspeed');
  socket.open();
  socket.close();
  await w.advance(90_000);
  const soon = w.reloads;
  await w.advance(60_000);
  check('a connection down right after a reload: not again until two minutes have passed', soon === 0 && w.reloads === 1, { soon, reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  w.page.recover('chats error');
  await w.advance(25_000);
  check("Messenger's error screen: it reloads", w.reloads === 1, w.notes);
}
{
  const w = world({ stored: (now) => ({ at: now - 5 * MIN, reason: 'chats error' }) });
  w.page.recover('chats error');
  await w.advance(MIN);
  check('the error screen again within 10 minutes: it stays', w.reloads === 0 && w.notes.some((n) => n.startsWith('recover: not again so soon: chats error')), w.notes);
}
{
  const w = world({ stored: (now) => ({ at: now - 5 * MIN, reason: 'slept 400 s' }) });
  w.page.recover('chats error');
  await w.advance(25_000);
  check('the error screen after a reload for something else: it reloads', w.reloads === 1, w.notes);
}
{
  const w = world();
  w.sleep(6 * MIN);
  await w.advance(4_000);
  w.sleep(15 * MIN);
  await w.advance(4_000);
  w.sleep(20 * MIN);
  await w.advance(10_000);
  const dark = w.reloads;
  await w.advance(30_000);
  check('dark wakes between sleeps: no reload in them; once awake 20 s, one', dark === 0 && w.reloads === 1, { dark, reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  w.rows = ['Ann', 'Bob', 'Cy', 'Dee'];
  await w.advance(80_000);
  const early = w.reloads;
  await w.advance(60_000);
  check('encrypted chats stuck (no last message) for 90 s: a reload', early === 0 && w.reloads === 1, { early, reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  w.rows = ['Ann\nhi · 2m', 'Bob', 'Cy\nok · 1h', 'Dee'];
  await w.advance(5 * MIN);
  check('some encrypted chats loaded: no reload', w.reloads === 0, w.notes);
}
{
  const w = world({ stored: (now) => ({ at: now - 3 * MIN, reason: 'encrypted chats stuck' }) });
  w.rows = ['Ann', 'Bob', 'Cy', 'Dee'];
  await w.advance(5 * MIN);
  check('still stuck right after reloading for it: no reload loop', w.reloads === 0, w.notes);
}
{
  const w = world();
  w.loadedAt = w.now;
  w.page.recover('chats error');
  await w.advance(25_000);
  const early = w.reloads;
  await w.advance(10_000);
  check("no reload in the page's first 30 s", early === 0 && w.reloads === 1, { early, reloads: w.reloads });
}
{
  const w = world();
  const hang = () => {
    const event = new Event('unhandledrejection');
    event.reason = new Error('Bridge route searchFTSReportTabAlive timed out, WorkerHealthStatus: shared_exists_and_connected');
    w.window.dispatchEvent(event);
  };
  hang();
  await w.advance(30_000);
  const once = w.reloads;
  hang();
  await w.advance(30_000);
  check("Messenger's worker hangs twice: a reload", once === 0 && w.reloads === 1 && w.restarts === 0, { once, reloads: w.reloads, notes: w.notes });
}
{
  const w = world({ stored: (now) => ({ at: now - 3 * MIN, reason: 'encrypted chats stuck' }) });
  w.page.recover('encrypted chats stuck');
  await w.advance(30_000);
  check('stuck again right after a reload for it: fMess starts again', w.reloads === 0 && w.restarts === 1, { reloads: w.reloads, restarts: w.restarts, notes: w.notes });
}
{
  const w = world({ stored: (now) => ({ at: now - 3 * MIN, reason: 'encrypted chats stuck' }) });
  w.restartAllowed = false;
  w.page.recover('encrypted chats stuck');
  await w.advance(60_000);
  check('…but not again within 30 minutes, and no reload loop', w.reloads === 0 && w.restarts === 0 && w.notes.some((n) => n.includes('not again so soon')), { reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  w.path = '/messages/e2ee/t/123/';
  w.chat = 'spinning';
  await w.advance(50_000);
  const early = w.reloads;
  await w.advance(60_000);
  check('an open encrypted chat spinning 60 s: a reload', early === 0 && w.reloads === 1, { early, reloads: w.reloads, notes: w.notes });
}
{
  const w = world();
  w.path = '/messages/e2ee/t/123/';
  w.chat = 'messages';
  await w.advance(5 * MIN);
  check('a chat with its messages: no reload', w.reloads === 0, w.notes);
}
{
  let rectCalls = 0;
  let innerTextCalls = 0;
  let queryCalls = 0;
  let hidden = false;
  const fakeRow = (spans) => ({
    isConnected: true,
    querySelectorAll: (sel) => (sel === 'span[dir="auto"]' ? spans.map((t) => ({ textContent: t })) : []),
    getBoundingClientRect: () => {
      rectCalls += 1;
      return { width: 300 };
    },
    get innerText() {
      innerTextCalls += 1;
      return spans.join('\n');
    },
  });
  let currentRows = [fakeRow(['Ann', 'hi · 2m']), fakeRow(['Bob', 'ok · 5m']), fakeRow(['Cy', 'yo'])];
  const win = Object.assign(new EventTarget(), {
    WebSocket: class extends EventTarget {},
    __fmessDebug: true,
    __fmessErrors: [],
    opener: null,
  });
  installRecover(
    {
      win,
      doc: {
        get hidden() { return hidden; },
        activeElement: null,
        querySelectorAll: () => {
          queryCalls += 1;
          return currentRows;
        },
        querySelector: () => null,
      },
      nav: { onLine: true },
      loc: { reload() {}, pathname: '/messages/' },
      perf: { now: () => 60_000 },
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      pushError: () => {},
      invoke: async () => false,
    },
    {
      now: () => 1_000_000_000,
      fetchFn: async () => ({ ok: true }),
      storage: { getItem: () => null, setItem() {} },
      AbortControllerCtor: AbortController,
    },
  );
  await win.__fmessCheckAwake(1_000_015_000);
  check('healthy E2EE rows skip getBoundingClientRect and innerText', rectCalls === 0 && innerTextCalls === 0, { rectCalls, innerTextCalls });
  hidden = true;
  queryCalls = 0;
  await win.__fmessCheckAwake(1_000_030_000);
  check('hidden tab skips encryptedChatsStuck DOM query', queryCalls === 0, queryCalls);
  hidden = false;
  currentRows = [fakeRow(['Ann']), fakeRow(['Bob']), fakeRow(['Cy'])];
  await win.__fmessCheckAwake(1_000_045_000);
  check('suspected stuck E2EE rows fall back to layout check', rectCalls === 3 && innerTextCalls === 3, { rectCalls, innerTextCalls });
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
