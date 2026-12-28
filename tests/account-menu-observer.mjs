// Unit tests for filtered three-dot menu MutationObserver, click/Escape gating,
// stale injected node cleanup, and hidden-tab/diffed avatar refresh in
// src-tauri/src/inject/facebook/account.ts.
// `node tests/account-menu-observer.mjs`
import assert from 'node:assert/strict';
import { installAccount } from '../src-tauri/src/inject/facebook/account.ts';
import { ATTR_LIST_PANE, CSS_AVATAR } from '../src-tauri/src/inject/theme/contract.ts';

const DOCUMENT_POSITION_FOLLOWING = 4;

class FakeStyle {
  constructor() {
    this.props = {};
    this.setPropertyCalls = [];
  }
  setProperty(k, v) {
    this.props[k] = String(v);
    this.setPropertyCalls.push([k, String(v)]);
  }
  removeProperty(k) {
    delete this.props[k];
  }
}

class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.isConnected = false;
    this.style = new FakeStyle();
    this.listeners = new Map();
    this.rect = { left: 40, top: 60, width: 240, height: 240, right: 280, bottom: 300 };
    this._classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    this.classList = {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      contains: (c) => this._classes.has(c),
    };
    this._querySelectorCalls = 0;
    for (const child of children) this.append(child);
  }
  get id() {
    return this.attrs.id ?? '';
  }
  set id(v) {
    this.attrs.id = String(v);
  }
  get childElementCount() {
    return this.children.length;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  hasAttribute(k) {
    return k in this.attrs;
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  getBoundingClientRect() {
    return this.rect;
  }
  _setConnected(val) {
    this.isConnected = val;
    for (const c of this.children) c._setConnected(val);
  }
  append(...nodes) {
    for (const n of nodes) {
      n.remove();
      n.parentElement = this;
      this.children.push(n);
      n._setConnected(this.isConnected);
    }
  }
  prepend(...nodes) {
    for (const n of [...nodes].reverse()) {
      n.remove();
      n.parentElement = this;
      this.children.unshift(n);
      n._setConnected(this.isConnected);
    }
  }
  insertAdjacentHTML(_pos, html) {
    this.innerHTML += html;
  }
  insertAdjacentElement(pos, el) {
    if (pos === 'afterend' && this.parentElement) {
      el.remove();
      const idx = this.parentElement.children.indexOf(this);
      el.parentElement = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, el);
      el._setConnected(this.parentElement.isConnected);
    }
    return el;
  }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    this.append(...nodes);
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentElement) {
      if (cur === this) return true;
    }
    return false;
  }
  focus() {}
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
    this._setConnected(false);
  }
  addEventListener(type, fn, opts) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ fn, opts });
  }
  matches(selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((part) => matchesSimple(this, part));
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector) {
    this._querySelectorCalls += 1;
    return this.querySelectorAll(selector)[0] ?? null;
  }
  compareDocumentPosition(other) {
    const root = this.closest('html') ?? this.parentElement;
    if (!root) return 0;
    const order = [];
    const walk = (n) => {
      order.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    const a = order.indexOf(this);
    const b = order.indexOf(other);
    if (a >= 0 && b >= 0 && a < b) return DOCUMENT_POSITION_FOLLOWING;
    return 0;
  }
}

function matchesSimple(el, part) {
  if (!part) return false;
  if (part.startsWith('#')) return el.id === part.slice(1);
  const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attrMatch) {
    const [, name, val] = attrMatch;
    if (val === undefined) return el.hasAttribute(name);
    return el.getAttribute(name) === val;
  }
  if (part.includes('[') && /^[a-z]+/i.test(part)) {
    const tag = part.slice(0, part.indexOf('[')).toUpperCase();
    if (el.tagName !== tag) return false;
    return matchesSimple(el, part.slice(part.indexOf('[')));
  }
  return el.tagName === part.toUpperCase();
}

