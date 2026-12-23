// Unit tests for features/sidebar.ts, collapsed-aware dom/queries.ts,
// panes.ts collapsed scoping, and shortcuts.ts Ctrl+B / Ctrl+Shift+E / Ctrl+K.
// `node tests/sidebar.mjs`
import { chatLinks } from '../src-tauri/src/inject/dom/queries.ts';
import { installPanes } from '../src-tauri/src/inject/features/panes.ts';
import { installShortcuts } from '../src-tauri/src/inject/features/shortcuts.ts';
import { installSidebar, normalizeSidebarMode } from '../src-tauri/src/inject/features/sidebar.ts';
import {
  ATTR_LIST_PANE,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_SIDEBAR_MODE,
  ATTR_SIDEBAR_PEEK,
  ID_SIDEBAR_TOGGLE,
  ID_SIDEBAR_TOGGLE_FLOAT,
} from '../src-tauri/src/inject/theme/contract.ts';

class FakeStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, val) {
    this.map.set(key, String(val));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.hidden = false;
    this.isConnected = false;
    this.listeners = new Map();
    this.rect = { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
    this.classList = {
      add() {},
      remove() {},
      contains: (c) => (this.attrs.class ?? '').split(/\s+/).includes(c),
    };
    this.style = {
      props: {},
      setProperty(k, v) {
        this.props[k] = String(v);
      },
      removeProperty(k) {
        delete this.props[k];
      },
    };
    for (const child of children) this.append(child);
  }
  get id() {
    return this.attrs.id ?? '';
  }
  set id(v) {
    this.attrs.id = v;
  }
  get className() {
    return this.attrs.class ?? '';
  }
  set className(v) {
    this.attrs.class = v;
  }
  get href() {
    return this.attrs.href ?? '';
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
    for (const child of this.children) child._setConnected(val);
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
      node._setConnected(this.isConnected);
    }
  }
  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      node.remove();
      node.parentElement = this;
      this.children.unshift(node);
      node._setConnected(this.isConnected);
    }
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
    this._setConnected(false);
  }
  addEventListener(type, fn, opts) {
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, signal: opts?.signal });
    this.listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    for (const entry of [...(this.listeners.get(type) ?? [])]) {
      if (entry.signal?.aborted) continue;
      entry.fn(event);
    }
  }
  matches(selector) {
    const parts = selector.split(',').map((s) => s.trim());
    return parts.some((part) => {
      const idMatch = part.match(/#([\w-]+)/);
      if (idMatch && this.id !== idMatch[1]) return false;
      const tagMatch = part.match(/^([a-z0-9]+)/i);
      if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
      for (const [, name, op, val] of part.matchAll(/\[([\w-]+)(?:(\*?=)"([^"]*)")?\]/g)) {
        const cur = this.getAttribute(name);
        if (cur === null) return false;
        if (op === '=' && cur !== val) return false;
        if (op === '*=' && !cur.includes(val)) return false;
      }
      return true;
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector) {
    const groups = selector.split(',').map((g) => g.trim().split(/\s+/));
    const out = [];
    const matchesGroup = (node, tokens) => {
      if (!node.matches(tokens[tokens.length - 1])) return false;
      let ancestor = node.parentElement;
      let idx = tokens.length - 2;
      while (ancestor && idx >= 0) {
        if (ancestor.matches(tokens[idx])) idx -= 1;
        ancestor = ancestor.parentElement;
      }
      return idx < 0;
    };
    const walk = (node) => {
      for (const child of node.children) {
        if (groups.some((tokens) => matchesGroup(child, tokens))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  focus() {
    this._focused = true;
    if (this._doc) this._doc.activeElement = this;
  }
  select() {
    this._selected = true;
  }
  click() {
    this._clicked = (this._clicked || 0) + 1;
    this.dispatch('click', {
      target: this,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function makeEnv(initialSession = {}, initialLocal = {}) {
  const sessionStorage = new FakeStorage();
  const localStorage = new FakeStorage();
  for (const [k, v] of Object.entries(initialSession)) sessionStorage.setItem(k, v);
  for (const [k, v] of Object.entries(initialLocal)) localStorage.setItem(k, v);

  const root = new FakeElement('html');
  root.isConnected = true;
  const body = new FakeElement('body');
  root.append(body);

  const docListeners = new Map();
  const winListeners = new Map();
  const rafQueue = [];

  const doc = {
    documentElement: root,
    body,
    activeElement: body,
    hidden: false,
    createElement(tag) {
      const el = new FakeElement(tag);
      el._doc = doc;
      return el;
    },
    getElementById(id) {
      return root.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      return root.querySelectorAll(sel);
    },
    addEventListener(type, fn, opts) {
      const list = docListeners.get(type) ?? [];
      list.push({ fn, signal: opts?.signal });
      docListeners.set(type, list);
    },
    dispatch(type, event = {}) {
      for (const entry of [...(docListeners.get(type) ?? [])]) {
        if (entry.signal?.aborted) continue;
        entry.fn(event);
      }
    },
  };

  const win = {
    opener: null,
    sessionStorage,
    localStorage,
    addEventListener(type, fn, opts) {
      const list = winListeners.get(type) ?? [];
      list.push({ fn, signal: opts?.signal });
      winListeners.set(type, list);
    },
    removeEventListener() {},
    dispatch(type, event = {}) {
      for (const entry of [...(winListeners.get(type) ?? [])]) {
        if (entry.signal?.aborted) continue;
        entry.fn(event);
      }
    },
  };

  const rt = {
    win,
    doc,
    loc: { pathname: '/messages/t/100' },
    withRoot(fn) {
      fn(root);
    },
    say(en) {
      return en;
    },
    setTimeout(fn) {
      return setTimeout(fn, 0);
    },
    clearTimeout(id) {
      clearTimeout(id);
    },
    requestAnimationFrame(fn) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    invoke: async () => {},
  };

  const flushRaf = () => {
    while (rafQueue.length) {
      const fn = rafQueue.shift();
      fn();
    }
  };

  return { rt, win, doc, root, body, sessionStorage, localStorage, flushRaf };
}

let failures = 0;
function check(name, cond, detail) {
  if (!cond) {
    failures += 1;
    console.error(`FAIL ${name}:`, detail ?? '');
  } else {
    console.log(`PASS ${name}`);
  }
}

// 1. Mode normalization
check(
  'normalizeSidebarMode handles valid and fallback values',
  normalizeSidebarMode(null) === 'hidden' &&
    normalizeSidebarMode(undefined) === 'hidden' &&
    normalizeSidebarMode('') === 'hidden' &&
    normalizeSidebarMode('rail') === 'rail' &&
    normalizeSidebarMode('peek') === 'peek' &&
    normalizeSidebarMode('bogus') === 'hidden',
);

// 2. Dual persistence: sessionStorage wins over localStorage; localStorage fallback mirrors into sessionStorage
{
  const env = makeEnv({}, { 'fmess.sidebarCollapsed': '1' });
  const sidebar = installSidebar(env.rt, {}, { onChatsPage: () => true });
  check('restores collapsed from localStorage fallback', sidebar.isCollapsed() === true);
  check('mirrors restored state into sessionStorage', env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1');
  check('sets root collapsed attr on boot', env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED));
  check('sets default hidden mode attr', env.root.getAttribute(ATTR_SIDEBAR_MODE) === 'hidden');
}

{
  const env = makeEnv({ 'fmess.sidebarCollapsed': '0' }, { 'fmess.sidebarCollapsed': '1' });
  const sidebar = installSidebar(env.rt, { sidebarCollapseMode: 'rail' }, { onChatsPage: () => true });
  check('sessionStorage 0 overrides localStorage 1', sidebar.isCollapsed() === false);
  check('sets rail mode attr from settings', env.root.getAttribute(ATTR_SIDEBAR_MODE) === 'rail');
}

// 3. Toggle, mode switching, and toggle button mounting
{
  const env = makeEnv();
  const header = env.doc.createElement('div');
  header.setAttribute('data-fmess-ui', 'chat-header');
  const row = env.doc.createElement('div');
  const titleLink = env.doc.createElement('a');
  titleLink.setAttribute('role', 'link');
  row.append(titleLink);
  header.append(row);
  env.body.append(header);

  let searchSyncs = 0;
  const sidebar = installSidebar(env.rt, {}, {
    onChatsPage: () => true,
    onScheduleSearchSync: () => {
      searchSyncs += 1;
    },
  });
  sidebar.syncUi();

  const toggleBtn = env.doc.getElementById(ID_SIDEBAR_TOGGLE);
  const floatBtn = env.doc.getElementById(ID_SIDEBAR_TOGGLE_FLOAT);
  check('mounts header toggle button in chat-header', Boolean(toggleBtn && toggleBtn.parentElement === row));
  check('keeps floating fallback hidden when header toggle is mounted', Boolean(floatBtn && floatBtn.hidden === true));

  toggleBtn.click();
  check('clicking header toggle collapses sidebar', sidebar.isCollapsed() === true && env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED));
  check('persists collapse to both storages', env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1' && env.localStorage.getItem('fmess.sidebarCollapsed') === '1');
  check('triggers search sync on toggle', searchSyncs > 0);

  sidebar.setMode('peek');
  check('updates mode attr dynamically to peek', env.root.getAttribute(ATTR_SIDEBAR_MODE) === 'peek');
  check('peek attr starts unset', !env.root.hasAttribute(ATTR_SIDEBAR_PEEK));
}

// 4. Ctrl+K temporary expand & auto-recollapse without clobbering persisted state
{
  const env = makeEnv({ 'fmess.sidebarCollapsed': '1' }, { 'fmess.sidebarCollapsed': '1' });
  const sidebar = installSidebar(env.rt, {}, { onChatsPage: () => true });
  check('starts collapsed before Ctrl+K', sidebar.isCollapsed() === true && sidebar.isPersistedCollapsed() === true);

  const expanded = sidebar.expandForSearch();
  check('expandForSearch returns true when collapsed', expanded === true);
  check('temporarily removes collapsed attr', !env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED) && sidebar.isCollapsed() === false);
  check('preserves persisted collapsed state in storage', sidebar.isPersistedCollapsed() === true && env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1');

  // Escape auto-recollapses
  env.win.dispatch('keydown', { key: 'Escape' });
  env.flushRaf();
  check('Escape auto-recollapses after search expand', sidebar.isCollapsed() === true && env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED));

  // Route change also auto-recollapses
  sidebar.expandForSearch();
  check('re-expanded for second search', sidebar.isCollapsed() === false);
  sidebar.onRouteChange();
  check('route change auto-recollapses', sidebar.isCollapsed() === true && env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED));

  // Explicit toggle while search-expanded collapses back cleanly
  sidebar.expandForSearch();
  sidebar.toggle();
  check('toggle while search-expanded collapses back', sidebar.isCollapsed() === true);
}

// 5. Shortcuts: Ctrl+B respects editable focus, Ctrl+Shift+E works everywhere
{
  const env = makeEnv();
  let toggles = 0;
  let beforeSearchCalls = 0;
  const textbox = env.doc.createElement('div');
  textbox.setAttribute('contenteditable', 'true');
  env.body.append(textbox);

  installShortcuts(env.rt, {
    onChatsPage: () => true,
    isViewerOpen: () => false,
    onToggleSidebar: () => {
      toggles += 1;
    },
    onBeforeSearch: () => {
      beforeSearchCalls += 1;
      return true;
    },
  });

  // Focus outside editable field -> Ctrl+B toggles
  env.doc.activeElement = env.body;
  let prevented = false;
  env.win.dispatch('keydown', {
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    code: 'KeyB',
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
  });
  check('Ctrl+B outside composer toggles sidebar', toggles === 1 && prevented);

  // Focus inside composer -> Ctrl+B does NOT toggle or preventDefault
  env.doc.activeElement = textbox;
  prevented = false;
  env.win.dispatch('keydown', {
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    code: 'KeyB',
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
  });
  check('Ctrl+B inside composer is ignored', toggles === 1 && !prevented);

  // Focus inside composer -> Ctrl+Shift+E STILL toggles
  prevented = false;
  env.win.dispatch('keydown', {
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    code: 'KeyE',
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
  });
  check('Ctrl+Shift+E inside composer toggles sidebar', toggles === 2 && prevented);

  // Ctrl+K calls onBeforeSearch
  env.win.dispatch('keydown', {
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    code: 'KeyK',
    preventDefault() {},
    stopPropagation() {},
  });
  check('Ctrl+K invokes onBeforeSearch hook', beforeSearchCalls === 1);
}

// 6. chatLinks works when collapsed even with 0px rects
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  const grid = env.doc.createElement('div');
  grid.setAttribute('role', 'grid');
  const row = env.doc.createElement('div');
  row.setAttribute('role', 'row');
  const link = env.doc.createElement('a');
  link.setAttribute('href', '/messages/t/200001/');
  link.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  row.append(link);
  grid.append(row);
  list.append(grid);
  env.body.append(list);

  check('chatLinks skips 0px links when expanded', chatLinks(env.doc).length === 0);
  env.root.setAttribute(ATTR_SIDEBAR_COLLAPSED, '');
  check('chatLinks returns connected list links when collapsed', chatLinks(env.doc).length === 1);
}

// 7. panes.ts scopes list width rule to :not([data-fmess-sidebar-collapsed])
{
  const env = makeEnv();
  installPanes(env.rt, { paneWidths: { list: 420 } });
  const styles = env.root.querySelectorAll('style').map((s) => s.textContent).join('\n');
  check(
    'panes.ts scopes list width selector with :not([data-fmess-sidebar-collapsed])',
    styles.includes(`:not([${ATTR_SIDEBAR_COLLAPSED}]) [${ATTR_LIST_PANE}]`),
  );
}

if (failures > 0) {
  console.error(`\n[sidebar] ${failures} check(s) failed`);
  process.exit(1);
}
console.log('\n[sidebar] all checks passed');
