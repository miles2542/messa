// Unit tests for ReQL-backed Messenger notification_settings sync and fallback
// polling in src-tauri/src/inject/facebook/prefs.ts.
// `node tests/prefs-reql.mjs`
import assert from 'node:assert/strict';
import { createSoundController, installMessengerPrefs } from '../src-tauri/src/inject/facebook/prefs.ts';

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.message || String(err)}`);
  }
}

function makeHarness({ reqlAvailable = true, initialHidden = false } = {}) {
  const prevMatchMedia = globalThis.matchMedia;
  const prevMO = globalThis.MutationObserver;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };

  let now = 1000;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const invoked = [];
  let subscribeCb = null;
  let muteUntil = 0;

  const doc = {
    hidden: initialHidden,
    documentElement: {
      classList: { contains: () => false },
      hasAttribute: () => false,
      toggleAttribute: () => false,
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
  };

  const modules = {
    CometDarkMode: {
      getDarkModeSetting: () => 'DISABLED',
      onDarkModeChange: () => {},
    },
    LSDatabaseSingleton: {
      LSDatabaseSingleton: Promise.resolve({
        tables: {
          notification_settings: {
            get: async () => ({ globalMuteUntil: [0, muteUntil] }),
          },
        },
      }),
    },
    ReQL: {
      fromTableAscending: () => ({
        subscribe: (cb) => {
          subscribeCb = cb;
          return () => {
            subscribeCb = null;
          };
        },
      }),
    },
    MessengerNotificationsWriter: { updateMute: () => {} },
  };

  const win = {
    opener: null,
    __TAURI_INTERNALS__: {
      invoke: async (cmd, payload) => {
        invoked.push({ cmd, payload });
      },
    },
    addEventListener(type, fn) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    require(name) {
      if (!reqlAvailable && name === 'ReQL') throw new Error('ReQL unavailable');
      return modules[name];
    },
  };

  const rt = {
    win,
    doc,
    withRoot: (fn) => fn(doc.documentElement),
    currentUserId: () => '12345',
    loadModules: async (names) => {
      if (!reqlAvailable && names.includes('ReQL')) throw new Error('ReQL unavailable');
    },
    setTimeout: (fn, ms = 0) => {
      const id = nextId++;
      timeouts.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      timeouts.delete(id);
    },
    setInterval: (fn, ms = 0) => {
      const id = nextId++;
      intervals.set(id, { at: now + ms, every: ms, fn });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
    },
  };

  const soundController = createSoundController({
    HTMLMediaElementCtor: class { play() {} pause() {} },
    HTMLAudioElementCtor: class {},
    AudioContextCtor: class {},
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }),
    navigatorObj: { platform: 'Win32' },
    setTimeoutFn: rt.setTimeout,
    isMuted: () => false,
    getSoundsOn: () => true,
  });

  const handle = installMessengerPrefs(rt, { soundController });

  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };

  const advance = async (ms) => {
    const end = now + ms;
    while (true) {
      await settle();
      let next = null;
      for (const [id, entry] of timeouts) {
        if (entry.at <= end && (!next || entry.at < next.entry.at)) next = { kind: 't', id, entry };
      }
      for (const [id, entry] of intervals) {
        if (entry.at <= end && (!next || entry.at < next.entry.at)) next = { kind: 'i', id, entry };
      }
      if (!next) break;
      now = next.entry.at;
      if (next.kind === 't') {
        timeouts.delete(next.id);
        next.entry.fn();
      } else {
        next.entry.at += next.entry.every;
        next.entry.fn();
      }
    }
    now = end;
    await settle();
  };

  const fireLoad = async () => {
    for (const fn of winListeners.get('load') ?? []) fn();
    await settle();
  };

  const cleanup = () => {
    globalThis.matchMedia = prevMatchMedia;
    globalThis.MutationObserver = prevMO;
  };

  return {
    doc,
    handle,
    invoked,
    intervals,
    fireLoad,
    advance,
    setMuteUntil: (v) => {
      muteUntil = v;
    },
    fireReqlChange: () => subscribeCb?.(),
    hasSubscription: () => typeof subscribeCb === 'function',
    cleanup,
  };
}

await test('ReQL notification_settings subscription replaces 120s interval and updates while hidden', async () => {
  const h = makeHarness({ reqlAvailable: true, initialHidden: true });
  try {
    await h.fireLoad();
    assert.equal(h.hasSubscription(), true, 'ReQL subscription attached on load');
    assert.equal(h.intervals.size, 0, '0 setInterval timers allocated when ReQL binds');

    await h.advance(2100);
    assert.equal(h.handle.isMuted(), false);

    // Remote mute update arrives while window is hidden to tray.
    h.setMuteUntil(Math.floor(Date.now() / 1000) + 3600);
    h.fireReqlChange();
    await h.advance(600);

    assert.equal(h.handle.isMuted(), true, 'tray-hidden ReQL update refreshes mute state');
    assert.ok(
      h.invoked.some((c) => c.cmd === 'sync_messenger_prefs' && c.payload?.prefs?.muteUntil > 0),
      'sync_messenger_prefs invoked with updated muteUntil while hidden',
    );
    assert.equal(h.intervals.size, 0, 'still 0 setInterval timers after hidden update');
  } finally {
    h.cleanup();
  }
});

await test('falls back to 120s interval only after ReQL retries exhaust', async () => {
  const h = makeHarness({ reqlAvailable: false });
  try {
    await h.fireLoad();
    assert.equal(h.intervals.size, 0, 'no fallback interval before retries exhaust');
    await h.advance(31_000);
    assert.equal(h.intervals.size, 1, 'fallback interval starts after 10 failed retries');
  } finally {
    h.cleanup();
  }
});

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
