// Pinned chats: opt-in gating (verified behaviorally against the real esbuild
// bundle!), single-account IPC load/save, live merge of server-synced mobile pins
// (threadTags bit 14) with local desktop overrides, wrapped useFilterPinnedThreads,
// list-view scoping, and reused menu cleanup.
// `node tests/pinned-chats.mjs`
import vm from 'node:vm';
import { buildInject, findCircularImports } from '../scripts/build-inject.mjs';
import { createPinnedChatsController } from '../src-tauri/src/inject/features/pinned-chats.ts';

function runBundleSmoke({ showPinnedChats }) {
  const invokes = [];
  const docListeners = [];
  const winListeners = [];
  const intervals = [];
  const timeouts = [];
  const appended = [];

  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.style = { setProperty() {}, removeProperty() {} };
      this.dataset = {};
      this.classList = { add() {}, remove() {}, contains: () => false };
      this.attrs = new Map();
      this.children = [];
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    toggleAttribute(k, force) {
      const next = force === undefined ? !this.attrs.has(k) : Boolean(force);
      if (next) this.attrs.set(k, '');
      else this.attrs.delete(k);
      return next;
    }
    append(...nodes) { appended.push(...nodes); }
    attachShadow() { return { append() {} }; }
    remove() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    addEventListener() {}
    getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }; }
  }

  const root = new FakeElement('html');
  const body = new FakeElement('body');
  const doc = {
    documentElement: root,
    head: new FakeElement('head'),
    body,
    styleSheets: [],
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createDocumentFragment: () => ({ children: [], append() {} }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn, opts) => docListeners.push({ type, fn, opts }),
    removeEventListener: () => {},
    dispatchEvent: () => true,
    hasFocus: () => true,
  };

  class FakeSocket extends EventTarget {
    send() {}
  }
  class FakeMediaElement {
    play() { return Promise.resolve(); }
    pause() {}
  }
  class FakeMessagePort {
    postMessage() {}
  }
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    top: null,
    opener: null,
    innerWidth: 1200,
    innerHeight: 800,
    __fmessDebug: true,
    __fmessSettings: { showPinnedChats, lang: 'en' },
    __TAURI_INTERNALS__: {
      invoke(command, args) {
        invokes.push({ command, args });
        if (command === 'get_pinned_chats') return Promise.resolve({ pinned: [], hidden: [], order: [] });
        return Promise.resolve();
      },
    },
    WebSocket: FakeSocket,
    setTimeout: (fn, ms) => {
      const id = timeouts.push({ fn, ms });
      return id;
    },
    clearTimeout: () => {},
    setInterval: (fn, ms) => {
      const id = intervals.push({ fn, ms });
      return id;
    },
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener: (type, fn, opts) => winListeners.push({ type, fn, opts }),
    removeEventListener: () => {},
    getSelection: () => null,
    getComputedStyle: () => ({ getPropertyValue: () => '', overflowY: 'visible', position: 'static' }),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    require: () => {
      throw new Error('not loaded');
    },
  };
  win.top = win;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: { pathname: '/messages/', href: 'https://www.facebook.com/messages/', reload() {} },
    history: { pushState() {}, replaceState() {}, back() {} },
    navigator: { platform: 'Win32', onLine: true, permissions: { query: async () => ({ state: 'prompt' }) } },
    performance: { now: () => 1000 },
    sessionStorage: { getItem: () => null, setItem() {} },
    localStorage: { getItem: () => null, setItem() {} },
    Element: FakeElement,
    Node: FakeElement,
    HTMLElement: FakeElement,
    HTMLImageElement: FakeElement,
    HTMLMediaElement: FakeMediaElement,
    HTMLAudioElement: FakeMediaElement,
    AudioContext: class AudioContext {},
    WebSocket: FakeSocket,
    MessagePort: FakeMessagePort,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    DOMParser: class DOMParser {},
    DataTransfer: class DataTransfer {},
    ClipboardEvent: class ClipboardEvent {},
    EventTarget,
    Event,
    KeyboardEvent: class KeyboardEvent {},
    MouseEvent: class MouseEvent {},
    PopStateEvent: class PopStateEvent {},
    MutationObserver: FakeMutationObserver,
    AbortController,
    URL,
    Blob,
    matchMedia: win.matchMedia,
    getComputedStyle: win.getComputedStyle,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    fetch: async () => ({ ok: false }),
    console,
  });

  return { win, ctx, invokes, docListeners, winListeners, intervals, timeouts, appended };
}