function makeHarness({ hidden = false, avatarUrl = 'https://cdn.example/a.jpg', userName = 'Miles' } = {}) {
  const html = new FakeElement('html');
  html.isConnected = true;
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  html.append(head, body);

  // Build app shell with excluded high-churn containers + header for #fmess-account.
  const newLink = new FakeElement('a', { href: '/messages/new/' });
  const heading = new FakeElement('h1');
  const listHeader = new FakeElement('div', {}, [heading, newLink]);
  const grid = new FakeElement('div', { role: 'grid' });
  const listPane = new FakeElement('div', { [ATTR_LIST_PANE]: '', role: 'navigation' }, [listHeader, grid]);
  const log = new FakeElement('div', { role: 'log' });
  const textbox = new FakeElement('div', { role: 'textbox' });
  const main = new FakeElement('div', { role: 'main' }, [log, textbox]);
  const appRoot = new FakeElement('div', { id: 'mount_0_0_test' }, [listPane, main]);
  body.append(appRoot);

  const docListeners = new Map();
  const winListeners = new Map();
  const observers = [];
  const pendingTimeouts = [];
  const intervals = [];
  let nextTimerId = 1;
  let menuQueries = 0;
  let loadModulesCalls = 0;
  let contactsGetCalls = 0;
  const accountNames = [];
  let currentAvatar = avatarUrl;
  let currentName = userName;

  let getElementByIdCalls = 0;
  const doc = {
    documentElement: html,
    head,
    body,
    hidden,
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => {
      getElementByIdCalls += 1;
      return html.querySelectorAll(`[id="${id}"]`)[0] ?? null;
    },
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => {
      if (sel === '[role="menu"]') menuQueries += 1;
      return html.querySelectorAll(sel);
    },
    addEventListener: (type, fn, opts) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, opts });
    },
    dispatchEvent: (ev) => {
      for (const l of docListeners.get(ev.type) ?? []) l.fn(ev);
      return true;
    },
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const prevMO = globalThis.MutationObserver;
  const prevNode = globalThis.Node;
  const prevHTMLElement = globalThis.HTMLElement;
  globalThis.MutationObserver = FakeMutationObserver;
  globalThis.Node = { DOCUMENT_POSITION_FOLLOWING };
  globalThis.HTMLElement = FakeElement;

  const win = {
    opener: null,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type, fn, opts) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, opts });
    },
    dispatchEvent: (ev) => {
      for (const l of winListeners.get(ev.type) ?? []) l.fn(ev);
    },
    getComputedStyle: () => ({ paddingLeft: '12px', paddingRight: '12px', marginLeft: '0px', marginRight: '0px' }),
    matchMedia: () => ({ matches: false }),
    require: (name) => {
      if (name === 'CurrentUserInitialData') return { USER_ID: '10001', NAME: currentName, SHORT_NAME: currentName };
      if (name === 'LSDatabaseSingleton') {
        return {
          LSDatabaseSingleton: Promise.resolve({
            tables: {
              contacts: {
                get: async () => {
                  contactsGetCalls += 1;
                  return { profilePictureUrl: currentAvatar };
                },
              },
            },
          }),
        };
      }
      throw new Error(`Unexpected require: ${name}`);
    },
  };

  const rt = {
    win,
    doc,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      pendingTimeouts.push({ id, fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      const idx = pendingTimeouts.findIndex((t) => t.id === id);
      if (idx >= 0) pendingTimeouts.splice(idx, 1);
    },
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.push({ id, fn, ms });
      return id;
    },
    clearInterval: (id) => {
      const idx = intervals.findIndex((t) => t.id === id);
      if (idx >= 0) intervals.splice(idx, 1);
    },
    withRoot: (use) => use(html),
    say: (en) => en,
    invoke: async () => {},
    currentUserId: () => '10001',
    loadModules: async () => {
      loadModulesCalls += 1;
    },
  };

  const handle = installAccount(rt, {
    onChatsPage: () => true,
    setAccountName: (name) => accountNames.push(name),
  });

  const flushTimers = async () => {
    while (pendingTimeouts.length > 0) {
      const batch = pendingTimeouts.splice(0, pendingTimeouts.length);
      for (const t of batch) t.fn();
    }
    await Promise.resolve();
    await Promise.resolve();
  };

  const emitMutations = (records) => {
    for (const obs of observers) obs.cb(records);
  };

  const restoreGlobals = () => {
    globalThis.MutationObserver = prevMO;
    globalThis.Node = prevNode;
    globalThis.HTMLElement = prevHTMLElement;
  };

  return {
    html,
    body,
    listPane,
    grid,
    main,
    log,
    textbox,
    appRoot,
    doc,
    win,
    observers,
    intervals,
    pendingTimeouts,
    accountNames,
    handle,
    getMenuQueries: () => menuQueries,
    resetMenuQueries: () => {
      menuQueries = 0;
    },
    getLoadModulesCalls: () => loadModulesCalls,
    getContactsGetCalls: () => contactsGetCalls,
    getGetElementByIdCalls: () => getElementByIdCalls,
    resetGetElementByIdCalls: () => {
      getElementByIdCalls = 0;
    },
    setAvatar: (url) => {
      currentAvatar = url;
    },
    setName: (name) => {
      currentName = name;
    },
    emitMutations,
    flushTimers,
    restoreGlobals,
  };
}

