// Unit tests for Messa's single-source notification engine (features/chat-news.ts
// + features/notifications.ts + facebook/modules.ts MWDesktopNotifications handoff)
// on a deterministic fake clock. `node tests/chat-news.mjs`
import { createChatNews } from '../src-tauri/src/inject/features/chat-news.ts';
import {
  extractChatSummary,
  installNotifications,
  openThread,
} from '../src-tauri/src/inject/features/notifications.ts';
import { installFacebookModules } from '../src-tauri/src/inject/facebook/modules.ts';
import { createSoundController } from '../src-tauri/src/inject/facebook/prefs.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

const ME = '1';
const START = 1_800_000_000_000;

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const compare = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
};

function computer() {
  const c = {
    now: START,
    nextTimerId: 1,
    timers: new Map(),
    intervals: new Map(),
    notices: [],
    storage: new Map(),
    rows: {},
    pages: 0,
  };
  c.pass = async (ms) => {
    await settle();
    const end = c.now + ms;
    for (;;) {
      let next = null;
      for (const [id, timer] of c.timers) {
        if (timer.at <= end && (!next || timer.at < next.timer.at)) next = { id, timer };
      }
      if (!next) {
        c.now = end;
        await settle();
        return;
      }
      c.timers.delete(next.id);
      c.now = next.timer.at;
      next.timer.run();
      await settle();
    }
  };
  c.said = () => c.notices.map((notice) => `${notice.title}: ${notice.body}`);
  return c;
}

const KEYS = {
  messages: ['threadKey', 'timestampMs', 'messageId'],
  threads: ['threadKey'],
  contacts: ['id'],
  participants: ['threadKey', 'contactId'],
  reactions: ['threadKey', 'messageId', 'actorId'],
  attachments: ['threadKey', 'messageId', 'attachmentFbid'],
};

