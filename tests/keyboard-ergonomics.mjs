// Unit tests for keyboard ergonomics: shortcut registry/rebind store,
// composer auto-refocus guards, expanded shortcut dispatch, and hold-Ctrl hints.
// `node tests/keyboard-ergonomics.mjs`
import assert from 'node:assert/strict';
import { findComposerTextbox } from '../src-tauri/src/inject/dom/queries.ts';
import { hasBlockingOverlay, installComposerFocus } from '../src-tauri/src/inject/features/composer-focus.ts';
import { installShortcutHints } from '../src-tauri/src/inject/features/shortcut-hints.ts';
import {
  createShortcutStore,
  eventToChord,
  formatChordInline,
  formatChordKeys,
  isBindableChord,
  isReservedChord,
  SHORTCUT_DEFS,
} from '../src-tauri/src/inject/features/shortcut-registry.ts';
import { installShortcuts } from '../src-tauri/src/inject/features/shortcuts.ts';

class FakeEl {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.dataset = {};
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

console.log('PASS keyboard-ergonomics');
