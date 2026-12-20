// Pinned chats: opt-in gating (verified behaviorally against the real esbuild
// bundle!), single-account IPC load/save, live merge of server-synced mobile pins
// (threadTags bit 14) with local desktop overrides, wrapped useFilterPinnedThreads,
// list-view scoping, and reused menu cleanup.
// `node tests/pinned-chats.mjs`
import vm from 'node:vm';
import { buildInject, findCircularImports } from '../scripts/build-inject.mjs';
import { createPinnedChatsController, mergeVisibleOrder } from '../src-tauri/src/inject/features/pinned-chats.ts';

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
        if (command === 'get_pinned_chats') {
          return Promise.resolve({ status: 'ok', account: '10001', chats: { pinned: [], hidden: [], order: [] } });
        }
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
    require: (name) => {
      if (name === 'CurrentUserInitialData') return { USER_ID: '10001' };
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

function flushMicrotasks(turns = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) p = p.then(() => {});
  return p;
}

function harness({
  showPinnedChats = true,
  initialPins = { pinned: [], hidden: [], order: [] },
  userId = '10001',
  pathname = '/messages/',
  lang = 'en',
  invokeHandler = null,
  loadModulesHandler = null,
  requireHandler = null,
} = {}) {
  const invokes = [];
  const notes = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const rootChildren = [];
  const scheduledTimeouts = [];
  let nextTimerId = 1;
  let currentPath = pathname;
  let currentUid = userId;
  let currentLang = lang;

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
    require: (name) => {
      if (requireHandler) return requireHandler(name);
      throw new Error('not mocked');
    },
  };

  const rt = {
    win,
    doc,
    loc: { get pathname() { return currentPath; } },
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++;
      scheduledTimeouts.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const entry = scheduledTimeouts.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    currentUserId: () => currentUid,
    loadModules: (names) => (loadModulesHandler ? loadModulesHandler(names) : Promise.resolve()),
    invoke: (command, args) => {
      invokes.push({ command, args });
      if (invokeHandler) return invokeHandler(command, args);
      if (command === 'get_pinned_chats') {
        const account = currentUid && currentUid !== '0' ? String(currentUid) : null;
        if (!account) return Promise.resolve({ status: 'unavailable' });
        return Promise.resolve({ status: 'ok', account, chats: initialPins });
      }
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
    scheduledTimeouts,
    runNextTimeout: (minMs = -1) => {
      const next = scheduledTimeouts.find((t) => !t.cleared && t.ms >= minMs);
      if (!next) return null;
      next.cleared = true;
      next.fn();
      return next;
    },
    activeTimeouts: () => scheduledTimeouts.filter((t) => !t.cleared),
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
    'full bundle with showPinnedChats=false registers zero pinned wrapper, zero IPC reads, zero styles, zero timeouts, and zero __fmessPinned',
    capturedOff === origOff &&
      !off.invokes.some((c) => c.command === 'get_pinned_chats') &&
      !off.appended.some((el) => el?.id === 'fmess-pinned-style') &&
      off.timeouts.length === 0 &&
      off.win.__fmessPinned === undefined,
    {
      wrapped: capturedOff !== origOff,
      invokes: off.invokes,
      hasPinnedStyle: off.appended.some((el) => el?.id === 'fmess-pinned-style'),
      timeouts: off.timeouts.length,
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
      h.activeTimeouts().length === 0 &&
      h.api.wrapFactory(factory) === factory,
    {
      active: h.api.active,
      invokes: h.invokes.length,
      doc: h.docListeners.size,
      win: h.winListeners.size,
      styles: h.rootChildren.length,
      timers: h.activeTimeouts().length,
    },
  );
}

// 3. Live merge via account-tagged get_pinned_chats IPC + expectedAccount precondition on set_pinned_chats
{
  const h = harness({
    initialPins: { pinned: ['300', '400'], hidden: ['200'], order: [] },
  });
  await flushMicrotasks();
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
  await flushMicrotasks();
  const lastMove = h.invokes.at(-1);
  check(
    'movePinnedThread reorders and persists with expectedAccount precondition',
    same(
      h.api.pinnedStore.getSnapshot().map((p) => p.id),
      ['100', '400', '300'],
    ) &&
      lastMove?.command === 'set_pinned_chats' &&
      lastMove?.args?.expectedAccount === '10001' &&
      !('account' in (lastMove?.args ?? {})),
    { snap: h.api.pinnedStore.getSnapshot(), lastMove },
  );

  h.api.unpinThread('100');
  await flushMicrotasks();
  check(
    'unpinning a synced pin hides it locally',
    same(
      h.api.pinnedStore.getSnapshot().map((p) => p.id),
      ['400', '300'],
    ) && h.invokes.at(-1)?.args?.chats?.hidden?.includes('100'),
    h.invokes.at(-1),
  );

  h.api.pinThread('100');
  await flushMicrotasks();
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
  await flushMicrotasks();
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

// 10. Race A: deferred hydration blocks early edits and refreshes an open menu upon resolve
{
  let resolveHydrate = null;
  const h = harness({
    invokeHandler: (command) => {
      if (command === 'get_pinned_chats') {
        return new Promise((resolve) => { resolveHydrate = resolve; });
      }
      return Promise.resolve();
    },
  });
  h.api.setServerPins([{ id: '100', lastActivity: 1000 }]);

  const menu = new h.FakeElement('div');
  menu.setAttribute('role', 'menu');
  const native1 = new h.FakeElement('div');
  native1.setAttribute('role', 'menuitem');
  const native2 = new h.FakeElement('div');
  native2.setAttribute('role', 'menuitem');
  menu.append(native1, native2);
  h.body.append(menu);
  const row = new h.FakeElement('div');
  row.setAttribute('data-fmess-thread-id', '700');
  h.api.noteThreadMenuOpen(row);
  h.api.injectIntoNativeMenu();

  const earlyPin = h.api.pinThread('700');
  const earlyUnpin = h.api.unpinThread('100');
  const earlyMove = h.api.movePinnedThread('100', 1);
  const earlyMenuItems = menu.querySelectorAll('[data-fmess-pin-item]').length;
  const earlyWrites = h.invokes.filter((c) => c.command === 'set_pinned_chats').length;
  check(
    'before hydration completes, early edits are blocked, menu stays empty, and zero writes fire',
    !earlyPin && !earlyUnpin && !earlyMove && earlyMenuItems === 0 && earlyWrites === 0 && h.api.pinnedStore.getSnapshot().length === 0,
    { earlyPin, earlyUnpin, earlyMove, earlyMenuItems, earlyWrites, snap: h.api.pinnedStore.getSnapshot() },
  );

  resolveHydrate({
    status: 'ok',
    account: '10001',
    chats: { pinned: ['200'], hidden: ['100'], order: ['200'] },
  });
  await flushMicrotasks();
  const afterSnap = h.api.pinnedStore.getSnapshot();
  const afterMenuItems = menu.querySelectorAll('[data-fmess-pin-item]').map((el) => el.getAttribute('data-fmess-pin-item'));
  check(
    'once hydration resolves, persisted pins survive intact and open menu populates cleanly',
    same(afterSnap, [{ id: '200', source: 'local' }]) &&
      same(afterMenuItems, ['pin']) &&
      h.invokes.filter((c) => c.command === 'set_pinned_chats').length === 0,
    { afterSnap, afterMenuItems, invokes: h.invokes },
  );
}

// 11. Race B: mergeVisibleOrder preserves absent slots & rejects capacity overflow
{
  check(
    'mergeVisibleOrder keeps absent IDs between visible slots',
    same(mergeVisibleOrder(['10', '99', '20', '30'], ['10', '30', '20']), ['10', '99', '30', '20']),
    mergeVisibleOrder(['10', '99', '20', '30'], ['10', '30', '20']),
  );
  check(
    'mergeVisibleOrder keeps absent IDs before and after visible slots',
    same(mergeVisibleOrder(['88', '10', '20', '99'], ['20', '10']), ['88', '20', '10', '99']),
    mergeVisibleOrder(['88', '10', '20', '99'], ['20', '10']),
  );
  check(
    'mergeVisibleOrder preserves absent IDs when introducing newly ordered visible IDs',
    same(mergeVisibleOrder(['10', '99', '20'], ['10', '30', '20']), ['10', '99', '30', '20']),
    mergeVisibleOrder(['10', '99', '20'], ['10', '30', '20']),
  );
  const fullAbsent = Array.from({ length: 100 }, (_, i) => String(5000 + i));
  check(
    'mergeVisibleOrder returns null instead of dropping absent IDs past capacity',
    mergeVisibleOrder(fullAbsent, ['10', '20'], 100) === null,
    mergeVisibleOrder(fullAbsent, ['10', '20'], 100)?.length,
  );

  // End-to-end through movePinnedThread with absent IDs and capacity overflow
  const h = harness({
    initialPins: { pinned: ['10', '20', '30'], hidden: [], order: ['10', '99', '20', '30'] },
  });
  await flushMicrotasks();
  const moved = h.api.movePinnedThread('30', -1);
  const savedOrder = h.invokes.at(-1)?.args?.chats?.order;
  check(
    'movePinnedThread keeps absent ID 99 in its exact slot when reordering visible pins',
    moved && same(savedOrder, ['10', '99', '30', '20']),
    { moved, savedOrder },
  );

  const hCap = harness({
    initialPins: { pinned: ['10', '20'], hidden: [], order: fullAbsent },
  });
  await flushMicrotasks();
  const writesBefore = hCap.invokes.filter((c) => c.command === 'set_pinned_chats').length;
  const capMoved = hCap.api.movePinnedThread('20', -1);
  const writesAfter = hCap.invokes.filter((c) => c.command === 'set_pinned_chats').length;
  check(
    'movePinnedThread refuses capacity-overflowing reorder without truncating absent IDs',
    !capMoved && writesAfter === writesBefore,
    { capMoved, writesBefore, writesAfter },
  );
}

// 12. Race C: account lifecycle null -> A -> B -> A with out-of-order IPC responses
{
  const pendingReads = [];
  const pendingWrites = [];
  const h = harness({
    userId: null,
    invokeHandler: (command, args) =>
      new Promise((resolve) => {
        if (command === 'get_pinned_chats') pendingReads.push({ resolve });
        if (command === 'set_pinned_chats') pendingWrites.push({ args, resolve });
      }),
  });
  check('starts with zero IPC calls while account is unknown (null)', h.invokes.length === 0, h.invokes);

  // null -> A
  h.setUser('11111');
  check('transition null -> A invokes get_pinned_chats for A', pendingReads.length === 1, pendingReads.length);
  pendingReads[0].resolve({ status: 'ok', account: '11111', chats: { pinned: ['101'], hidden: [], order: [] } });
  await flushMicrotasks();
  check('A hydrates its own pins', same(h.api.pinnedStore.getSnapshot(), [{ id: '101', source: 'local' }]));

  // Start two rapid edits for A so write #1 is in flight and edit #2 is pending
  h.api.pinThread('102');
  h.api.pinThread('103');
  check('A has exactly 1 write in flight before switching to B', pendingWrites.length === 1, pendingWrites.length);
  check('A write passes expectedAccount=11111', pendingWrites[0].args?.expectedAccount === '11111', pendingWrites[0].args);

  // A -> B while A's write is in flight and A's pending write exists
  h.setUser('22222');
  check('switching A -> B clears visible pins immediately', h.api.pinnedStore.getSnapshot().length === 0);
  check('switching A -> B starts fresh get_pinned_chats for B', pendingReads.length === 2, pendingReads.length);

  // Finish A's in-flight write AFTER switching to B: A's pending edit #2 MUST be abandoned
  pendingWrites[0].resolve();
  await flushMicrotasks();
  check('stale A write completion does not flush pending A edit under B', pendingWrites.length === 1, pendingWrites.length);

  // B -> A while B's read is still pending, then resolve stale B read under A!
  h.setUser('11111');
  check('switching B -> A starts a fresh read for A', pendingReads.length === 3, pendingReads.length);
  pendingReads[1].resolve({ status: 'ok', account: '22222', chats: { pinned: ['202'], hidden: [], order: [] } });
  await flushMicrotasks();
  check('stale B response resolving under A is discarded', h.api.pinnedStore.getSnapshot().length === 0, h.api.pinnedStore.getSnapshot());

  // Resolve fresh A read
  pendingReads[2].resolve({ status: 'ok', account: '11111', chats: { pinned: ['101', '103'], hidden: [], order: [] } });
  await flushMicrotasks();
  check(
    'fresh A response restores A cleanly',
    same(h.api.pinnedStore.getSnapshot().map((p) => p.id), ['101', '103']),
    h.api.pinnedStore.getSnapshot(),
  );
}

// 13. Race C: unavailable cookie & mismatched account retry with bounded backoff
{
  let mode = 'unavailable';
  const h = harness({
    userId: '10001',
    invokeHandler: (command) => {
      if (command !== 'get_pinned_chats') return Promise.resolve();
      if (mode === 'unavailable') return Promise.resolve({ status: 'unavailable' });
      if (mode === 'mismatch') return Promise.resolve({ status: 'ok', account: '99999', chats: { pinned: ['999'], hidden: [], order: [] } });
      if (mode === 'error') return Promise.reject(new Error('ipc down'));
      return Promise.resolve({ status: 'ok', account: '10001', chats: { pinned: ['333'], hidden: [], order: [] } });
    },
  });
  await flushMicrotasks();
  check('unavailable response never enables writes or promotes empty state', !h.api.pinThread('444') && !h.api.splashReady());

  // First retry sees mismatched account
  mode = 'mismatch';
  const retry1 = h.runNextTimeout(200);
  await flushMicrotasks();
  check('unavailable schedules backoff retry (200ms) and rejects mismatched account', retry1?.ms === 200 && !h.api.pinThread('444'), { retry1 });

  // Second retry sees IPC error
  mode = 'error';
  const retry2 = h.runNextTimeout(500);
  await flushMicrotasks();
  check('mismatch schedules backoff retry (500ms) and rejects IPC error', retry2?.ms === 500 && !h.api.pinThread('444'), { retry2 });

  // Third retry succeeds when cookie catches up
  mode = 'ok';
  const retry3 = h.runNextTimeout(1000);
  await flushMicrotasks();
  check(
    'recovers and hydrates once cookie matches JS USER_ID',
    retry3?.ms === 1000 && same(h.api.pinnedStore.getSnapshot(), [{ id: '333', source: 'local' }]),
    { retry3, snap: h.api.pinnedStore.getSnapshot() },
  );

  // Bounded retries stop after 8 attempts on persistent unavailable
  const hBound = harness({
    userId: '10001',
    invokeHandler: (command) =>
      command === 'get_pinned_chats' ? Promise.resolve({ status: 'unavailable' }) : Promise.resolve(),
  });
  await flushMicrotasks();
  for (let i = 0; i < 15; i += 1) {
    if (!hBound.runNextTimeout(0)) break;
    await flushMicrotasks();
  }
  const hydrateCalls = hBound.invokes.filter((c) => c.command === 'get_pinned_chats').length;
  check('hydration retries are bounded to 8 total attempts', hydrateCalls === 8 && !hBound.api.pinThread('555'), { hydrateCalls });
}

// 14. Race A: serialized persistence coalesces rapid mutations to 1 in-flight + 1 pending
{
  const writes = [];
  const h = harness({
    invokeHandler: (command, args) => {
      if (command === 'get_pinned_chats') {
        return Promise.resolve({ status: 'ok', account: '10001', chats: { pinned: [], hidden: [], order: [] } });
      }
      return new Promise((resolve) => writes.push({ args, resolve }));
    },
  });
  await flushMicrotasks();
  h.api.pinThread('10');
  h.api.pinThread('20');
  h.api.pinThread('30');
  check('rapid mutations keep only 1 set_pinned_chats in flight', writes.length === 1 && same(writes[0].args.chats.pinned, ['10']), writes);
  writes[0].resolve();
  await flushMicrotasks();
  check(
    'completing write #1 coalesces intermediate edit #2 and sends latest snapshot #3',
    writes.length === 2 && same(writes[1].args.chats.pinned, ['10', '20', '30']) && writes[1].args.expectedAccount === '10001',
    writes.map((w) => w.args),
  );
  writes[1].resolve();
  await flushMicrotasks();
  check('no extra writes fire after queue drains', writes.length === 2, writes.length);
}

// 15. Race C: single-flight server reads, stale read rejection, and session-scoped row settlement
{
  let tableCb = null;
  const queryResolvers = [];
  const db = {
    tables: {
      threads: {
        index: () => ({}),
      },
    },
  };
  const ReQL = {
    fromTableDescending: () => ({ take: () => ({}) }),
    fromTableAscending: () => ({
      take: () => ({}),
      subscribe: (cb) => { tableCb = cb; },
    }),
    toArrayAsync: () => new Promise((resolve) => queryResolvers.push({ resolve })),
  };
  const h = harness({
    initialPins: { pinned: [], hidden: [], order: [] },
    requireHandler: (name) => {
      if (name === 'ReQL') return ReQL;
      if (name === 'LSDatabaseSingleton') return { LSDatabaseSingleton: Promise.resolve(db) };
      if (name === 'MWLSPinnedThreadUtils') return { isPinnedThread: (tags) => Array.isArray(tags) && (tags[1] & 16384) !== 0 };
      throw new Error('not mocked');
    },
  });
  await flushMicrotasks();
  check('starts initial server read once DB loads', queryResolvers.length === 1 && typeof tableCb === 'function', { q: queryResolvers.length, sub: typeof tableCb });

  // Fire 4 overlapping subscription updates while read #1 is still in flight
  tableCb();
  tableCb();
  tableCb();
  tableCb();
  check('overlapping table updates coalesce into single-flight (still 1 in flight)', queryResolvers.length === 1, queryResolvers.length);

  // Finish read #1 -> exactly 1 follow-up read #2 starts
  queryResolvers[0].resolve([{ folderName: 'inbox', parentThreadKey: [0, 0], threadKey: [0, 100], threadTags: [0, 16384], lastActivityTimestampMs: [0, 1000] }]);
  await flushMicrotasks();
  check('completing read #1 runs exactly 1 coalesced follow-up read', queryResolvers.length === 2, queryResolvers.length);

  // Switch account A -> B while read #2 (for A) is still in flight
  h.setUser('20002');
  check('switching account starts fresh read #3 for B immediately', queryResolvers.length === 3, queryResolvers.length);

  // Resolve stale read #2 (for A) AFTER switching to B -> must be discarded!
  queryResolvers[1].resolve([{ folderName: 'inbox', parentThreadKey: [0, 0], threadKey: [0, 999], threadTags: [0, 16384], lastActivityTimestampMs: [0, 9000] }]);
  await flushMicrotasks();
  check('stale server read from A does not leak into B or settle B', h.api.pinnedStore.getSnapshot().length === 0 && !h.api.splashReady());

  // Resolve read #3 (for B) with empty rows (and non-empty rows -> settled)
  queryResolvers[2].resolve([{ folderName: 'inbox', parentThreadKey: [0, 0], threadKey: [0, 200], threadTags: [0, 0], lastActivityTimestampMs: [0, 2000] }]);
  await flushMicrotasks();
  check('confirmed empty server+local state for B makes splashReady() true', h.api.splashReady());

  // Session-scoped React row settlement cleanup
  const rowEffects = [];
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    createContext: (val) => ({ _val: val }),
    useContext: () => true,
    useSyncExternalStore: (_sub, snap) => snap(),
    useLayoutEffect: (fn, deps) => rowEffects.push({ fn, deps }),
    useMemo: (fn) => fn(),
    Suspense: () => null,
    Component: class {},
  };
  const hSettle = harness({
    initialPins: { pinned: ['555'], hidden: [], order: [] },
    requireHandler: (name) => {
      if (name === 'ReQL') return ReQL;
      if (name === 'LSDatabaseSingleton') return { LSDatabaseSingleton: Promise.resolve(db) };
      if (name === 'MWLSPinnedThreadUtils') return { isPinnedThread: () => false };
      throw new Error('not mocked');
    },
  });
  // Render PinnedRow under account 10001 with pin 555
  const hSettleParts = hSettle.api.createPinnedParts((name) => {
    if (name === 'react') return fakeReact;
    if (name === 'I64') return { of_string: (s) => s, to_string: (v) => String(v), equal: (a, b) => a === b };
    if (name === 'ReQL') return { fromTableAscending: () => ({ getKeyRange: () => ({}) }) };
    if (name === 'ReQLSuspense') return { useFirst: () => null };
    if (name === 'useReStore') return () => ({ tables: { threads: {} } });
    if (name === 'MWThreadListItem.react') return () => null;
    if (name === 'MWThreadKey.react') return { MWThreadKeyProvider: () => null };
    if (name === 'CometTransientDialogProvider.react') return () => null;
    return null;
  });
  await flushMicrotasks();
  queryResolvers.at(-1).resolve([{ folderName: 'inbox', parentThreadKey: [0, 0], threadKey: [0, 999], threadTags: [0, 0], lastActivityTimestampMs: [0, 1] }]);
  await flushMicrotasks();
  check('splashReady is false before pinned row 555 settles', !hSettle.api.splashReady());

  const treeA = hSettleParts.Section({});
  const pinnedRowElA = treeA.props.children[0].props.children[0].props.children[0];
  rowEffects.length = 0;
  pinnedRowElA.type(pinnedRowElA.props);
  const cleanupA = rowEffects[0].fn();
  check('splashReady becomes true once row 555 settles for account A', hSettle.api.splashReady());

  // Switch to account B which also has pin 555
  hSettle.setUser('20002');
  await flushMicrotasks();
  queryResolvers.at(-1).resolve([{ folderName: 'inbox', parentThreadKey: [0, 0], threadKey: [0, 999], threadTags: [0, 0], lastActivityTimestampMs: [0, 1] }]);
  await flushMicrotasks();
  const treeB = hSettleParts.Section({});
  const pinnedRowElB = treeB.props.children[0].props.children[0].props.children[0];
  rowEffects.length = 0;
  pinnedRowElB.type(pinnedRowElB.props);
  rowEffects[0].fn();
  check('splashReady is true for account B once row 555 settles', hSettle.api.splashReady());

  // Now run stale unmount cleanup from account A -> MUST NOT decrement account B's settled count!
  cleanupA();
  check('unmounting account A row never decrements account B settledRows count', hSettle.api.splashReady());
}

// 16. Race D: splash readiness distinguishes unknown USER_ID=null from explicit logout USER_ID=0
{
  const hUnknown = harness({ userId: null });
  check(
    'splashReady returns false when USER_ID is null/unknown and schedules bounded retry',
    !hUnknown.api.splashReady() && hUnknown.activeTimeouts().length === 1,
    { ready: hUnknown.api.splashReady(), timers: hUnknown.activeTimeouts() },
  );

  const hLogout = harness({ userId: '0' });
  check(
    'splashReady returns true when USER_ID is explicitly "0" and schedules no account retry',
    hLogout.api.splashReady() && hLogout.activeTimeouts().length === 0,
    { ready: hLogout.api.splashReady(), timers: hLogout.activeTimeouts() },
  );
}

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