function page(
  c,
  {
    missing = [],
    messengerFirst = false,
    opener = null,
    modules = {},
    notificationsOn = true,
    platform = 'MacIntel',
    soundsOn = true,
  } = {},
) {
  const p = {
    focused: false,
    hidden: false,
    muted: false,
    broken: null,
    opened: [],
    refuse: false,
    slow: 0,
    slowStart: 0,
    slowRow: 0,
    list: [],
    missing: [...missing],
    errors: [],
    since: c.now,
    messengerOn: true,
    shouldRingCalls: 0,
    soundSources: [],
  };
  const mine = ++c.pages;
  p.alive = () => mine === c.pages;

  const setTimeoutFn = (run, ms = 0) => {
    const id = c.nextTimerId++;
    c.timers.set(id, { at: c.now + Math.max(0, ms), run: () => p.alive() && run() });
    return id;
  };
  const clearTimeoutFn = (id) => {
    c.timers.delete(id);
  };
  const setIntervalFn = (run, ms = 0) => {
    const id = c.nextTimerId++;
    c.intervals.set(id, { every: Math.max(1, ms), run });
    return id;
  };
  const clearIntervalFn = (id) => {
    c.intervals.delete(id);
  };

  const listeners = [];
  const query = (name, rows) => ({
    getKeyRange: (...key) =>
      query(name, () =>
        rows().filter(({ key: k }) => key.every((v, i) => String(k[i]) === String(v))),
      ),
    take: (n) => query(name, () => rows().slice(0, n)),
    rows: () => {
      if (p.broken === name) throw new Error(`no ${name}`);
      return rows().map(({ value }) => ({ ...value }));
    },
    subscribe: (run) => {
      const listener = { name, run };
      listeners.push(listener);
      return () => {
        const idx = listeners.indexOf(listener);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
  });
  const table = (name, fields = KEYS[name]) => ({
    name,
    ascending: () =>
      query(name, () =>
        (c.rows[name] ?? [])
          .map((value) => ({ key: fields.map((field) => value[field]), value }))
          .sort((a, b) => compare(a.key, b.key)),
      ),
    index: (field) => table(name, [field]),
  });
  const tables = Object.fromEntries(Object.keys(KEYS).map((name) => [name, table(name)]));
  const reversed = (q) => ({
    ...q,
    getKeyRange: (...key) => reversed(q.getKeyRange(...key)),
    take: (n) => ({ rows: () => q.rows().reverse().slice(0, n) }),
    rows: () => q.rows().reverse(),
  });
  const storage = {
    getItem: (key) => c.storage.get(key) ?? null,
    setItem: (key, value) => void c.storage.set(key, value),
  };

  const loaded = {
    ReQL: {
      fromTableAscending: (t) => t.ascending(),
      fromTableDescending: (t) => reversed(t.ascending()),
      firstAsync: async (q) => {
        if (p.slowRow) await new Promise((resolve) => setTimeoutFn(resolve, p.slowRow));
        return q.rows()[0];
      },
      toArrayAsync: async (q) => {
        if (p.slowStart) await new Promise((resolve) => setTimeoutFn(resolve, p.slowStart));
        return q.rows();
      },
    },
    LSDatabaseSingleton: { LSDatabaseSingleton: Promise.resolve({ tables }) },
    MWPIsThreadUnread: {
      isThreadUnreadForViewer: (chat) => chat.lastActivityTimestampMs > chat.lastReadWatermarkTimestampMs,
    },
    LSMessagingThreadTypeUtil: { isGroup: (type) => type === 2, isArmadilloSecure: (type) => type === 15 },
    ServerTime: { getMillis: () => c.now },
    ReStoreVaulting: { maybeUnvault: (text) => text?.replace(/^vault:/, '') },
    MWDesktopNotifications: {},
    CurrentUserInitialData: { USER_ID: ME },
    Bootloader: {
      loadModules: (names, cb) => {
        for (const name of names) {
          if (!(name in loaded) || p.missing.includes(name)) {
            throw new Error(`no module ${name}`);
          }
        }
        cb?.();
      },
    },
    ...modules,
  };

  const walker = (chat) => {
    const nodes = [chat.name, chat.line]
      .filter((t) => typeof t === 'string')
      .map((textContent) => ({
        nodeType: 3,
        textContent,
        parentElement: { getBoundingClientRect: () => ({ width: 50, height: 10 }) },
      }));
    return { nextNode: () => nodes.shift() ?? null };
  };

  const rowEl = (chat) => ({
    getAttribute: (name) => (name === 'href' ? `/messages/t/${chat.id}/` : null),
    getBoundingClientRect: () => ({ width: 50, height: 10 }),
    click: () => p.opened.push(`row ${chat.id}`),
    chat,
  });

  const loc = { pathname: '/messages/', href: 'https://www.facebook.com/messages/' };
  const doc = {
    hasFocus: () => p.focused,
    get hidden() {
      return p.hidden;
    },
    documentElement: { hasAttribute: () => false },
    head: { append() {} },
    createElement: () => ({ remove() {} }),
    createTreeWalker: (r) => walker(r.chat),
    querySelectorAll: () => p.list.map(rowEl),
  };

  const win = {
    opener,
    location: loc,
    sessionStorage: storage,
    history: { pushState: (_, __, url) => p.opened.push(url) },
    dispatchEvent: () => true,
    PopStateEvent: Event,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: setIntervalFn,
    clearInterval: clearIntervalFn,
    requestAnimationFrame: (fn) => setTimeoutFn(() => fn(c.now - p.since), 16),
    cancelAnimationFrame: clearTimeoutFn,
    require: (name) => {
      if (!(name in loaded) || p.missing.includes(name)) throw new Error(`no module ${name}`);
      return loaded[name];
    },
    __TAURI_INTERNALS__: {
      invoke: async (command, args) => {
        if (p.refuse) throw new Error('refused');
        if (command !== 'notify') return;
        c.notices.push(args);
        if (p.slow) await new Promise((resolve) => setTimeoutFn(resolve, p.slow));
      },
    },
  };

  // Fake audio primitives for sound coordination tests (notifications: false / late-decrypted E2EE)
  class FakeMedia {
    play() {
      return Promise.resolve();
    }
    pause() {}
  }
  class FakeAudio extends FakeMedia {
    constructor(url) {
      super();
      Object.assign(this, { src: url, currentSrc: url, loop: false, srcObject: null, muted: false, volume: 1 });
    }
  }
  class FakeAudioCtx {
    state = 'suspended';
    destination = {};
    resume() {
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      this.state = 'suspended';
      return Promise.resolve();
    }
    decodeAudioData(data) {
      return Promise.resolve({ data });
    }
    createGain() {
      return { gain: { value: 1 }, connect: (next) => next };
    }
    createBufferSource() {
      const source = {
        connect: (next) => next,
        start: () => {
          p.soundSources.push(source);
        },
        stop: () => {},
      };
      return source;
    }
  }

  const origNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };

  const soundController = createSoundController({
    HTMLMediaElementCtor: FakeMedia,
    HTMLAudioElementCtor: FakeAudio,
    AudioContextCtor: FakeAudioCtx,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }),
    navigatorObj: { platform },
    setTimeoutFn,
    isMuted: () => p.muted,
    getSoundsOn: () => soundsOn,
  });
  soundController.installAudioOverrides();
  p.soundPlayer = { play: (el) => el.play() };
  soundController.wrapSoundPlayer(p.soundPlayer);
  p.audio = () => new FakeAudio('https://static.xx.fbcdn.net/rsrc.php/chime.ogg');

  const rt = createRuntime({
    win,
    doc,
    nav: { platform },
    perf: { now: () => c.now - p.since },
    loc,
  });
  const notifications = installNotifications(rt, {
    settings: { notifications: notificationsOn },
    isMuted: () => p.muted,
    shouldRing: async (n) => {
      p.shouldRingCalls += 1;
      return soundController.shouldRing(n);
    },
    getLastSound: soundController.getLastSound,
  });
  p.notifications = notifications;

  const chatNews = createChatNews({
    win,
    doc,
    perf: { now: () => c.now - p.since },
    now: () => c.now,
    serverNow: () => c.now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    within: rt.within,
    storage,
    currentUserId: () => ME,
    loadModules: async (names) => {
      for (const name of names) win.require(name);
    },
    isMuted: () => p.muted,
    onChatsPage: () => true,
    listedChat: (thread) => {
      const found = p.list.find((item) => String(item.id) === String(thread));
      return found ? rowEl(found) : undefined;
    },
    chatSummary: (row) => extractChatSummary(doc, row),
    openThread: (thread, encrypted) => openThread({ win, doc }, thread, encrypted),
    noteAbout: notifications.noteAbout,
    createNotification: notifications.createNotification,
    setTagCoordinator: notifications.setTagCoordinator,
    note: (_, [error]) => p.errors.push(String(error)),
  });
  p.chatNews = chatNews;

  installFacebookModules(rt, {
    showPinnedChats: false,
    wrapSoundPlayer: soundController.wrapSoundPlayer,
    onRecover: () => {},
    onDesktopNotificationsModule: chatNews.onDesktopNotificationsModule,
    letMessengerTell: chatNews.letMessengerTell,
    noteSender: chatNews.noteSender,
    wrapPinnedThreadListFactory: (f) => f,
  });
  let capturedDesktopFactory = null;
  win.__d = (name, _deps, factory) => {
    if (name === 'MWDesktopNotifications') capturedDesktopFactory = factory;
  };
  p.compose = async (_db, message, { gaveUp = false } = {}) => {
    const chat = (c.rows.threads ?? []).find((r) => r.threadKey === message.threadKey);
    const contact = (c.rows.contacts ?? []).find((r) => r.id === message.senderId);
    if (!chat || !contact || gaveUp) return;
    const notification = new win.Notification(
      `${contact.name}${chat.threadType === 2 ? ` to ${chat.threadName}` : ''}`,
      { body: message.text, tag: message.messageId },
    );
    notification.onclick = () => p.opened.push("Messenger's");
  };
  win.__d('MWDesktopNotifications', [], function (_g, _r, _rd, _rl, mod, exports) {
    exports.triggerLocalNotification = (...args) => p.compose(...args);
    exports.getNotificationBody = (message, attachments) =>
      message.text?.replace(/^vault:/, '') || (attachments.length ? 'Sent a photo.' : undefined);
    mod.exports = exports;
  });
  const desktopMod = { exports: {} };
  capturedDesktopFactory(null, null, null, null, desktopMod, desktopMod.exports);
  p.messenger = (message) => desktopMod.exports.triggerLocalNotification({ tables }, message, {});

  p.start = async () => {
    void chatNews.startNews();
    await settle();
  };
  p.listening = () => listeners.map(({ name }) => name).sort();
  p.click = (notice) => notifications.shown.get(notice.id)?.fmessFire('click');

  p.write = (name, value) => {
    const rows = (c.rows[name] ??= []);
    const same = rows.findIndex((r) => KEYS[name].every((field) => r[field] === value[field]));
    const full = { ...rows[same], ...value };
    if (same < 0) rows.push(full);
    else rows[same] = full;
    const tell = () => {
      for (const listener of [...listeners]) {
        if (listener.name === name) {
          listener.run([], { operation: same < 0 ? 'add' : 'put', value: { ...full } });
        }
      }
    };
    const messenger = () =>
      name === 'messages' && same < 0 && p.messengerOn !== false && void p.messenger({ ...full });
    if (messengerFirst) messenger();
    tell();
    if (!messengerFirst) messenger();
  };

  p.chat = (id, chat = {}) => {
    p.write('contacts', { id, name: `Friend ${id}`, blockedByViewerStatus: 0 });
    p.write('participants', { threadKey: id, contactId: id });
    p.write('threads', {
      threadKey: id,
      threadType: 1,
      folderName: 'inbox',
      parentThreadKey: 0,
      muteExpireTimeMs: 0,
      lastActivityTimestampMs: c.now - 60_000,
      lastReadWatermarkTimestampMs: c.now - 60_000,
      snippetSenderContactId: id,
      snippet: 'before',
      ...chat,
    });
  };

  let count = 0;
  p.message = (id, text, { at = c.now, thread = {}, encrypted = false, lands = true, ...more } = {}) => {
    const message = {
      threadKey: id,
      timestampMs: encrypted ? Math.floor(at / 1000) * 1000 : at,
      primarySortKey: at,
      messageId: `mid.${mine}.${id}.${++count}`,
      senderId: id,
      text,
      displayedContentTypes: 1,
      isAdminMessage: false,
      ...more,
    };
    if (lands) p.write('messages', message);
    if (thread) {
      p.write('threads', {
        threadKey: id,
        lastActivityTimestampMs: at,
        snippetSenderContactId: message.senderId,
        snippet: text,
        ...thread,
      });
    }
    return message;
  };
  p.activity = (id, snippet, more = {}) =>
    p.write('threads', {
      threadKey: id,
      lastActivityTimestampMs: c.now,
      snippetSenderContactId: id,
      snippet,
      ...more,
    });
  p.read = (id) => p.write('threads', { threadKey: id, lastReadWatermarkTimestampMs: c.now });
  p.cleanup = () => {
    globalThis.NodeFilter = origNodeFilter;
  };
  return p;
}

