// Unit tests for keyboard ergonomics: shortcut registry/rebind store,
// composer auto-refocus guards, expanded shortcut dispatch, and hold-Ctrl hints.
// `node tests/keyboard-ergonomics.mjs`
import assert from 'node:assert/strict';
import { findComposerTextbox } from '../src-tauri/src/inject/dom/queries.ts';
import { installMessengerPrefs } from '../src-tauri/src/inject/facebook/prefs.ts';
import { installActionToast, ID_ACTION_TOAST } from '../src-tauri/src/inject/features/action-toast.ts';
import { hasBlockingOverlay, installComposerFocus } from '../src-tauri/src/inject/features/composer-focus.ts';
import {
  CTRL_HOLD_DELAY_MS,
  installShortcutHints,
  normalizeHoldDelayMs,
} from '../src-tauri/src/inject/features/shortcut-hints.ts';
import {
  createShortcutStore,
  eventToChord,
  formatChordInline,
  formatChordKeys,
  isBindableChord,
  isReservedChord,
  SHORTCUT_DEFS,
} from '../src-tauri/src/inject/features/shortcut-registry.ts';
import {
  getSearchResultTargets,
  installShortcuts,
  isSearchCardVisible,
} from '../src-tauri/src/inject/features/shortcuts.ts';
import { installSidebar } from '../src-tauri/src/inject/features/sidebar.ts';

class FakeEl {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this.style = {
      setProperty(k, v) {
        this[k] = String(v);
      },
      removeProperty(k) {
        delete this[k];
      },
    };
    this.dataset = {};
    this._innerHTML = '';
    this.classList = {
      contains: (cls) => (this.className || '').split(/\s+/).includes(cls),
    };
    this.id = attrs.id ?? '';
    this.className = attrs.class ?? '';
    this.href = attrs.href ?? '';
    this.type = attrs.type ?? '';
    this.value = attrs.value ?? '';
    this._text = attrs._text ?? '';
    this.isConnected = true;
    this.clicked = 0;
    this.focused = 0;
    this.selected = 0;
    this.visible = true;
    this.rect = { left: 10, top: 10, width: 100, height: 32, right: 110, bottom: 42 };
  }

  get textContent() {
    if (this._text) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    if (v === '') this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(v) {
    this._innerHTML = String(v ?? '');
  }

  get isContentEditable() {
    return this.attrs.get('contenteditable') === 'true';
  }

  setAttribute(k, v) {
    const s = String(v);
    this.attrs.set(k, s);
    if (k === 'id') this.id = s;
    if (k === 'class') this.className = s;
    if (k === 'href') this.href = s;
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
      if (n && n.tagName === '#FRAGMENT') {
        this.append(...n.children);
        continue;
      }
      n.parentElement = this;
      this.children.push(n);
    }
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  prepend(...nodes) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      n.parentElement = this;
      this.children.unshift(n);
    }
  }

  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }

  click() {
    this.clicked += 1;
  }

  addEventListener() {}
  removeEventListener() {}

  focus() {
    this.focused += 1;
    if (this._doc) this._doc.activeElement = this;
  }

  select() {
    this.selected += 1;
  }

  getBoundingClientRect() {
    return this.visible ? this.rect : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(sel) {
    return sel
      .split(',')
      .map((s) => s.trim())
      .some((part) => matchSingle(this, part));
  }

  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(sel) {
    const out = [];
    const parts = sel.split(',').map((s) => s.trim());
    const walk = (node) => {
      for (const child of node.children) {
        if (parts.some((p) => matchCompound(child, p))) out.push(child);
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

function matchSingle(el, token) {
  let rest = token;
  if (rest.startsWith('#')) {
    const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
    if (!m || el.id !== m[1]) return false;
    rest = rest.slice(m[0].length);
  }
  const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9_-]*)/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const m of classMatches) {
    const classes = (el.className || '').split(/\s+/);
    if (!classes.includes(m[1])) return false;
    rest = rest.replace(m[0], '');
  }
  const notMatches = [...rest.matchAll(/:not\(\[([^\]]+)\]\)/g)];
  for (const m of notMatches) {
    if (el.hasAttribute(m[1])) return false;
    rest = rest.replace(m[0], '');
  }
  const attrMatches = [...rest.matchAll(/\[([^=*^\]]+)(?:([*^]?)=["']?([^"'\]]*)["']?)?\]/g)];
  for (const [, name, op, val] of attrMatches) {
    const actual = el.getAttribute(name);
    if (op === undefined) {
      if (actual === null) return false;
    } else if (op === '') {
      if (actual !== val) return false;
    } else if (op === '*') {
      if (!actual || !actual.includes(val)) return false;
    } else if (op === '^') {
      if (!actual || !actual.startsWith(val)) return false;
    }
  }
  return true;
}

