// Pinned chats: opt-in gating, single-account IPC load/save, live merge of
// server-synced mobile pins (threadTags bit 14) with local desktop overrides,
// wrapped useFilterPinnedThreads, list-view scoping, and reused menu cleanup.
// `node tests/pinned-chats.mjs`
import { readdirSync, readFileSync } from 'node:fs';

const injectDir = new URL('../src-tauri/src/inject/', import.meta.url);
const script = readdirSync(injectDir)
  .filter((name) => name.endsWith('.js'))
  .sort()
  .map((name) => readFileSync(new URL(name, injectDir), 'utf8').replace(/\r\n/g, '\n'))
  .join('');

const pinnedPart = readFileSync(new URL('../src-tauri/src/inject/17-pinned-chats.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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
  const document = {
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

  const window = {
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

  const wrappedFn = new Function(
    'window',
    'document',
    'location',
    'Element',
    'Node',
    'KeyboardEvent',
    'MutationObserver',
    'setTimeout',
    'clearTimeout',
    'showPinnedChats',
    'LIST_PANE',
    'onChatsPage',
    'currentUserId',
    'int64',
    'loadModules',
    'moduleFunction',
    'invoke',
    'withRoot',
    'say',
    'note',
    'initialLang',
    `let language = initialLang;
    let __exported = null;
    ${pinnedPart.replace(
      '  if (window.__fmessDebug) {',
      `  __exported = {
        pinnedStore,
        computeEffectivePins,
        normalizeAccountPins,
        pinThread,
        unpinThread,
        movePinnedThread,
        isPinnedListView,
        isServerPinnedThread,
        createPinnedParts,
        pinMenuSpecFor,
        noteThreadMenuOpen,
        injectIntoNativeMenu,
        clearInjectedMenuItems,
        setServerPins: (list) => {
          serverPinnedThreads = list;
          serverPinnedIdSet = new Set(list.map((e) => e.id));
          recomputePinnedSnapshot();
        },
        setLang: (l) => { language = l; },
        recompute: (f) => recomputePinnedSnapshot(f),
      };
      if (window.__fmessDebug) {`,
    )}
    return {
      ...(__exported ?? {}),
      applyPinnedSettings,
      wrapPinnedThreadListFactory,
      active: Boolean(__exported),
    };`,
  );

  const api = wrappedFn(
    window,
    document,
    { get pathname() { return currentPath; } },
    FakeElement,
    FakeElement,
    class KeyboardEvent {},
    class MutationObserver { observe() {} disconnect() {} },
    () => 0,
    () => {},
    showPinnedChats,
    'data-fmess-list',
    () => /^\/messages(\/|$)/.test(currentPath),
    () => currentUid,
    (v) => (Array.isArray(v) ? (BigInt(v[0]) << 32n) + BigInt(v[1] >>> 0) : BigInt(v ?? 0)),
    () => Promise.resolve(),
    (m) => (typeof m === 'function' ? m : m?.default),
    (command, args) => {
      invokes.push({ command, args });
      if (command === 'get_pinned_chats') return Promise.resolve(initialPins);
      return Promise.resolve();
    },
    (cb) => cb({ append: (el) => rootChildren.push(el) }),
    (en, vi) => (currentLang === 'vi' ? vi : en),
    (kind, parts) => notes.push({ kind, parts }),
    lang,
  );

  return {
    api,
    invokes,
    notes,
    docListeners,
    winListeners,
    rootChildren,
    document,
    body,
    FakeElement,
    setPath: (p) => { currentPath = p; },
    setUser: (u) => { currentUid = u; api.recompute?.(); },
    setLang: (l) => { currentLang = l; api.setLang?.(l); },
    fireDoc: (type, event) => {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
  };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. Joined inject script syntax & opt-in gating
check(
  'joined inject script gates MWThreadList wrapper on showPinnedChats and uses note()',
  script.includes('const FACTORY_WRAPPERS = showPinnedChats') &&
    script.includes("note('pinned', [error])") &&
    !script.includes("window.__fmessErrors?.push(`pinned:"),
);

// 2. Opt-in off by default: zero listeners, zero styles, zero invokes, untouched factory
{
  const h = harness({ showPinnedChats: false });
  const factory = () => 'orig';
  check(
    'when showPinnedChats is false, registers nothing and leaves factory untouched',
    !h.api.active &&
      h.invokes.length === 0 &&
      h.docListeners.size === 0 &&
      h.winListeners.size === 0 &&
      h.rootChildren.length === 0 &&
      h.api.wrapPinnedThreadListFactory(factory) === factory,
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
  // If original lacks useFilterPinnedThreads, returns original untouched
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

  // Keyboard Enter on ⋯ button opens menu watch
  h.fireDoc('keydown', { key: 'Enter', target: btnA });
  h.api.injectIntoNativeMenu();
  const itemsA = menu.querySelectorAll('[data-fmess-pin-item]').map((el) => el.textContent);
  check('keyboard Enter on menu trigger injects pin items', same(itemsA, ['Hide pin (this device)', 'Move pin down']), itemsA);

  // Escape strips injected items so a reused menu node is clean
  h.fireDoc('keydown', { key: 'Escape', target: menu });
  check('Escape strips injected pin items from menu', menu.querySelectorAll('[data-fmess-pin-item]').length === 0);

  // Reopen for thread 901 in Vietnamese, then navigate to archived route and open menu -> strips stale items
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