async function ready(options) {
  const c = computer();
  const p = page(c, options);
  p.chat(10);
  p.chat(20);
  p.chat(30, { threadType: 2, threadName: 'Group' });
  await p.start();
  await c.pass(600_000);
  return { c, p };
}

const results = [];
const check = (name, got, wanted) => {
  const ok = JSON.stringify(got) === JSON.stringify(wanted);
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`}`);
};

// 1. messengerFirst true & false — told once, re-emitted rows / late MWDesktopNotifications ignored
for (const messengerFirst of [false, true]) {
  const who = messengerFirst ? 'Messenger notices first' : 'Messa notices first';
  const { c, p } = await ready({ messengerFirst });
  const message = p.message(10, 'hi');
  await c.pass(60_000);
  check(`${who}: told once`, c.said(), ['Friend 10: hi']);
  check(
    `${who}: with the sender`,
    [c.notices[0].message.thread, c.notices[0].message.sender, c.notices[0].tag],
    ['10', 'Friend 10', message.messageId],
  );
  void p.messenger(message);
  c.rows.messages.length = 0;
  p.write('messages', message);
  p.write('threads', { threadKey: 10, muteExpireTimeMs: 0 });
  await c.pass(60_000);
  check(`${who}: noticed again, not told again`, c.said(), ['Friend 10: hi']);
}