function matchCompound(el, selector) {
  const parts = selector.split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  if (!matchSingle(el, parts[parts.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let matched = false;
    while (cur) {
      if (matchSingle(cur, parts[i])) {
        matched = true;
        cur = cur.parentElement;
        break;
      }
      cur = cur.parentElement;
    }
    if (!matched) return false;
  }
  return true;
}

function createFakeEnv(pathname = '/messages/t/101/') {
  const winListeners = new Map();
  const docListeners = new Map();
  let nextTimerId = 1;
  const timers = new Map();
  const invoked = [];

  const doc = new FakeEl('document');
  doc.body = new FakeEl('body');
  doc.documentElement = new FakeEl('html');
  doc.head = new FakeEl('head');
  doc.documentElement.append(doc.head, doc.body);
  doc.append(doc.documentElement);
  doc.hidden = false;
  doc.activeElement = doc.body;
  doc.createElement = (tag) => {
    const el = new FakeEl(tag);
    el._doc = doc;
    return el;
  };
  doc.createDocumentFragment = () => new FakeEl('#fragment');
  doc.getElementById = (id) => doc.querySelector(`#${id}`);
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  };
  doc.removeEventListener = (type, fn) => {
    const list = docListeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  doc.dispatch = (type, event = {}) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
  };

  const win = {
    __fmessSettings: {},
    innerWidth: 1280,
    innerHeight: 800,
    getSelection: () => ({ isCollapsed: true, toString: () => '' }),
    getComputedStyle: () => ({ position: 'static', display: 'block', visibility: 'visible' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn(event);
    },
    matchMedia: () => ({ matches: false }),
    localStorage: (() => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    })(),
  };

  const loc = { pathname };
  const rt = {
    win,
    doc,
    loc,
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval() {
      return nextTimerId++;
    },
    clearInterval() {},
    requestAnimationFrame(fn) {
      fn();
      return 1;
    },
    withRoot(fn) {
      fn(doc.head);
    },
    say(en) {
      return en;
    },
    invoke(cmd, args) {
      invoked.push({ cmd, args });
      return Promise.resolve();
    },
  };

  const flushTimers = () => {
    for (const [id, entry] of [...timers.entries()]) {
      timers.delete(id);
      entry.fn();
    }
  };

  const attach = (parent, el) => {
    el._doc = doc;
    parent.append(el);
    return el;
  };

  return { rt, win, doc, loc, invoked, timers, flushTimers, attach };
}

function keyEvent(props) {
  let prevented = false;
  let stopped = false;
  return {
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    isTrusted: true,
    keyCode: 0,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      this.defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    get _prevented() {
      return prevented;
    },
    get _stopped() {
      return stopped;
    },
    ...props,
  };
}

// ---------------------------------------------------------------------------
// 1. Shortcut registry & rebinding store
// ---------------------------------------------------------------------------
{
  assert.equal(eventToChord({ ctrlKey: true, code: 'KeyL', key: 'l' }), 'Ctrl+KeyL');
  assert.equal(eventToChord({ altKey: true, shiftKey: true, code: 'ArrowDown', key: 'ArrowDown' }), 'Alt+Shift+ArrowDown');
  assert.equal(eventToChord({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }), null);
  assert.equal(isBindableChord('Ctrl+KeyL'), true);
  assert.equal(isBindableChord('F11'), true);
  assert.equal(isBindableChord('KeyA'), false);
  assert.equal(isBindableChord('Ctrl+Tab'), false);
  assert.equal(isBindableChord('Ctrl+Digit1'), false);
  assert.equal(isBindableChord('Ctrl+Escape'), false);
  assert.equal(isBindableChord('Ctrl+KeyC'), false);
  assert.equal(isBindableChord('Ctrl+KeyV'), false);
  assert.equal(isBindableChord('Ctrl+KeyW'), false);
  assert.equal(isBindableChord('Alt+F4'), false);
  assert.equal(isReservedChord('Ctrl+KeyC'), true);
  assert.equal(isReservedChord('Ctrl+KeyL'), false);
  assert.deepEqual(formatChordKeys('Ctrl+Alt+KeyB'), ['Ctrl', 'Alt', 'B']);
  assert.equal(formatChordInline('Ctrl+Slash'), 'Ctrl+/');
  assert.equal(formatChordInline('Alt+Shift+ArrowUp'), 'Alt+Shift+↑');

  const persisted = [];
  const store = createShortcutStore({}, (next) => persisted.push(next));
  assert.equal(store.hasOverrides(), false);
  assert.equal(store.getChord('focus-composer'), 'Ctrl+KeyL');
  assert.equal(store.resolveAction({ ctrlKey: true, code: 'KeyL', key: 'l' }), 'focus-composer');
  // Ctrl+Shift+/ also opens shortcut modal via secondary chord
  assert.equal(store.resolveAction({ ctrlKey: true, shiftKey: true, code: 'Slash', key: '?' }), 'shortcut-modal');

  // Rebind focus-composer to Ctrl+Shift+KeyL
  store.setBinding('focus-composer', 'Ctrl+Shift+KeyL');
  assert.equal(store.hasOverrides(), true);
  assert.equal(store.getChord('focus-composer'), 'Ctrl+Shift+KeyL');
  assert.equal(store.resolveAction({ ctrlKey: true, code: 'KeyL', key: 'l' }), null);
  assert.equal(store.resolveAction({ ctrlKey: true, shiftKey: true, code: 'KeyL', key: 'L' }), 'focus-composer');
  assert.deepEqual(persisted.at(-1), { 'focus-composer': 'Ctrl+Shift+KeyL' });

  // Conflict detection + swap
  const conflict = store.findConflict('search-in-chat', 'Ctrl+Shift+KeyL');
  assert.equal(conflict?.id, 'focus-composer');
  store.setBinding('search-in-chat', 'Ctrl+Shift+KeyL', { swap: true });
  assert.equal(store.getChord('search-in-chat'), 'Ctrl+Shift+KeyL');
  assert.equal(store.getChord('focus-composer'), 'Ctrl+KeyF');

  // Unbind + reset + resetOne conflict handling
  store.setBinding('mute-chat', '');
  assert.equal(store.getChord('mute-chat'), '');
  assert.equal(store.resolveAction({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }), null);
  store.setBinding('toggle-sidebar', 'Ctrl+Alt+KeyM');
  store.resetOne('mute-chat');
  assert.equal(store.getChord('mute-chat'), 'Ctrl+Alt+KeyM');
  assert.equal(store.getChord('toggle-sidebar'), '');
  store.resetAll();
  assert.equal(store.hasOverrides(), false);
  assert.equal(store.getChord('focus-composer'), 'Ctrl+KeyL');
  assert.equal(store.getChord('mute-chat'), 'Ctrl+Alt+KeyM');
  assert.equal(store.getChord('toggle-sidebar'), 'Ctrl+Shift+KeyE');
  assert.equal(store.resolveAction({ ctrlKey: true, code: 'KeyB', key: 'b' }), 'toggle-sidebar');
  assert.equal(store.resolveAction({ ctrlKey: true, shiftKey: true, code: 'KeyE', key: 'E' }), 'toggle-sidebar');
  assert.ok(SHORTCUT_DEFS.length >= 20);
}

// ---------------------------------------------------------------------------
// 2. Composer auto-refocus guards
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  const main = env.attach(env.doc.body, new FakeEl('div', { role: 'main' }));
  const composer = env.attach(main, new FakeEl('div', { role: 'textbox', contenteditable: 'true' }));

  let viewerOpen = false;
  let modalOpen = false;
  const cf = installComposerFocus(env.rt, {
    onChatsPage: () => true,
    isViewerOpen: () => viewerOpen,
    isModalOpen: () => modalOpen,
  });

  // Focus on window.focus after settle
  env.win.dispatch('focus');
  env.flushTimers();
  assert.equal(composer.focused, 1);

  // Does not steal focus from an active search input
  const searchInput = env.attach(env.doc.body, new FakeEl('input', { type: 'search' }));
  env.doc.activeElement = searchInput;
  env.win.dispatch('focus');
  env.flushTimers();
  assert.equal(composer.focused, 1);

  // Does not refocus when viewer or modal is open
  env.doc.activeElement = env.doc.body;
  viewerOpen = true;
  env.win.dispatch('focus');
  env.flushTimers();
  assert.equal(composer.focused, 1);
  viewerOpen = false;

  modalOpen = true;
  env.win.dispatch('focus');
  env.flushTimers();
  assert.equal(composer.focused, 1);
  modalOpen = false;

  // Does not refocus when a visible dialog or edit-composer is open, but ignores closed account menu
  const closedMenu = env.attach(env.doc.body, new FakeEl('div', { id: 'fmess-account-menu', role: 'menu', 'data-open': '0' }));
  assert.equal(hasBlockingOverlay(env.doc), false);
  const editBox = env.attach(env.doc.body, new FakeEl('div', { 'data-fmess-ui': 'edit-composer' }));
  assert.equal(hasBlockingOverlay(env.doc), true);
  editBox.remove();
  closedMenu.remove();

  // findComposerTextbox skips textboxes inside [role="log"]
  const log = env.attach(main, new FakeEl('div', { role: 'log' }));
  env.attach(log, new FakeEl('div', { role: 'textbox', contenteditable: 'true' }));
  assert.equal(findComposerTextbox(env.doc), composer);
  log.remove();

  const dialog = env.attach(env.doc.body, new FakeEl('div', { role: 'dialog' }));
  env.win.dispatch('focus');
  env.flushTimers();
  assert.equal(composer.focused, 1);
  dialog.remove();

  // Explicit focusComposer() works even from search input
  env.doc.activeElement = searchInput;
  assert.equal(cf.focusComposer(), true);
  assert.equal(composer.focused, 2);
}