function buildTopLeftMenu() {
  const menu = new FakeElement('div', { role: 'menu' });
  for (let i = 0; i < 4; i += 1) {
    const item = new FakeElement('div', { role: 'menuitem' });
    item.textContent = i === 0 ? 'Preferences' : `Item ${i}`;
    menu.append(item);
    if (i === 0) menu.append(new FakeElement('div', { role: 'separator' }));
  }
  return menu;
}

// 1. Excluded high-churn mutations (chat list, grid, message log, composer, main) trigger 0 scans
{
  const h = makeHarness();
  try {
    assert.equal(h.observers.length, 1);
    const addedRow = new FakeElement('div', { role: 'row' }, [
      new FakeElement('div', {}, [new FakeElement('span')]),
    ]);
    const addedMsg = new FakeElement('div', {}, [new FakeElement('span')]);
    const addedSpan = new FakeElement('span');

    h.listPane.append(addedRow);
    h.grid.append(new FakeElement('div', { role: 'row' }));
    h.log.append(addedMsg);
    h.textbox.append(addedSpan);
    h.main.append(new FakeElement('div'));

    h.emitMutations([
      { target: h.listPane, addedNodes: [addedRow], removedNodes: [] },
      { target: h.grid, addedNodes: [addedRow], removedNodes: [] },
      { target: h.log, addedNodes: [addedMsg], removedNodes: [] },
      { target: h.textbox, addedNodes: [addedSpan], removedNodes: [] },
      { target: h.main, addedNodes: [new FakeElement('div')], removedNodes: [] },
    ]);
    await h.flushTimers();

    assert.equal(h.getMenuQueries(), 0, 'excluded mutations must trigger 0 querySelectorAll([role="menu"]) calls');
    assert.equal(addedRow._querySelectorCalls, 0, 'must not call querySelector inside excluded added chat row');
    assert.equal(addedMsg._querySelectorCalls, 0, 'must not call querySelector inside excluded added message');

    // Non-menu click & Escape when no Messa entry is injected trigger 0 scans.
    h.doc.dispatchEvent({ type: 'click', target: addedRow });
    h.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 0, 'unrelated click/Escape must trigger 0 scans');

    // Menu trigger click schedules a scan.
    const trigger = new FakeElement('button', { 'aria-haspopup': 'menu' });
    h.listPane.append(trigger);
    h.doc.dispatchEvent({ type: 'click', target: trigger });
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 1, 'menu trigger click must schedule syncMenus');
  } finally {
    h.restoreGlobals();
  }
}