// 2. E2EE same-second messages across same & different threads + same-second reply after own message
{
  const { c, p } = await ready();
  const at = Math.floor(c.now / 1000) * 1000;
  p.message(10, 'one', { encrypted: true, at: at + 100 });
  p.message(10, 'two', { encrypted: true, at: at + 700 });
  p.message(20, 'three', { encrypted: true, at: at + 400 });
  await c.pass(60_000);
  check(
    'encrypted messages in the same second: each told once',
    c.said().sort(),
    ['Friend 10: one', 'Friend 10: two', 'Friend 20: three'],
  );
}
{
  const { c, p } = await ready();
  const at = Math.floor(c.now / 1000) * 1000;
  p.message(10, 'mine', {
    encrypted: true,
    at: at + 100,
    senderId: 1,
    thread: { lastReadWatermarkTimestampMs: at + 100 },
  });
  p.message(10, 'answer', { encrypted: true, at: at + 700 });
  await c.pass(60_000);
  check('an encrypted answer in the same second as yours', c.said(), ['Friend 10: answer']);
}

// 3. Locked E2EE placeholders (65536, 262144) wait until decrypted
for (const placeholder of [65536, 262144]) {
  const { c, p } = await ready();
  const message = p.message(10, '', { encrypted: true, displayedContentTypes: placeholder });
  await c.pass(1000);
  check(`placeholder ${placeholder}: waits while locked`, c.said(), []);
  p.write('messages', { ...message, text: 'decrypted', displayedContentTypes: 1 });
  await c.pass(60_000);
  check(`placeholder ${placeholder}: told once it opens`, c.said(), ['Friend 10: decrypted']);
}