// ---------------------------------------------------------------------------
// 3. Expanded shortcuts dispatch & viewer zoom routing
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/200/');
  const grid = env.attach(env.doc.body, new FakeEl('div', { role: 'grid' }));
  const links = ['100', '200', '300'].map((id) => {
    const row = env.attach(grid, new FakeEl('div', { role: 'row' }));
    return env.attach(row, new FakeEl('a', { href: `https://www.facebook.com/messages/t/${id}/` }));
  });
  const main = env.attach(env.doc.body, new FakeEl('div', { role: 'main' }));
  const composer = env.attach(main, new FakeEl('div', { role: 'textbox', contenteditable: 'true' }));
  const infoBtn = env.attach(main, new FakeEl('div', { role: 'button', 'data-fmess-ui': 'info' }));
  const emojiBtn = env.attach(main, new FakeEl('div', { role: 'button', 'data-fmess-ui': 'emoji' }));
  const details = env.attach(env.doc.body, new FakeEl('div', { 'data-fmess-ui': 'details' }));
  const detailsSearchBtn = env.attach(details, new FakeEl('div', { role: 'button', 'data-fmess-ui': 'details-search' }));
  const detailsMuteBtn = env.attach(details, new FakeEl('div', { role: 'button', 'data-fmess-ui': 'details-mute' }));
  const detailsTextInput = env.attach(details, new FakeEl('input', { type: 'text' }));

  const store = createShortcutStore();
  let viewerOpen = false;
  const events = [];
  installShortcuts(env.rt, {
    store,
    onChatsPage: () => true,
    isViewerOpen: () => viewerOpen,
    onToggleSidebar: () => events.push('sidebar'),
    onFocusComposer: () => {
      composer.focus();
      return true;
    },
    onViewerZoom: (dir) => events.push(`viewer:${dir}`),
    onToggleAccountMenu: () => events.push('account'),
    onToggleRedact: () => events.push('redact'),
    onToggleSounds: () => events.push('sounds'),
    onToggleShortcutModal: () => events.push('modal'),
    getUnreadLinks: () => Promise.resolve([links[2]]),
  });

  // Alt+Down moves 200 -> 300; Alt+Up moves 200 -> 100
  env.win.dispatch('keydown', keyEvent({ altKey: true, code: 'ArrowDown', key: 'ArrowDown' }));
  assert.equal(links[2].clicked, 1);
  env.win.dispatch('keydown', keyEvent({ altKey: true, code: 'ArrowUp', key: 'ArrowUp' }));
  assert.equal(links[0].clicked, 1);

  // Alt+Shift+Down jumps to unread link (async promise)
  env.win.dispatch('keydown', keyEvent({ altKey: true, shiftKey: true, code: 'ArrowDown', key: 'ArrowDown' }));
  await Promise.resolve();
  assert.equal(links[2].clicked, 2);

  // Ctrl+L focuses composer
  env.doc.activeElement = env.doc.body;
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'KeyL', key: 'l' }));
  assert.equal(composer.focused, 1);

  // Esc outside composer focuses composer, but not when focused inside an empty input
  env.doc.activeElement = detailsTextInput;
  env.win.dispatch('keydown', keyEvent({ code: 'Escape', key: 'Escape' }));
  assert.equal(composer.focused, 1);

  env.doc.activeElement = env.doc.body;
  env.win.dispatch('keydown', keyEvent({ code: 'Escape', key: 'Escape' }));
  assert.equal(composer.focused, 2);

  // Ctrl+F clicks details-search (ignoring non-search text input); Ctrl+Alt+M clicks details-mute
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'KeyF', key: 'f' }));
  assert.equal(detailsTextInput.focused, 0);
  assert.equal(detailsSearchBtn.clicked, 1);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }));
  assert.equal(detailsMuteBtn.clicked, 1);

  // Toggle sidebar: Ctrl+B yields inside composer, Ctrl+Shift+E works inside composer
  env.doc.activeElement = composer;
  const boldEv = keyEvent({ ctrlKey: true, code: 'KeyB', key: 'b' });
  env.win.dispatch('keydown', boldEv);
  assert.equal(boldEv._prevented, false);
  assert.equal(events.includes('sidebar'), false);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, shiftKey: true, code: 'KeyE', key: 'E' }));
  assert.equal(events.at(-1), 'sidebar');
  events.pop();

  // Ctrl+Alt+B clicks info button; Ctrl+Alt+E clicks emoji button
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyB', key: 'b' }));
  assert.equal(infoBtn.clicked, 1);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyE', key: 'e' }));
  assert.equal(emojiBtn.clicked, 1);

  // Quick controls & shortcut modal
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Slash', key: '/' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, shiftKey: true, code: 'KeyA', key: 'A' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, shiftKey: true, code: 'KeyX', key: 'X' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, shiftKey: true, code: 'KeyM', key: 'M' }));
  assert.deepEqual(events, ['modal', 'account', 'redact', 'sounds']);

  // Viewer zoom routing: WebView when closed, viewer when open
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Equal', key: '=' }));
  assert.equal(env.invoked.at(-1)?.cmd, 'menu_shortcut');
  assert.equal(env.invoked.at(-1)?.args?.id, 'zoom-in');

  viewerOpen = true;
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Equal', key: '=' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Minus', key: '-' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Digit0', key: '0' }));
  assert.deepEqual(events.slice(-3), ['viewer:in', 'viewer:out', 'viewer:reset']);
}