// 2. Empty [role="menu"] mounted directly, then populated later -> injects Messa entry,
//    then reused as non-top-left menu -> cleans up, and removed -> resets to 0 scans.
{
  const h = makeHarness();
  try {
    const menu = new FakeElement('div', { role: 'menu' });
    h.body.append(menu);
    h.emitMutations([{ target: h.body, addedNodes: [menu], removedNodes: [] }]);
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 1, 'empty menu mount must trigger initial check');
    assert.equal(menu.querySelector('[data-fmess-messa-entry="1"]'), null, 'empty menu must not inject yet');

    // Populate items and separator asynchronously inside the mounted menu.
    const first = new FakeElement('div', { role: 'menuitem' });
    first.textContent = 'Preferences';
    const sep = new FakeElement('div', { role: 'separator' });
    const rest = [1, 2, 3].map((i) => {
      const el = new FakeElement('div', { role: 'menuitem' });
      el.textContent = `Item ${i}`;
      return el;
    });
    menu.append(first, sep, ...rest);
    h.emitMutations([{ target: menu, addedNodes: [first, sep, ...rest], removedNodes: [] }]);
    await h.flushTimers();

    const injected = menu.querySelector('[data-fmess-messa-entry="1"]');
    assert.ok(injected, 'populating mounted [role="menu"] must inject Messa settings entry');
    assert.equal(menu.children[1], injected, 'Messa entry must sit directly after first item');

    // Mutate menu into a right-side context menu (reused node) -> must tear down.
    menu.rect.left = 900;
    const reply = new FakeElement('div', { role: 'menuitem' });
    reply.textContent = 'Reply';
    menu.children = [];
    menu.append(reply, injected);
    h.emitMutations([{ target: menu, addedNodes: [reply], removedNodes: [first, sep, ...rest] }]);
    await h.flushTimers();
    assert.equal(
      menu.querySelector('[data-fmess-messa-entry="1"]'),
      null,
      'reused non-top-left menu must remove injected entry',
    );
    assert.equal(injected.isConnected, false, 'torn-down entry must be disconnected');

    // After cleanup (injectedNodes.size === 0), excluded mutations again trigger 0 scans.
    h.resetMenuQueries();
    const row = new FakeElement('div', { role: 'row' });
    h.log.append(row);
    h.emitMutations([{ target: h.log, addedNodes: [row], removedNodes: [] }]);
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 0, 'excluded mutations must remain quiet after menu teardown');
  } finally {
    h.restoreGlobals();
  }
}

// 3. Portal wrapper appended to body containing [role="menu"], then wrapper removed -> cleans up.
{
  const h = makeHarness();
  try {
    const portal = new FakeElement('div');
    const menu = buildTopLeftMenu();
    portal.append(menu);
    h.body.append(portal);
    h.emitMutations([{ target: h.body, addedNodes: [portal], removedNodes: [] }]);
    await h.flushTimers();

    const injected = menu.querySelector('[data-fmess-messa-entry="1"]');
    assert.ok(injected, 'body portal wrapper containing [role="menu"] must inject Messa entry');

    // Remove the entire portal wrapper; injectedNodes must clean up and go quiet again.
    portal.remove();
    h.emitMutations([{ target: h.body, addedNodes: [], removedNodes: [portal] }]);
    await h.flushTimers();
    assert.equal(injected.isConnected, false);

    h.resetMenuQueries();
    const msg = new FakeElement('div');
    h.log.append(msg);
    h.emitMutations([{ target: h.log, addedNodes: [msg], removedNodes: [] }]);
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 0, 'after portal removal, injectedNodes must be empty so log mutations stay quiet');
  } finally {
    h.restoreGlobals();
  }
}