// 4. Late contact record arrival & missing contact fallback
{
  const { c, p } = await ready();
  c.rows.contacts = c.rows.contacts.filter(({ id }) => id !== 10);
  p.message(10, 'who');
  await c.pass(1000);
  check('waits for the sender', c.said(), []);
  p.write('contacts', { id: 10, name: 'Late friend', blockedByViewerStatus: 0 });
  await c.pass(60_000);
  check('the sender came late: told once', c.said(), ['Late friend: who']);
}
{
  const { c, p } = await ready();
  c.rows.contacts = [];
  p.message(10, 'vault:who');
  await c.pass(60_000);
  check("the sender never came: told in Messa's words", c.said(), ['Messenger: who']);
}

// 5. Group messages (compose words + fallback sender · group)
{
  const { c, p } = await ready();
  p.message(30, 'hello all', { senderId: 10 });
  await c.pass(60_000);
  check(
    "a group: in Messenger's words, with the group",
    [c.said(), c.notices[0].message.group.name],
    [['Friend 10 to Group: hello all'], 'Group'],
  );
}
{
  const { c, p } = await ready();
  p.compose = async () => {};
  p.message(30, 'fallback group', { senderId: 10 });
  await c.pass(60_000);
  check('a group: fallback title uses sender · group', c.said(), ['Friend 10 · Group: fallback group']);
}