// ---------------------------------------------------------------------------
// 4. Hold-Ctrl 1-9 sidebar badges
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  const grid = env.attach(env.doc.body, new FakeEl('div', { role: 'grid' }));
  for (let i = 1; i <= 3; i += 1) {
    const row = env.attach(grid, new FakeEl('div', { role: 'row' }));
    env.attach(row, new FakeEl('a', { href: `https://www.facebook.com/messages/t/${i}/` }));
  }
  const store = createShortcutStore();
  installShortcutHints(env.rt, store, {
    onChatsPage: () => true,
    isOverlayActive: () => false,
  });

  // Holding bare Control schedules badges; flushing timer renders 1..3
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();
  const badges = env.doc.querySelectorAll('.fmess-jump-badge');
  assert.equal(badges.length, 3);
  assert.deepEqual(
    badges.map((b) => b.textContent),
    ['1', '2', '3'],
  );

  // Releasing Control clears badges
  env.win.dispatch('keyup', keyEvent({ code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);

  // Pressing another key before hold timer fires cancels without flicker
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'KeyK', key: 'k' }));
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);

  // Scroll dismisses visible badges
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 3);
  env.win.dispatch('scroll', {});
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);
}

// ---------------------------------------------------------------------------
// 5. Hold-Ctrl delay configuration (140 ms default, 0 = Off, clamping, live update)
// ---------------------------------------------------------------------------
{
  assert.equal(CTRL_HOLD_DELAY_MS, 140);
  assert.equal(normalizeHoldDelayMs(undefined), 140);
  assert.equal(normalizeHoldDelayMs(null), 140);
  assert.equal(normalizeHoldDelayMs(0), 0);
  assert.equal(normalizeHoldDelayMs(-20), 0);
  assert.equal(normalizeHoldDelayMs(60), 60);
  assert.equal(normalizeHoldDelayMs(1500), 1000);

  const env = createFakeEnv('/messages/t/101/');
  const grid = env.attach(env.doc.body, new FakeEl('div', { role: 'grid' }));
  for (let i = 1; i <= 2; i += 1) {
    const row = env.attach(grid, new FakeEl('div', { role: 'row' }));
    env.attach(row, new FakeEl('a', { href: `https://www.facebook.com/messages/t/${i}/` }));
  }
  const store = createShortcutStore();
  const hints = installShortcutHints(env.rt, store, {
    onChatsPage: () => true,
    isOverlayActive: () => false,
    holdDelayMs: 60,
  });

  // Custom 60 ms delay is passed to setTimeout
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  const scheduled = [...env.timers.values()];
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 60);
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 2);

  // Live setHoldDelayMs(0) turns badges Off immediately and blocks future triggers
  hints.setHoldDelayMs(0);
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  assert.equal(env.timers.size, 0);
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);

  // Live setHoldDelayMs(220) re-enables with updated delay
  hints.setHoldDelayMs(220);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  assert.equal([...env.timers.values()][0]?.ms, 220);
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 2);
  hints.dispose();
}