function harness({
  showPinnedChats = true,
  initialPins = { pinned: [], hidden: [], order: [] },
  userId = '10001',
  pathname = '/messages/',
  lang = 'en',
} = {}) {
  const invokes = [];
  const notes = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let currentPath = pathname;
  let currentUid = userId;
  let currentLang = lang;
  const rootChildren = [];

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentElement = null;
      this.className = '';
      this._text = '';
      this.listeners = new Map();
      this.isConnected = true;
      this._box = { width: 240, height: 180, left: 0, top: 0 };
    }
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text;
    }
    set textContent(v) {
      this._text = String(v ?? '');
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) {
      return this.attrs.has(k);
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof FakeFragment) {
          this.append(...n.children);
          continue;
        }
        n.parentElement = this;
        this.children.push(n);
      }
    }
    insertBefore(node, ref) {
      const list = node instanceof FakeFragment ? node.children : [node];
      const idx = ref ? this.children.indexOf(ref) : -1;
      for (const n of list) n.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, ...list);
      else this.children.unshift(...list);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
      this.isConnected = false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    click() {
      const ev = { preventDefault() {}, stopPropagation() {} };
      for (const fn of this.listeners.get('click') ?? []) fn(ev);
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '[role="main"]' && cur.getAttribute('role') === 'main') return cur;
        if (sel === '[data-fmess-thread-id]' && cur.hasAttribute('data-fmess-thread-id')) return cur;
        if (sel === '[role="button"][aria-haspopup="menu"]' && cur.getAttribute('role') === 'button' && cur.getAttribute('aria-haspopup') === 'menu') return cur;
        if (sel.includes('[role="row"]') && cur.getAttribute('role') === 'row') return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    getBoundingClientRect() {
      return this._box;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (el) => {
        for (const child of el.children) {
          if (matches(child, sel)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }
  }
  class FakeFragment {
    constructor() {
      this.children = [];
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
  }
  function matches(el, sel) {
    if (sel === '[role="menuitem"]') return el.getAttribute('role') === 'menuitem';
    if (sel === '[data-fmess-pin-item]') return el.hasAttribute('data-fmess-pin-item');
    if (sel === 'a[href*="/t/"]') return el.tagName === 'A' && (el.getAttribute('href') ?? '').includes('/t/');
    if (sel.startsWith('[role="menu"]')) {
      return el.getAttribute('role') === 'menu' && el.getAttribute('data-fmess-ui') !== 'reactions' && el.id !== 'fmess-pinned-fallback-menu';
    }
    return false;
  }

  const body = new FakeElement('body');
  const doc = {
    body,
    documentElement: new FakeElement('html'),
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createDocumentFragment: () => new FakeFragment(),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent: () => true,
  };

  const win = {
    opener: null,
    innerWidth: 1200,
    innerHeight: 800,
    __fmessDebug: true,
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    require: () => {
      throw new Error('not mocked');
    },
  };

  const rt = {
    win,
    doc,
    loc: { get pathname() { return currentPath; } },
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    currentUserId: () => currentUid,
    loadModules: () => Promise.resolve(),
    invoke: (command, args) => {
      invokes.push({ command, args });
      if (command === 'get_pinned_chats') return Promise.resolve(initialPins);
      return Promise.resolve();
    },
    withRoot: (cb) => cb({ append: (el) => rootChildren.push(el) }),
    getLocale: () => currentLang,
    say: (en, vi) => (currentLang === 'vi' ? vi : en),
    note: (kind, parts) => notes.push({ kind, parts }),
  };

  const api = createPinnedChatsController(rt, {
    enabled: showPinnedChats,
    onChatsPage: () => /^\/messages(\/|$)/.test(currentPath),
    ElementCtor: FakeElement,
    NodeCtor: FakeElement,
    KeyboardEventCtor: class KeyboardEvent {},
    MutationObserverCtor: class MutationObserver {
      observe() {}
      disconnect() {}
    },
  });

  return {
    api,
    invokes,
    notes,
    docListeners,
    winListeners,
    rootChildren,
    document: doc,
    body,
    FakeElement,
    setPath: (p) => { currentPath = p; },
    setUser: (u) => { currentUid = u; api.recompute?.(); },
    setLang: (l) => { currentLang = l; },
    fireDoc: (type, event) => {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
  };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. Real esbuild bundle: acyclic graph + behavioral opt-in gating
{
  const { code, metafile } = await buildInject();
  const cycles = findCircularImports(metafile);
  check('esbuild inject bundle has zero circular imports', cycles.length === 0, cycles);

  const off = runBundleSmoke({ showPinnedChats: false });
  vm.runInContext(code, off.ctx);
  let offFactoryCalled = false;
  const origOff = () => { offFactoryCalled = true; return 'orig'; };
  let capturedOff = null;
  off.win.__d = (_name, _deps, factory) => { capturedOff = factory; };
  off.win.__d('MWThreadList.react', [], origOff);
  check(
    'full bundle with showPinnedChats=false registers zero pinned wrapper, zero IPC reads, zero styles, and zero __fmessPinned',
    capturedOff === origOff &&
      !off.invokes.some((c) => c.command === 'get_pinned_chats') &&
      !off.appended.some((el) => el?.id === 'fmess-pinned-style') &&
      off.win.__fmessPinned === undefined,
    {
      wrapped: capturedOff !== origOff,
      invokes: off.invokes,
      hasPinnedStyle: off.appended.some((el) => el?.id === 'fmess-pinned-style'),
      hasDebugApi: Boolean(off.win.__fmessPinned),
    },
  );
  capturedOff();
  check('original MWThreadList factory runs untouched when disabled', offFactoryCalled);

  const on = runBundleSmoke({ showPinnedChats: true });
  vm.runInContext(code, on.ctx);
  const origOn = () => 'orig';
  let capturedOn = null;
  on.win.__d = (_name, _deps, factory) => { capturedOn = factory; };
  on.win.__d('MWThreadList.react', [], origOn);
  check(
    'full bundle with showPinnedChats=true wraps MWThreadList.react and loads pins',
    capturedOn !== origOn &&
      on.invokes.some((c) => c.command === 'get_pinned_chats') &&
      on.appended.some((el) => el?.id === 'fmess-pinned-style') &&
      Boolean(on.win.__fmessPinned),
    {
      wrapped: capturedOn !== origOn,
      invokes: on.invokes,
      hasPinnedStyle: on.appended.some((el) => el?.id === 'fmess-pinned-style'),
    },
  );
}

// 2. Opt-in off directly on controller: zero listeners, zero styles, zero invokes, untouched factory
{
  const h = harness({ showPinnedChats: false });
  const factory = () => 'orig';
  check(
    'when showPinnedChats is false, controller registers nothing and leaves factory untouched',
    !h.api.active &&
      h.invokes.length === 0 &&
      h.docListeners.size === 0 &&
      h.winListeners.size === 0 &&
      h.rootChildren.length === 0 &&
      h.api.wrapFactory(factory) === factory,
    { active: h.api.active, invokes: h.invokes.length, doc: h.docListeners.size, win: h.winListeners.size, styles: h.rootChildren.length },
  );
}

// 3. Live merge via get_pinned_chats IPC + set_pinned_chats without account arg
{
  const h = harness({
    initialPins: { pinned: ['300', '400'], hidden: ['200'], order: [] },
  });
  await Promise.resolve();
  await Promise.resolve();
  check('loads active account pins via get_pinned_chats', h.invokes[0]?.command === 'get_pinned_chats', h.invokes[0]);

  h.api.setServerPins([
    { id: '100', lastActivity: 5000 },
    { id: '200', lastActivity: 4000 },
    { id: '300', lastActivity: 3000 },
  ]);
  const snap = h.api.pinnedStore.getSnapshot();
  check(
    'merges synced mobile pins with local pins, hides locally hidden synced pin, deduplicates upgrades',
    same(snap, [
      { id: '100', source: 'synced' },
      { id: '300', source: 'synced' },
      { id: '400', source: 'local' },
    ]),
    snap,
  );

  h.api.movePinnedThread('400', -1);
  const lastMove = h.invokes.at(-1);
  check(
    'movePinnedThread reorders and persists without passing account arg',
    same(
      h.api.pinnedStore.getSnapshot().map((p) => p.id),
      ['100', '400', '300'],
    ) &&
      lastMove?.command === 'set_pinned_chats' &&
      !('account' in (lastMove?.args ?? {})),
    { snap: h.api.pinnedStore.getSnapshot(), lastMove },
  );

  h.api.unpinThread('100');
  check(
    'unpinning a synced pin hides it locally',
    same(
      h.api.pinnedStore.getSnapshot().map((p) => p.id),
      ['400', '300'],
    ) && h.invokes.at(-1)?.args?.chats?.hidden?.includes('100'),
    h.invokes.at(-1),
  );

  h.api.pinThread('100');
  check(
    'pinning a locally hidden synced pin restores it as synced',
    h.api.pinnedStore.getSnapshot().some((p) => p.id === '100' && p.source === 'synced') &&
      !h.invokes.at(-1)?.args?.chats?.hidden?.includes('100'),
    h.api.pinnedStore.getSnapshot(),
  );
}

// 4. Logged-out state (USER_ID=0) clears effective pins
{
  const h = harness({ initialPins: { pinned: ['555'], hidden: [], order: [] } });
  await Promise.resolve();
  await Promise.resolve();
  check('logged-in account sees its pins', h.api.pinnedStore.getSnapshot().length === 1);
  h.setUser('0');
  check('logged-out (USER_ID=0) hides all pins', h.api.pinnedStore.getSnapshot().length === 0);
}

// 5. Wrapping useFilterPinnedThreads calls original first and layers our filter
{
  const h = harness({ initialPins: { pinned: ['100'], hidden: [], order: [] } });
  await Promise.resolve();
  await Promise.resolve();
  let originalCalledWith = null;
  const fakeReact = {
    createElement: () => null,
    createContext: (val) => ({ _val: val }),
    useContext: () => true,
    useSyncExternalStore: (_sub, snap) => snap(),
    useLayoutEffect: (fn) => fn(),
    useMemo: (fn) => fn(),
    Suspense: () => null,
    Component: class {},
  };
  const parts = h.api.createPinnedParts((name) => {
    if (name === 'react') return fakeReact;
    if (name === 'I64') return { of_string: (s) => s, to_string: (v) => String(v), equal: (a, b) => a === b };
    if (name === 'ReQL') return { fromTableAscending: () => ({}) };
    if (name === 'ReQLSuspense') return { useFirst: () => null };
    if (name === 'useReStore') return () => ({});
    if (name === 'MWThreadListItem.react') return () => null;
    if (name === 'MWThreadKey.react') return { MWThreadKeyProvider: () => null };
    if (name === 'CometTransientDialogProvider.react') return () => null;
    return null;
  });
  const originalUtils = {
    useFilterPinnedThreads(arg) {
      originalCalledWith = arg;
      return (thread) => !thread.excludedByOriginal;
    },
  };
  const patched = parts.utils(originalUtils);
  const filter = patched.useFilterPinnedThreads('ctx-arg');
  check(
    'wrapped useFilterPinnedThreads calls original hook first and layers pinned filter',
    originalCalledWith === 'ctx-arg' &&
      filter({ threadKey: '100', excludedByOriginal: false }) === false &&
      filter({ threadKey: '200', excludedByOriginal: true }) === false &&
      filter({ threadKey: '200', excludedByOriginal: false }) === true,
    { originalCalledWith },
  );
  const noHook = { other: 1 };
  check('utils returns original untouched when useFilterPinnedThreads is missing', parts.utils(noHook) === noHook);
}

// 6. List-view scoping (All inbox vs filter tabs vs archived/requests)
{
  const h = harness();
  const idStr = (v) => String(v);
  check('inbox All tab (filter=0) allows pins', h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: 0 }, idStr));
  check('inbox All tab (filter=null) allows pins', h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: null }, idStr));
  check('Unread/Groups tab (filter!=0) disables pins', !h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: 2 }, idStr));
  check('customThreadFilter disables pins', !h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: 0, customThreadFilter: () => true }, idStr));
  check('non-inbox lsEntryPoint disables pins', !h.api.isPinnedListView({ lsEntryPoint: 'archivedThreadList', filter: 0 }, idStr));
  h.setPath('/messages/archived/t/123/');
  check('/messages/archived/ route disables pins', !h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: 0 }, idStr));
  h.setPath('/messages/requests/');
  check('/messages/requests/ route disables pins', !h.api.isPinnedListView({ lsEntryPoint: 'inboxThreadList', filter: 0 }, idStr));
}