// 6. Quiet rules
const quiet = {
  'your own message': (p) => p.message(10, 'x', { senderId: 1 }),
  'seen as it came': (p) => ((p.focused = true), p.message(10, 'x'), (p.focused = false)),
  'seen as it came, then you answered': (p, c) => {
    p.focused = true;
    p.message(10, 'x');
    p.focused = false;
    c.timers.set(c.nextTimerId++, { at: c.now + 5000, run: () => p.message(10, 'y', { senderId: 1 }) });
  },
  'a muted chat (-1)': (p) => (p.write('threads', { threadKey: 10, muteExpireTimeMs: -1 }), p.message(10, 'x')),
  'a muted chat (future timestamp)': (p, c) => (
    p.write('threads', { threadKey: 10, muteExpireTimeMs: c.now + 60_000 }), p.message(10, 'x')
  ),
  'read elsewhere': (p, c) => (
    p.write('threads', { threadKey: 10, lastReadWatermarkTimestampMs: c.now }), p.message(10, 'x')
  ),
  'sent as silent': (p) => p.message(10, 'x', { mentionTypes: 's' }),
  'sent as silent, encrypted': (p, c) =>
    p.message(10, 'x', { mentionTypes: 's', encrypted: true, at: Math.floor(c.now / 1000) * 1000 + 700 }),
  'someone blocked': (p) => (
    p.write('contacts', { id: 20, blockedByViewerStatus: 2 }), p.message(30, 'x', { senderId: 20 })
  ),
  'three minutes late': (p, c) => p.message(10, 'x', { at: c.now - 180_000 }),
  'from before Messa started': (p, c) => p.message(10, 'x', { at: c.now - 601_000 }),
  'old messages loaded': (p, c) => {
    for (let n = 1; n < 40; n += 1) p.message(10, `old ${n}`, { at: c.now - 400_000 - n * 1000, thread: null });
  },
  'a reaction during Do Not Disturb': (p) => ((p.muted = true), p.activity(10, 'reacted')),
  'your own reaction': (p) => p.activity(10, 'You reacted', { snippetSenderContactId: 1 }),
  'a reaction by someone blocked': (p) => (
    p.write('contacts', { id: 20, blockedByViewerStatus: 2 }), p.activity(30, 'reacted', { snippetSenderContactId: 20 })
  ),
  'a reaction in a muted chat': (p) => (
    p.write('threads', { threadKey: 10, muteExpireTimeMs: -1 }), p.activity(10, 'reacted')
  ),
  'a reaction read elsewhere': (p, c) => p.activity(10, 'reacted', { lastReadWatermarkTimestampMs: c.now }),
  'a chat marked unread by hand': (p, c) =>
    p.write('threads', { threadKey: 10, lastReadWatermarkTimestampMs: c.now - 700_000 }),
};
for (const [name, happen] of Object.entries(quiet)) {
  const { c, p } = await ready();
  happen(p, c);
  await c.pass(180_000);
  check(`not told: ${name}`, [c.said(), p.errors], [[], []]);
}
{
  const c = computer();
  const p = page(c);
  p.chat(10);
  await p.start();
  await c.pass(5000);
  p.messengerOn = false;
  p.message(10, 'x', { at: START - 10_000 });
  await c.pass(60_000);
  check('not told: from just before Messa started', c.said(), []);
}
{
  const { c, p } = await ready();
  p.chat(40, { folderName: 'pending', parentThreadKey: -1 });
  p.messengerOn = false;
  const message = p.message(40, 'request');
  await c.pass(60_000);
  check('a message request: Messa says nothing', c.said(), []);
  void p.messenger(message);
  await c.pass(10_000);
  check('... and leaves it to Messenger', c.said(), ['Friend 40: request']);
}
{
  const { c } = await ready();
  const q = page(c, { opener: {} });
  await q.start();
  q.message(10, 'hi');
  await c.pass(60_000);
  check('a window the main one opened tells nothing', [c.said(), q.listening()], [[], []]);
}

// 7. Tray-hidden delivery (doc.hidden === true with hasFocus() === true AND false)
for (const focused of [true, false]) {
  const { c, p } = await ready();
  p.focused = focused;
  p.hidden = true;
  p.message(10, 'tray ping');
  await c.pass(60_000);
  check(`tray-hidden (hidden=true, focused=${focused}): told`, c.said(), ['Friend 10: tray ping']);
}