// ---------------------------------------------------------------------------
// 6. Search-result Ctrl+1..9 & Hold-Ctrl badges (thread filter, clipping, fallback)
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  const grid = env.attach(env.doc.body, new FakeEl('div', { role: 'grid' }));
  const mainLinks = ['101', '102'].map((id, i) => {
    const row = env.attach(grid, new FakeEl('div', { role: 'row' }));
    const a = env.attach(row, new FakeEl('a', { href: `https://www.facebook.com/messages/t/${id}/` }));
    a.rect = { left: 10, top: 80 + i * 56, width: 320, height: 52, right: 330, bottom: 132 + i * 56 };
    return a;
  });

  // Active search card with scroller, 2 visible thread options, 1 "Search messages for..." SVG row,
  // 1 disabled header option, and 1 off-screen scrolled thread option.
  const card = env.attach(env.doc.body, new FakeEl('div', { 'data-fmess-ui': 'search-card' }));
  card.rect = { left: 0, top: 100, width: 360, height: 400, right: 360, bottom: 500 };
  const scroller = env.attach(card, new FakeEl('div', { 'data-fmess-ui': 'search-scroller' }));
  scroller.rect = { left: 0, top: 150, width: 360, height: 350, right: 360, bottom: 500 };
  const listbox = env.attach(scroller, new FakeEl('ul', { role: 'listbox' }));
  listbox.rect = { left: 0, top: 150, width: 360, height: 600, right: 360, bottom: 750 };

  const opt1 = env.attach(listbox, new FakeEl('li', { role: 'option' }));
  opt1.rect = { left: 6, top: 160, width: 348, height: 52, right: 354, bottom: 212 };
  const opt1Link = env.attach(opt1, new FakeEl('a', { role: 'none', href: '#' }));
  env.attach(opt1Link, new FakeEl('img', { src: 'avatar1.png' }));

  const opt2 = env.attach(listbox, new FakeEl('li', { role: 'option' }));
  opt2.rect = { left: 6, top: 216, width: 348, height: 52, right: 354, bottom: 268 };
  const opt2Link = env.attach(opt2, new FakeEl('a', { role: 'none', href: '#' }));
  env.attach(opt2Link, new FakeEl('img', { src: 'avatar2.png' }));

  // "Search messages for ..." action row: 0 imgs, 1 svg magnifying glass
  const actionRow = env.attach(listbox, new FakeEl('li', { role: 'option' }));
  actionRow.rect = { left: 6, top: 272, width: 348, height: 48, right: 354, bottom: 320 };
  const actionLink = env.attach(actionRow, new FakeEl('a', { role: 'none', href: '#' }));
  env.attach(actionLink, new FakeEl('svg'));

  // Disabled heading option
  const disabledRow = env.attach(listbox, new FakeEl('li', { role: 'option', 'aria-disabled': 'true' }));
  disabledRow.rect = { left: 6, top: 324, width: 348, height: 32, right: 354, bottom: 356 };
  env.attach(disabledRow, new FakeEl('img', { src: 'x.png' }));

  // Off-screen scrolled thread option (below scroller bottom 500)
  const offscreenOpt = env.attach(listbox, new FakeEl('li', { role: 'option' }));
  offscreenOpt.rect = { left: 6, top: 540, width: 348, height: 52, right: 354, bottom: 592 };
  env.attach(offscreenOpt, new FakeEl('img', { src: 'avatar3.png' }));

  assert.equal(isSearchCardVisible(env.doc), true);
  const targets = getSearchResultTargets(env.doc);
  assert.equal(targets.length, 2);
  assert.equal(targets[0], opt1);
  assert.equal(targets[1], opt2);

  // Ctrl+2 clicks opt2 (or its anchor), hides badges, and invokes onAfterSearchSelect
  const store = createShortcutStore();
  let hideCalls = 0;
  let afterSearchSelectCalls = 0;
  installShortcuts(env.rt, {
    store,
    onChatsPage: () => true,
    isViewerOpen: () => false,
    onHideShortcutBadges: () => {
      hideCalls += 1;
    },
    onAfterSearchSelect: () => {
      afterSearchSelectCalls += 1;
    },
  });
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Digit2', key: '2' }));
  assert.equal(opt2.clicked + opt2Link.clicked, 1);
  assert.equal(mainLinks[1].clicked, 0);
  assert.equal(hideCalls, 1);
  assert.equal(afterSearchSelectCalls, 1);

  // Shortcut hints route to search targets when open, suppress when open with 0 thread results
  const hints = installShortcutHints(env.rt, store, {
    onChatsPage: () => true,
    isOverlayActive: () => false,
    resolveJumpTargets: () => {
      if (isSearchCardVisible(env.doc)) {
        const res = getSearchResultTargets(env.doc);
        if (res.length > 0) return { targets: res, clipRect: scroller.getBoundingClientRect() };
        return { targets: [], suppressed: true };
      }
      return { targets: mainLinks };
    },
  });
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 2);
  env.win.dispatch('keyup', keyEvent({ code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();

  // Remove thread results while card stays visible -> badges suppressed, Ctrl+1 falls back to main list
  opt1.remove();
  opt2.remove();
  assert.equal(getSearchResultTargets(env.doc).length, 0);
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }));
  env.flushTimers();
  assert.equal(env.doc.querySelectorAll('.fmess-jump-badge').length, 0);

  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, code: 'Digit1', key: '1' }));
  assert.equal(mainLinks[0].clicked, 1);
  hints.dispose();
}