// 7. Server bit-14 detection
{
  const h = harness();
  check('detects bit 14 on [0, 16384]', h.api.isServerPinnedThread({ threadTags: [0, 16384] }));
  check('detects bit 14 on [0, 53259]', h.api.isServerPinnedThread({ threadTags: [0, 53259] }));
  check('rejects unpinned [0, 37003]', !h.api.isServerPinnedThread({ threadTags: [0, 37003] }));
  check('rejects [0, 0]', !h.api.isServerPinnedThread({ threadTags: [0, 0] }));
}

// 8. Reused native [role="menu"] cleanup on close, non-inbox route, and keyboard open
{
  const h = harness({ initialPins: { pinned: ['901'], hidden: [], order: [] } });
  await Promise.resolve();
  await Promise.resolve();
  h.api.setServerPins([{ id: '900', lastActivity: 1000 }]);

  const menu = new h.FakeElement('div');
  menu.setAttribute('role', 'menu');
  const native1 = new h.FakeElement('div');
  native1.setAttribute('role', 'menuitem');
  const native2 = new h.FakeElement('div');
  native2.setAttribute('role', 'menuitem');
  menu.append(native1, native2);
  h.body.append(menu);

  const rowA = new h.FakeElement('div');
  rowA.setAttribute('role', 'row');
  rowA.setAttribute('data-fmess-thread-id', '900');
  const btnA = new h.FakeElement('div');
  btnA.setAttribute('role', 'button');
  btnA.setAttribute('aria-haspopup', 'menu');
  rowA.append(btnA);

  h.fireDoc('keydown', { key: 'Enter', target: btnA });
  h.api.injectIntoNativeMenu();
  const itemsA = menu.querySelectorAll('[data-fmess-pin-item]').map((el) => el.textContent);
  check('keyboard Enter on menu trigger injects pin items', same(itemsA, ['Hide pin (this device)', 'Move pin down']), itemsA);

  h.fireDoc('keydown', { key: 'Escape', target: menu });
  check('Escape strips injected pin items from menu', menu.querySelectorAll('[data-fmess-pin-item]').length === 0);

  h.setLang('vi');
  const rowC = new h.FakeElement('div');
  rowC.setAttribute('data-fmess-thread-id', '901');
  h.api.noteThreadMenuOpen(rowC);
  h.api.injectIntoNativeMenu();
  const itemsC = menu.querySelectorAll('[data-fmess-pin-item]').map((el) => el.textContent);
  check('reused menu updates for Vietnamese language', same(itemsC, ['Bỏ ghim đoạn chat', 'Đưa ghim lên']), itemsC);

  h.setPath('/messages/archived/');
  h.api.noteThreadMenuOpen(rowC);
  check('archived route strips stale pin items from reused menu', menu.querySelectorAll('[data-fmess-pin-item]').length === 0);
}

// 9. Stale hidden id offers normal local pin
{
  const h = harness({ initialPins: { pinned: [], hidden: ['500'], order: [] } });
  await Promise.resolve();
  await Promise.resolve();
  h.api.setServerPins([]);
  const specs = h.api.pinMenuSpecFor('500').map((s) => s.action);
  check('stale hidden id offers local pin instead of restore', same(specs, ['pin']), specs);
  h.api.pinThread('500');
  const snap = h.api.pinnedStore.getSnapshot();
  check(
    'pinning stale hidden id pins locally and removes it from hidden',
    same(snap, [{ id: '500', source: 'local' }]) && !h.invokes.at(-1)?.args?.chats?.hidden?.includes('500'),
    { snap, last: h.invokes.at(-1) },
  );
}

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