// 8. Reactions: ReStoreVaulting, MAWVault fallback, unvault failure safety, dedupe, phone answer, encrypted list
{
  const { c, p } = await ready();
  p.activity(10, 'vault:Reacted ❤');
  await c.pass(60_000);
  check('a reaction is told (ReStoreVaulting)', c.said(), ['Friend 10: Reacted ❤']);
  for (let n = 0; n < 5; n += 1) {
    p.activity(10, 'Reacted ❤');
    await c.pass(100_000);
  }
  p.activity(10, 'Reacted 👍');
  await c.pass(60_000);
  check('... once until the chat is read', c.said().length, 1);
  p.read(10);
  await c.pass(60_000);
  p.activity(10, 'Reacted 👍');
  await c.pass(60_000);
  check('... the same line moved for nothing', c.said().length, 1);
  p.read(10);
  await c.pass(1000);
  p.write('reactions', { threadKey: 10, messageId: 'mid.x', actorId: 10, reactionCreationTimestampMs: c.now });
  p.activity(10, 'Reacted 👍');
  await c.pass(60_000);
  check('... a second one like the first is told', c.said().length, 2);
}
{
  const { c, p } = await ready({
    missing: ['ReStoreVaulting'],
    modules: {
      MAWVault: {
        isVaulted: (t) => t.startsWith('maw:'),
        unvault: (t) => t.replace(/^maw:/, ''),
      },
    },
  });
  p.activity(10, 'maw:Reacted 🔥');
  await c.pass(60_000);
  check('MAWVault fallback unvaults reaction text', c.said(), ['Friend 10: Reacted 🔥']);
}
{
  // Unvaulting failure returns '' rather than leaking raw vaulted tokens
  const { c, p } = await ready({
    missing: ['ReStoreVaulting', 'MAWVault'],
  });
  p.chatNews.onDesktopNotificationsModule(async () => {}, null);
  p.message(10, 'vault:SECRET_TOKEN_XYZ');
  await c.pass(60_000);
  check('unvault failure never leaks raw vaulted token', c.notices[0]?.body.includes('SECRET_TOKEN_XYZ'), false);
  check('unvault failure falls back to localized New message', c.notices[0]?.body, 'New message');
}
{
  const { c, p } = await ready();
  p.message(10, 'hi', { encrypted: true });
  await c.pass(10_000);
  p.message(10, 'yes', { encrypted: true, senderId: 1 });
  await c.pass(10_000);
  p.activity(10, 'Reacted ❤');
  await c.pass(60_000);
  check(
    'a reaction to your answer from the phone, the chat still unread here',
    c.said(),
    ['Friend 10: hi', 'Friend 10: Reacted ❤'],
  );
}
{
  const { c, p } = await ready();
  p.list = [{ id: 10, name: 'An', line: 'Reacted ❤ to your message' }];
  p.activity(10, undefined);
  await c.pass(60_000);
  check("a reaction in an encrypted chat: the list's words", c.said(), ['An: Reacted ❤ to your message']);
}

// 9. Calls: MISSED notifies once; STARTED & ENDED suppressed
{
  const { c, p } = await ready();
  p.messengerOn = false;
  const msg = p.message(10, 'You missed a call', { isAdminMessage: true });
  p.write('attachments', {
    threadKey: 10,
    messageId: msg.messageId,
    attachmentFbid: 1,
    xmaDataclass: JSON.stringify({
      content: { custom_template_data: { __typename: 'XMSGXmaCallingTemplateData', call_state: 'MISSED' } },
    }),
  });
  const at = c.now;
  await c.pass(60_000);
  check(
    'missed call (call_state=MISSED): told once',
    c.notices.map(({ body, tag }) => [body, tag]),
    [['You missed a call', `10:${Math.floor(at / 1000)}`]],
  );
}
for (const callState of ['STARTED', 'ENDED']) {
  const { c, p } = await ready();
  p.messengerOn = false;
  const msg = p.message(10, `Call ${callState.toLowerCase()}`, { isAdminMessage: true });
  p.write('attachments', {
    threadKey: 10,
    messageId: msg.messageId,
    attachmentFbid: 1,
    xmaDataclass: `vault:${JSON.stringify({
      content: { custom_template_data: { __typename: 'XMSGXmaCallingTemplateData', call_state: callState } },
    })}`,
  });
  await c.pass(60_000);
  check(`active/ended call (call_state=${callState}): suppressed`, c.said(), []);
}

// 10. Global DND (isMuted() === true): regular messages notify with sound: false, reactions stay quiet
{
  const { c, p } = await ready({ platform: 'Win32' });
  p.muted = true;
  p.message(10, 'dnd message');
  p.activity(20, 'Reacted ❤');
  await c.pass(60_000);
  check('Do Not Disturb: message told silently, reaction quiet', [c.said(), c.notices[0]?.sound], [
    ['Friend 10: dnd message'],
    false,
  ]);
}