// ---------------------------------------------------------------------------
// 7. Action confirmation toast (show/replace/auto-dismiss, viewer suppression, dark)
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  const main = env.attach(env.doc.body, new FakeEl('div', { role: 'main' }));
  main.rect = { left: 360, top: 0, width: 920, height: 800, right: 1280, bottom: 800 };
  const header = env.attach(main, new FakeEl('div', { 'data-fmess-ui': 'chat-header' }));
  header.rect = { left: 360, top: 0, width: 920, height: 56, right: 1280, bottom: 56 };

  let viewerOpen = false;
  const toast = installActionToast(env.rt, { isViewerOpen: () => viewerOpen });

  // Show renders pill with role=status & aria-live=polite
  toast.show('Notification sounds off', { icon: 'sound-off' });
  const pill = env.doc.getElementById(ID_ACTION_TOAST);
  assert.ok(pill);
  assert.equal(pill.getAttribute('role'), 'status');
  assert.equal(pill.getAttribute('aria-live'), 'polite');
  assert.equal(pill.dataset.visible, '1');
  assert.ok(pill.textContent.includes('Notification sounds off'));

  // Subsequent show replaces text without stacking
  toast.show('Notification sounds on', { icon: 'sound-on', durationMs: 1200 });
  assert.equal(env.doc.querySelectorAll(`#${ID_ACTION_TOAST}`).length, 1);
  assert.ok(pill.textContent.includes('Notification sounds on'));

  // Dark mode reflected on pill
  env.doc.documentElement.setAttribute('data-fmess-dark', '');
  toast.show('Chat muted', { icon: 'mute' });
  assert.equal(pill.dataset.dark, '1');

  // Auto-dismiss on timer flush (first flush triggers hide, second removes pill)
  env.flushTimers();
  assert.equal(pill.dataset.visible, '0');
  env.flushTimers();
  assert.equal(env.doc.getElementById(ID_ACTION_TOAST), null);

  // Viewer open suppresses toast
  viewerOpen = true;
  toast.show('Should not show', { icon: 'check' });
  assert.equal(env.doc.getElementById(ID_ACTION_TOAST), null);

  toast.dispose();
  assert.equal(env.doc.getElementById(ID_ACTION_TOAST), null);
}

// ---------------------------------------------------------------------------
// 8. Verified-success __fmessSetMessengerPref & muteCurrentChat SVG verification
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  let shouldFail = false;
  let commitModule = {
    commit: () => (shouldFail ? Promise.reject(new Error('network')) : Promise.resolve()),
  };
  let relayEnv = {};
  const resolveMod = (name) => {
    if (name === 'MWInboxSettingsDialog.entrypoint') return { root: { load: () => Promise.resolve() } };
    if (name === 'MWChatChangeSoundsSettingMutation') return commitModule;
    if (name === 'CometRelayEnvironment') return relayEnv;
    return null;
  };
  env.win.require = resolveMod;
  env.rt.loadModules = (names) => Promise.resolve(names.map(resolveMod));
  env.win.requireLazy = (names, cb) => {
    void env.rt.loadModules(names).then((resolved) => cb(...resolved));
  };

  const prevMatchMedia = globalThis.matchMedia;
  const prevMO = globalThis.MutationObserver;
  globalThis.matchMedia = () => ({ matches: false, addEventListener: () => {} });
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  try {
    const prefsHandle = installMessengerPrefs(env.rt, {
      soundController: {
        installAudioOverrides() {},
        wrapSoundPlayer: () => false,
        shouldRing: async () => false,
        getLastSound: () => ({ at: 0, played: Promise.resolve(false) }),
      },
    });

    // Success returns true and updates pref
    const ok1 = await env.win.__fmessSetMessengerPref('soundsOn', false);
    assert.equal(ok1, true);
    assert.equal(prefsHandle.getPrefs()?.soundsOn, false);

    // Mutation failure rolls back optimistic state and returns false
    shouldFail = true;
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const ok2 = await env.win.__fmessSetMessengerPref('soundsOn', true);
      assert.equal(ok2, false);
      assert.equal(prefsHandle.getPrefs()?.soundsOn, false);
    } finally {
      console.warn = origWarn;
    }

    // Missing module returns false and preserves state
    commitModule = null;
    relayEnv = null;
    console.warn = () => {};
    try {
      const ok3 = await env.win.__fmessSetMessengerPref('soundsOn', true);
      assert.equal(ok3, false);
      assert.equal(prefsHandle.getPrefs()?.soundsOn, false);
    } finally {
      console.warn = origWarn;
    }
  } finally {
    if (prevMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = prevMatchMedia;
    if (prevMO === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = prevMO;
  }
}

{
  // muteCurrentChat verifies SVG path flip before firing onChatMuteResult
  const env = createFakeEnv('/messages/t/101/');
  const details = env.attach(env.doc.body, new FakeEl('div', { 'data-fmess-ui': 'details' }));
  const muteBtn = env.attach(details, new FakeEl('div', { role: 'button', 'data-fmess-ui': 'details-mute' }));
  const svg = env.attach(muteBtn, new FakeEl('svg'));
  const pathEl = env.attach(svg, new FakeEl('path', { d: 'M2.5 6a5.5 5.5 0 0 1 11 0v2.053' }));

  const results = [];
  const store = createShortcutStore();
  installShortcuts(env.rt, {
    store,
    onChatsPage: () => true,
    isViewerOpen: () => false,
    onChatMuteResult: (muted) => results.push(muted),
  });

  // Click without SVG flip -> no callback even after timers flush
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }));
  for (let i = 0; i < 40; i += 1) env.flushTimers();
  assert.deepEqual(results, []);

  // Thread switch during mute poll must cancel confirmation even if next thread is already muted
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }));
  env.rt.loc.pathname = '/messages/t/202/';
  pathEl.setAttribute('d', 'M2.5 6c0-.322.028-.637.081-.943');
  for (let i = 0; i < 5; i += 1) env.flushTimers();
  assert.deepEqual(results, []);
  env.rt.loc.pathname = '/messages/t/101/';
  pathEl.setAttribute('d', 'M2.5 6a5.5 5.5 0 0 1 11 0v2.053');

  // Click with SVG path flipping to muted -> callback fires with true
  muteBtn.click = () => {
    muteBtn.clicked += 1;
    pathEl.setAttribute('d', 'M2.5 6c0-.322.028-.637.081-.943');
  };
  env.win.dispatch('keydown', keyEvent({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }));
  env.flushTimers();
  assert.deepEqual(results, [true]);
}