// 4. Own #fmess-account-menu mount/updates must not trigger syncMenus.
{
  const h = makeHarness();
  try {
    h.handle.openMenuAt(16, 56, null);
    const acctMenu = h.doc.getElementById('fmess-account-menu');
    assert.ok(acctMenu, 'account menu should mount');
    h.emitMutations([
      { target: h.body, addedNodes: [acctMenu], removedNodes: [] },
      { target: acctMenu, addedNodes: [new FakeElement('div')], removedNodes: [] },
    ]);
    await h.flushTimers();
    assert.equal(h.getMenuQueries(), 0, 'mutations on #fmess-account-menu must not trigger three-dot menu scans');
  } finally {
    h.restoreGlobals();
  }
}

// 5. Hidden-tab avatar refresh skips while hidden, runs lazily on visibilitychange,
//    and skips --fmess-avatar / setAccountName writes when URL & name are unchanged.
{
  const h = makeHarness({ hidden: true, avatarUrl: 'https://cdn.example/a.jpg', userName: 'Miles' });
  try {
    const avatarInterval = h.intervals.find((t) => t.ms === 10 * 60 * 1000);
    assert.ok(avatarInterval, '10-minute avatar refresh interval must be registered');

    // Hidden tick skips DB / loadModules completely.
    avatarInterval.fn();
    await h.flushTimers();
    assert.equal(h.getLoadModulesCalls(), 0, 'hidden tick must not load LSDatabaseSingleton');
    assert.equal(h.getContactsGetCalls(), 0, 'hidden tick must not query contacts table');
    assert.equal(h.html.style.setPropertyCalls.length, 0, 'hidden tick must not mutate --fmess-avatar');

    // Becoming visible runs the pending refresh once and sets --fmess-avatar.
    h.doc.hidden = false;
    h.doc.dispatchEvent({ type: 'visibilitychange' });
    await h.flushTimers();
    assert.equal(h.getContactsGetCalls(), 1, 'visibilitychange must run overdue refresh once');
    assert.deepEqual(h.html.style.setPropertyCalls, [[CSS_AVATAR, 'url("https://cdn.example/a.jpg")']]);
    assert.deepEqual(h.accountNames, ['Miles']);

    // Second visible refresh with identical avatar URL and name does not re-apply --fmess-avatar
    // or call syncButton(true) (which updates the cached account button's backgroundImage).
    const accountBtn = h.doc.getElementById('fmess-account');
    assert.ok(accountBtn, 'first refresh must mount #fmess-account button');
    assert.equal(accountBtn.dataset.picture, 'https://cdn.example/a.jpg');
    h.resetGetElementByIdCalls();
    avatarInterval.fn();
    await h.flushTimers();
    assert.equal(h.getContactsGetCalls(), 2, 'visible refresh should still check DB');
    assert.equal(h.html.style.setPropertyCalls.length, 1, 'unchanged avatar URL must not re-set --fmess-avatar');
    assert.equal(h.accountNames.length, 1, 'unchanged name must not re-invoke setAccountName');
    assert.equal(h.getGetElementByIdCalls(), 0, 'unchanged avatar/name must not call syncButton(true)');
    assert.equal(accountBtn.dataset.picture, 'https://cdn.example/a.jpg');

    // Changed avatar URL updates --fmess-avatar and calls syncButton(true) exactly once.
    h.setAvatar('https://cdn.example/b.jpg');
    avatarInterval.fn();
    await h.flushTimers();
    assert.equal(h.getContactsGetCalls(), 3);
    assert.deepEqual(h.html.style.setPropertyCalls[1], [CSS_AVATAR, 'url("https://cdn.example/b.jpg")']);
    assert.equal(accountBtn.dataset.picture, 'https://cdn.example/b.jpg');
    assert.equal(accountBtn.style.backgroundImage, 'url("https://cdn.example/b.jpg")');
  } finally {
    h.restoreGlobals();
  }
}

console.log('PASS account-menu-observer');