// 11. notifications: false toggle & late-decrypted noticedAt sound coordination
{
  const { c, p } = await ready({ platform: 'Win32', notificationsOn: false });
  p.message(10, 'muted toggle');
  await c.pass(60_000);
  await p.soundPlayer.play(p.audio());
  check(
    "notifications=false: shouldRing skipped so Messenger's sound stays unmuted",
    [p.shouldRingCalls, p.soundSources.length, c.notices[0]?.sound],
    [0, 1, false],
  );
}
{
  // Late-decrypted E2EE message (>3 s after Messenger's chime) uses noticedAt so Windows doesn't double-ring
  const { c, p } = await ready({ platform: 'Win32' });
  const origDateNow = Date.now;
  Date.now = () => c.now;
  try {
    await p.soundPlayer.play(p.audio());
    const message = p.message(10, '', { encrypted: true, displayedContentTypes: 65536 });
    await c.pass(4000);
    p.write('messages', { ...message, text: 'late decrypt', displayedContentTypes: 1 });
    await c.pass(60_000);
    check(
      'Windows: late-decrypted E2EE message uses noticedAt and stays silent when Messenger chimed',
      [c.said(), c.notices[0]?.sound],
      [['Friend 10: late decrypt'], false],
    );
  } finally {
    Date.now = origDateNow;
  }
}

// 12. Pre-init fallback, broken table recovery, reload persistence, click-to-open plain & E2EE
{
  const c = computer();
  const p = page(c, { missing: ['MWPIsThreadUnread'] });
  p.chat(10);
  await p.start();
  await c.pass(500);
  p.message(10, 'early');
  await c.pass(1000);
  check(
    'Messa not listening yet: Messenger tells, with the sender',
    [c.said(), c.notices[0]?.message?.sender],
    [['Friend 10: early'], 'Friend 10'],
  );
  p.missing = [];
  await c.pass(5000);
  check('... self-managed retry binds and does not tell it again', [p.chatNews.isActive(), c.said()], [true, ['Friend 10: early']]);
  p.message(10, 'later');
  await c.pass(60_000);
  check('... and tells from then on', c.said().length, 2);
}
{
  const c = computer();
  const p = page(c);
  p.chat(10);
  p.broken = 'threads';
  await p.start();
  await c.pass(1000);
  p.message(10, 'one');
  await c.pass(1000);
  check('listening failed: Messenger tells', c.said().length, 1);
  p.broken = null;
  await c.pass(35_000);
  p.message(10, 'two');
  await c.pass(60_000);
  check(
    '... retried automatically after 30 s, each told once',
    [c.said(), p.listening()],
    [['Friend 10: one', 'Friend 10: two'], ['messages', 'threads']],
  );
}
{
  const { c, p } = await ready();
  p.message(10, 'one');
  p.activity(20, 'Reacted ❤');
  await c.pass(10_000);
  const q = page(c);
  await q.start();
  await c.pass(10_000);
  check('a reload tells nothing again', c.said().sort(), ['Friend 10: one', 'Friend 20: Reacted ❤']);
}
{
  const { c, p } = await ready();
  c.rows.contacts = c.rows.contacts.filter(({ id }) => id !== 10);
  p.message(10, 'cut short');
  await c.pass(1000);
  const q = page(c);
  q.write('contacts', { id: 10, name: 'Friend 10', blockedByViewerStatus: 0 });
  q.message(20, 'while it loaded');
  await c.pass(4000);
  await q.start();
  await c.pass(60_000);
  check('a reload loses nothing', c.said().sort(), ['Friend 10: cut short', 'Friend 20: while it loaded']);
}
{
  const { c, p } = await ready();
  p.messengerOn = false;
  p.refuse = true;
  p.message(10, 'one');
  await c.pass(1000);
  p.refuse = false;
  await c.pass(60_000);
  check('the system did not take it: told a moment later', c.said(), ['Friend 10: one']);
}
{
  const { c, p } = await ready();
  p.list = [{ id: 20 }];
  p.message(20, 'hi');
  p.write('threads', { threadKey: 10, threadType: 15 });
  p.message(10, 'hi');
  p.activity(30, 'Reacted ❤');
  await c.pass(10_000);
  for (const thread of ['20', '10', '30']) p.click(c.notices.find((notice) => notice.message.thread === thread));
  check('a click opens the chat, in the list or not', p.opened, ['row 20', '/messages/e2ee/t/10/', '/messages/t/30/']);
}

// 13. Zero polling intervals after startNews() binds
{
  const { c, p } = await ready();
  check('zero polling intervals and zero retry timers after binding', [p.chatNews.isActive(), c.intervals.size, c.timers.size], [true, 0, 0]);
}

console.log(results.join('\n'));
const failed = results.filter((line) => line.startsWith('FAIL')).length;
console.log(`chat-news: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