// ---------------------------------------------------------------------------
// 9. Sidebar hideSidebarToggle & collapseSearchIfExpanded
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  env.rt.withRoot = (fn) => fn(env.doc.documentElement);
  const nav = env.attach(env.doc.body, new FakeEl('div', { role: 'navigation' }));
  nav.rect = { left: 0, top: 0, width: 360, height: 800, right: 360, bottom: 800 };
  const header = env.attach(env.doc.body, new FakeEl('div', { 'data-fmess-ui': 'chat-header' }));
  const headerRow = env.attach(header, new FakeEl('div'));
  env.attach(headerRow, new FakeEl('h2', { _text: 'Chat Title' }));
  const sidebar = installSidebar(
    env.rt,
    { hideSidebarToggle: true, sidebarCollapsed: false, sidebarCollapseMode: 'hidden' },
    { onChatsPage: () => true },
  );
  sidebar.syncUi();

  // Header toggle button is mounted but hidden while hideSidebarToggle is true
  const headerBtn = env.doc.getElementById('fmess-sidebar-toggle');
  assert.ok(headerBtn);
  assert.equal(headerBtn.hidden, true);

  // Keyboard toggle still works when toggle buttons are hidden, and floating button stays hidden
  assert.equal(sidebar.isCollapsed(), false);
  sidebar.toggle();
  assert.equal(sidebar.isCollapsed(), true);
  const initialFloat = env.doc.getElementById('fmess-sidebar-toggle-float');
  assert.ok(!initialFloat || initialFloat.hidden === true);

  // Temporary search expansion collapses back cleanly via collapseSearchIfExpanded()
  assert.equal(sidebar.expandForSearch(), true);
  assert.equal(sidebar.isCollapsed(), false);
  sidebar.collapseSearchIfExpanded();
  assert.equal(sidebar.isCollapsed(), true);

  // Live setHideToggle(false) restores header button (and float when header absent)
  sidebar.setHideToggle(false);
  assert.equal(headerBtn.hidden, false);
  header.remove();
  sidebar.syncUi();
  const floatBtn = env.doc.getElementById('fmess-sidebar-toggle-float');
  assert.ok(floatBtn);
  assert.equal(floatBtn.hidden, false);

  // Re-hiding hides floating toggle again
  sidebar.setHideToggle(true);
  assert.equal(floatBtn.hidden, true);
}

