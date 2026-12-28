// Runs the page script's reply from a notification (createReplyController)
// against a fake Messenger. `node tests/notification-reply.mjs`
import { createReplyController, installNotificationReply } from '../src-tauri/src/inject/features/notification-reply.ts';
import { installRoutes } from '../src-tauri/src/inject/features/routes.ts';

const waitFor = async (check, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
    const value = check();
    if (value) return value;
  }
  return null;
};

function world({ now = Date.now, fast = false } = {}) {
  const w = { sent: [], notices: [], backs: 0, boxes: {}, focused: null, path: '/messages/t/X/' };
  const delay = (fn, ms) => (fast ? fn() : setTimeout(fn, ms));
  const box = (chat) => (w.boxes[chat] ??= {
    chat,
    textContent: '',
    isConnected: true,
    focus() { w.focused = this; },
    dispatchEvent(event) {
      if (event.key !== 'Enter' || !this.textContent.trim()) return true;
      w.sent.push([this.chat, this.textContent]);
      delay(() => (this.textContent = ''), 40);
      return true;
    },
  });
  w.open = (chat) => {
    if (w.current) w.current.isConnected = false;
    w.path = `/messages/t/${chat}/`;
    w.current = box(chat);
    w.current.isConnected = true;
    w.focused = w.current;
  };
  w.open('X');
  w.openSlowly = (chat, ms) => {
    w.path = `/messages/t/${chat}/`;
    setTimeout(() => w.open(chat), ms);
  };
  const fastWaitFor = async (check) => check() || null;
  const controller = createReplyController({
    getPathname: () => w.path,
    historyBack: () => { w.backs += 1; },
    getComposer: () => w.current,
    openChat: (_id, thread) => delay(() => w.open(thread), 150),
    execCommand(cmd, _, value) {
      const target = w.focused;
      if (cmd === 'delete') delay(() => (target.textContent = ''), 120);
      if (cmd === 'insertText') delay(() => (target.textContent += value), 120);
      return true;
    },
    createNotification(title, { body }) {
      w.notices.push(`${title}: ${body}`);
      return { onclick: null };
    },
    say: (en) => en,
    waitFor: fast ? fastWaitFor : waitFor,
    now,
    KeyboardEventCtor: class {
      constructor(_type, init) { Object.assign(this, init); }
    },
  });
  w.reply = controller.reply;
  w.returnDraft = controller.returnDraft;
  return w;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

{
  const w = world();
  const ok = await w.reply(1, 'A', 'hi A');
  check('replies in its chat, then goes back', ok && w.sent.length === 1 && w.sent[0][0] === 'A' && w.backs === 1, w);
}
{
  const w = world();
  const done = w.reply(1, 'A', 'for A');
  await sleep(220);
  w.open('B');
  const ok = await done;
  check('another chat opened meanwhile: nothing sent anywhere', !ok && w.sent.length === 0 && w.boxes.B.textContent === '' && w.notices.length === 1 && w.backs === 0, { ok, sent: w.sent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  const [a, b] = await Promise.all([w.reply(1, 'A', 'for A'), w.reply(2, 'B', 'for B')]);
  check('two replies at once: each in its own chat', a && b && JSON.stringify(w.sent) === JSON.stringify([['A', 'for A'], ['B', 'for B']]), w.sent);
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  const ok = await w.reply(1, 'A', 'quick');
  await sleep(200);
  check('a draft comes back after the reply', ok && w.sent[0]?.[1] === 'quick' && w.boxes.A.textContent === 'my draft', { sent: w.sent, A: w.boxes.A.textContent });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'for A');
  await sleep(250);
  w.open('B');
  const ok = await done;
  await sleep(200);
  check('another chat opened while the draft goes out: nothing sent, draft kept in the notice', !ok && w.sent.length === 0 && w.boxes.B.textContent === '' && /my draft/.test(w.notices[0] ?? ''), { ok, sent: w.sent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  const ok = await done;
  const kept = w.notices.some((notice) => /my draft/.test(notice));
  w.open('A');
  await w.returnDraft();
  await sleep(200);
  check('another chat opened right after sending: the draft comes back to its chat', ok && w.sent.length === 1 && w.sent[0][0] === 'A' && w.boxes.B.textContent === '' && kept && w.boxes.A.textContent === 'my draft', { ok, sent: w.sent, A: w.boxes.A.textContent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  await done;
  w.boxes.B.textContent = '';
  const previousBox = w.current;
  w.openSlowly('A', 300);
  const returning = w.returnDraft(previousBox);
  await sleep(150);
  const inBWhileSlow = w.boxes.B.textContent;
  await returning;
  await sleep(200);
  check('address before message box: the draft waits for its own chat', inBWhileSlow === '' && w.boxes.B.textContent === '' && w.boxes.A.textContent === 'my draft', { inBWhileSlow, B: w.boxes.B.textContent, A: w.boxes.A.textContent });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  await done;
  let visit = 0;
  const go = (chat, ms) => {
    const previousBox = w.current;
    const mine = ++visit;
    w.openSlowly(chat, ms);
    return w.returnDraft(previousBox, () => mine === visit);
  };
  const first = go('A', 400);
  await sleep(100);
  go('C', 50);
  await sleep(150);
  const second = go('A', 300);
  await Promise.all([first, second]);
  await sleep(300);
  check('A, C, then A again: the draft goes back to A once, never to C', (w.boxes.C?.textContent ?? '') === '' && w.boxes.A.textContent === 'my draft', { A: w.boxes.A.textContent, C: w.boxes.C?.textContent });
}
{
  let clock = 1_000_000;
  const w = world({ now: () => clock });
  w.open('A');
  w.boxes.A.textContent = 'stale draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  await done;
  // Advance past 24-hour TTL -> draft must be pruned and NOT restored.
  clock += 24 * 60 * 60 * 1000 + 1;
  w.open('A');
  await w.returnDraft();
  await sleep(150);
  check('strayDrafts expires entries older than 24 hours', w.boxes.A.textContent === '', { A: w.boxes.A.textContent });
}
{
  // Cap at 30 stray drafts (FIFO eviction): 31st draft evicts thread T0 while retaining T30.
  let clock = 2_000_000;
  const w = world({ now: () => ++clock, fast: true });
  for (let i = 0; i < 31; i += 1) {
    const id = `T${i}`;
    w.open(id);
    w.boxes[id].textContent = `draft-${i}`;
    // Switch away right after delete so draftOut stays true and gets saved in strayDrafts.
    const origExec = w.boxes[id].dispatchEvent.bind(w.boxes[id]);
    w.boxes[id].dispatchEvent = (ev) => {
      const r = origExec(ev);
      w.open('OTHER');
      return r;
    };
    await w.reply(i + 1, id, `msg-${i}`);
  }
  w.open('T0');
  await w.returnDraft();
  const evictedText = w.boxes.T0.textContent;
  w.open('T30');
  await w.returnDraft();
  const retainedText = w.boxes.T30.textContent;
  check(
    'strayDrafts caps at 30 entries with FIFO eviction',
    evictedText === '' && retainedText === 'draft-30',
    { evictedText, retainedText },
  );
}
{
  const invocations = [];
  const winListeners = [];
  const docListeners = [];
  const root = { toggleAttribute() {}, hasAttribute: () => false };
  const loc = { pathname: '/messages/t/123456/', href: 'https://www.facebook.com/messages/t/123456/' };
  const doc = {
    documentElement: root,
    body: null,
    activeElement: null,
    hasFocus: () => true,
    execCommand: () => true,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => docListeners.push({ type, fn }),
  };
  const win = {
    focus() {},
    addEventListener: (type, fn) => winListeners.push({ type, fn }),
  };
  const rt = {
    win,
    doc,
    loc,
    invoke: (cmd, args) => {
      invocations.push({ cmd, args });
      return Promise.resolve();
    },
    say: (en) => en,
    waitFor: async () => null,
    withRoot: (use) => use(root),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  const prevKeyboardEvent = globalThis.KeyboardEvent;
  const prevHistory = globalThis.history;
  globalThis.KeyboardEvent = class {
    constructor(_type, init) { Object.assign(this, init); }
  };
  globalThis.history = { pushState() {}, replaceState() {}, back() {} };
  try {
    installNotificationReply(rt, {
      shown: new Map(),
      createNotification: () => ({ onclick: null }),
      openThread: () => {},
    });
    const routes = installRoutes(rt, {
      isViewerOpen: () => false,
      onViewerTick: () => {},
      onViewerToggle: () => {},
    });
    loc.pathname = '/messages/t/789012/';
    routes.syncRoute();
  } finally {
    if (prevKeyboardEvent === undefined) delete globalThis.KeyboardEvent;
    else globalThis.KeyboardEvent = prevKeyboardEvent;
    if (prevHistory === undefined) delete globalThis.history;
    else globalThis.history = prevHistory;
  }
  check(
    'does not attach focus listener or invoke clear_notifications on focus/route change',
    !winListeners.some((l) => l.type === 'focus') &&
      invocations.every((call) => call.cmd !== 'clear_notifications'),
    { winEvents: winListeners.map((l) => l.type), invocations },
  );
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