// ---------------------------------------------------------------------------
// 10. Keydown fast path: zero DOM reads on ordinary typing, full chord parity
// ---------------------------------------------------------------------------
{
  const env = createFakeEnv('/messages/t/101/');
  const main = env.attach(env.doc.body, new FakeEl('div', { role: 'main' }));
  const composer = env.attach(main, new FakeEl('div', { role: 'textbox', contenteditable: 'true' }));
  env.doc.activeElement = composer;

  let composerFocusedCalls = 0;
  let rectCalls = 0;
  let viewerOpenCalls = 0;
  let formattingEnabled = true;
  let inComposer = true;
  let viewerOpen = false;
  const origRect = composer.getBoundingClientRect.bind(composer);
  composer.getBoundingClientRect = () => {
    rectCalls += 1;
    return origRect();
  };

  const events = [];
  const store = createShortcutStore();
  installShortcuts(env.rt, {
    store,
    onChatsPage: () => true,
    isViewerOpen: () => {
      viewerOpenCalls += 1;
      return viewerOpen;
    },
    isComposerFocused: () => {
      composerFocusedCalls += 1;
      composer.getBoundingClientRect();
      return inComposer;
    },
    isComposerFormattingEnabled: () => formattingEnabled,
    onToggleSidebar: () => events.push('sidebar'),
    onFormatComposer: (kind) => {
      events.push(`format:${kind}`);
      return true;
    },
    onComposerKeyDown: (ev) => {
      events.push(`autowrap:${ev.key}`);
      return true;
    },
    onMruTab: () => {
      events.push('mru-tab');
      return true;
    },
    onViewerZoom: (dir) => events.push(`viewer:${dir}`),
  });

  const resetCounts = () => {
    composerFocusedCalls = 0;
    rectCalls = 0;
    viewerOpenCalls = 0;
    events.length = 0;
  };

  // Ordinary typing, navigation, bare modifiers, Dead keys, Meta chords, and Ctrl+A
  const ordinaryKeys = [
    { key: 'a', code: 'KeyA' },
    { key: 'A', code: 'KeyA', shiftKey: true },
    { key: ' ', code: 'Space' },
    { key: '1', code: 'Digit1' },
    { key: 'Backspace', code: 'Backspace' },
    { key: 'Enter', code: 'Enter' },
    { key: 'ArrowLeft', code: 'ArrowLeft' },
    { key: 'ArrowRight', code: 'ArrowRight' },
    { key: 'ArrowUp', code: 'ArrowUp' },
    { key: 'ArrowDown', code: 'ArrowDown' },
    { key: 'Tab', code: 'Tab' },
    { key: 'Dead', code: 'Backquote' },
    { key: 'Shift', code: 'ShiftLeft', shiftKey: true },
    { key: 'Control', code: 'ControlLeft', ctrlKey: true },
    { key: 'Alt', code: 'AltLeft', altKey: true },
    { key: 'k', code: 'KeyK', metaKey: true },
    { key: 'a', code: 'KeyA', ctrlKey: true },
    { key: 'F11', code: 'F11', shiftKey: true },
  ];
  for (const props of ordinaryKeys) {
    resetCounts();
    env.win.dispatch('keydown', keyEvent(props));
    assert.equal(composerFocusedCalls, 0, `expected 0 isComposerFocused calls for ${JSON.stringify(props)}`);
    assert.equal(rectCalls, 0, `expected 0 getBoundingClientRect calls for ${JSON.stringify(props)}`);
    assert.equal(viewerOpenCalls, 0, `expected 0 isViewerOpen calls for ${JSON.stringify(props)}`);
    assert.equal(events.length, 0, `expected no action for ${JSON.stringify(props)}`);
  }

  // IME composing / keyCode 229 exits before any DOM reads even on chords or triggers
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: '`', code: 'Backquote', isComposing: true }));
  env.win.dispatch('keydown', keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, keyCode: 229 }));
  assert.equal(composerFocusedCalls, 0);
  assert.equal(rectCalls, 0);
  assert.equal(viewerOpenCalls, 0);
  assert.equal(events.length, 0);

  // Markdown auto-wrap triggers work (both shifted US and bare non-US keys)
  for (const evProps of [
    { key: '`', code: 'Backquote', shiftKey: false },
    { key: '*', code: 'Digit8', shiftKey: true },
    { key: '*', code: 'BracketRight', shiftKey: false },
    { key: '_', code: 'Minus', shiftKey: true },
    { key: '~', code: 'Backquote', shiftKey: true },
  ]) {
    resetCounts();
    const ev = keyEvent(evProps);
    env.win.dispatch('keydown', ev);
    assert.deepEqual(events, [`autowrap:${evProps.key}`]);
    assert.equal(ev._prevented, true);
  }

  // Disabled composer formatting skips DOM reads for auto-wrap triggers and Ctrl+B
  formattingEnabled = false;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: '`', code: 'Backquote' }));
  env.win.dispatch('keydown', keyEvent({ key: '*', code: 'Digit8', shiftKey: true }));
  assert.equal(composerFocusedCalls, 0);
  assert.equal(rectCalls, 0);
  assert.equal(viewerOpenCalls, 0);
  assert.equal(events.length, 0);

  // With formatting disabled, Ctrl+B skips isComposerFocused and resolves toggle-sidebar,
  // still yielding to fieldWithCursor when focus is in an editable field.
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 0);
  assert.equal(events.length, 0);
  env.doc.activeElement = env.doc.body;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 0);
  assert.deepEqual(events, ['sidebar']);
  env.doc.activeElement = composer;
  formattingEnabled = true;

  // Auto-wrap suppressed outside composer or when viewer is open
  inComposer = false;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: '`', code: 'Backquote' }));
  assert.equal(events.length, 0);
  inComposer = true;
  viewerOpen = true;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: '`', code: 'Backquote' }));
  assert.equal(events.length, 0);
  viewerOpen = false;

  // Ctrl+B precedence: bold inside composer, sidebar outside
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 1);
  assert.deepEqual(events, ['format:bold']);

  inComposer = false;
  env.doc.activeElement = env.doc.body;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 1);
  assert.deepEqual(events, ['sidebar']);
  env.doc.activeElement = composer;

  // Composer-only Ctrl+I does not call isViewerOpen when outside composer
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'i', code: 'KeyI', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 1);
  assert.equal(viewerOpenCalls, 0);
  assert.equal(events.length, 0);

  inComposer = true;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'i', code: 'KeyI', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 1);
  assert.deepEqual(events, ['format:italic']);

  // Ctrl+Dead with Backquote code still triggers format-code
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'Dead', code: 'Backquote', ctrlKey: true }));
  assert.deepEqual(events, ['format:code']);

  // Global-only Ctrl+K skips isComposerFocused entirely
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'k', code: 'KeyK', ctrlKey: true }));
  assert.equal(composerFocusedCalls, 0);
  assert.equal(rectCalls, 0);

  // Bare F11 invokes fullscreen; custom rebound bare F2 (global & composer) and Ctrl+Shift+Q work
  const invokedBefore = env.invoked.length;
  env.win.dispatch('keydown', keyEvent({ key: 'F11', code: 'F11' }));
  assert.equal(env.invoked.length, invokedBefore + 1);
  assert.equal(env.invoked.at(-1)?.args?.id, 'toggle-fullscreen');

  store.setBinding('toggle-sidebar', 'F2');
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'F2', code: 'F2' }));
  assert.equal(composerFocusedCalls, 0);
  assert.deepEqual(events, ['sidebar']);

  store.setBinding('format-bold', 'F3');
  inComposer = true;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'F3', code: 'F3' }));
  assert.equal(composerFocusedCalls, 1);
  assert.deepEqual(events, ['format:bold']);

  store.setBinding('toggle-sidebar', 'Ctrl+Shift+KeyQ');
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true }));
  assert.deepEqual(events, ['sidebar']);

  // Ctrl+Tab MRU and viewer zoom remain intact
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: 'Tab', code: 'Tab', ctrlKey: true }));
  assert.deepEqual(events, ['mru-tab']);
  viewerOpen = true;
  resetCounts();
  env.win.dispatch('keydown', keyEvent({ key: '=', code: 'Equal', ctrlKey: true }));
  assert.deepEqual(events, ['viewer:in']);
}

console.log('PASS keyboard-ergonomics');
