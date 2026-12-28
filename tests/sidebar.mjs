// Unit tests for features/sidebar.ts, collapsed-aware dom/queries.ts,
// panes.ts collapsed scoping, and shortcuts.ts Ctrl+B / Ctrl+Shift+E / Ctrl+K.
// `node tests/sidebar.mjs`
import { chatLinks } from '../src-tauri/src/inject/dom/queries.ts';
import { extractChatSummary } from '../src-tauri/src/inject/features/notifications.ts';
import { installPanes } from '../src-tauri/src/inject/features/panes.ts';
import { installShortcuts } from '../src-tauri/src/inject/features/shortcuts.ts';
import { installSidebar, normalizeSidebarMode } from '../src-tauri/src/inject/features/sidebar.ts';
import {
  ATTR_LIST_PANE,
  ATTR_RESIZING,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_SIDEBAR_MODE,
  ATTR_SIDEBAR_PEEK,
  ID_SIDEBAR_HOTZONE,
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
    this.inert = false;
    this.nodeType = 1;
    this.isConnected = false;
    this.listeners = new Map();
    this.rect = { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
    this._classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    this.classList = {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      contains: (c) => this._classes.has(c),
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
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn),
    );
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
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

  const invokeCalls = [];
  const timers = new Map();
  let nextTimerId = 1;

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
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    requestAnimationFrame(fn) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame(id) {
      if (id > 0 && id <= rafQueue.length) rafQueue[id - 1] = null;
    },
    invoke: async (cmd, args) => {
      invokeCalls.push({ cmd, args });
    },
  };

  const flushRaf = () => {
    while (rafQueue.length) {
      const fn = rafQueue.shift();
      if (fn) fn();
    }
  };

  const flushTimers = () => {
    const entries = [...timers.entries()];
    timers.clear();
    for (const [, fn] of entries) fn();
  };

  return { rt, win, doc, root, body, sessionStorage, localStorage, invokeCalls, flushRaf, flushTimers };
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

  check('tooltip advertises Ctrl+Shift+E', toggleBtn.title.includes('Ctrl+Shift+E'));
  check('initial boot does not set sidebar animated attr', !env.root.hasAttribute('data-fmess-sidebar-animated'));

  toggleBtn.click();
  check('clicking header toggle collapses sidebar', sidebar.isCollapsed() === true && env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED));
  check(
    'persists collapse to sessionStorage and invokes set_sidebar_collapsed',
    env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1' &&
      env.invokeCalls.some((c) => c.cmd === 'set_sidebar_collapsed' && c.args?.collapsed === true),
  );
  check('sets sidebar animated attr after explicit toggle', env.root.hasAttribute('data-fmess-sidebar-animated'));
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

// 8. inert + focus recovery on collapse, peek, and expandForSearch
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  const chatRowLink = env.doc.createElement('a');
  chatRowLink.setAttribute('href', '/messages/t/100/');
  list.append(chatRowLink);
  const main = env.doc.createElement('div');
  main.setAttribute('role', 'main');
  const composer = env.doc.createElement('div');
  composer.setAttribute('role', 'textbox');
  composer.setAttribute('contenteditable', 'true');
  main.append(composer);
  env.body.append(list, main);

  const sidebar = installSidebar(env.rt, {}, { onChatsPage: () => true });
  chatRowLink.focus();
  check('focus starts inside list before collapse', env.doc.activeElement === chatRowLink && !list.inert);

  sidebar.setCollapsed(true);
  check('hidden collapse sets list.inert = true', list.inert === true);
  check('collapsing moves focus out of inert list to composer', env.doc.activeElement === composer);

  sidebar.expandForSearch();
  check('expandForSearch clears list.inert', list.inert === false);

  sidebar.toggle();
  check('recollapse restores list.inert', list.inert === true);

  sidebar.setMode('rail');
  check('rail mode keeps list interactive (inert = false)', list.inert === false);

  sidebar.setMode('peek');
  check('un-peeked peek mode sets list.inert = true', list.inert === true);
  const hotzone = env.doc.getElementById(ID_SIDEBAR_HOTZONE);
  hotzone.dispatch('pointerenter', {});
  check('peeking clears list.inert = false', env.root.hasAttribute(ATTR_SIDEBAR_PEEK) && list.inert === false);
}

// 9. Mid-drag cancelDrag strips inline styles and does not save widths
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  list.rect = { left: 0, top: 0, width: 320, height: 800, right: 320, bottom: 800 };
  const main = env.doc.createElement('div');
  main.setAttribute('role', 'main');
  main.rect = { left: 320, top: 0, width: 900, height: 800, right: 1220, bottom: 800 };
  env.body.append(list, main);

  const origGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ minWidth: '200px' });
  try {
    const panes = installPanes(env.rt, {});
    panes.attachEdges({ list, details: null });
    const listEdge = list.children.find((c) => c.dataset?.pane === 'list');
    const sidebar = installSidebar(env.rt, {}, {
      onChatsPage: () => true,
      onBeforeCollapse: () => panes.cancelDrag('list'),
    });

    listEdge.dispatch('pointerdown', {
      button: 0,
      clientX: 320,
      pointerId: 1,
      preventDefault() {},
      stopPropagation() {},
    });
    listEdge.dispatch('pointermove', { clientX: 440 });
    env.flushRaf();
    check(
      'drag writes inline width and sets resizing attr',
      env.root.hasAttribute(ATTR_RESIZING) &&
        listEdge.classList.contains('dragging') &&
        list.style.props.width === '440px',
    );

    sidebar.setCollapsed(true);
    check(
      'collapse mid-drag cancels drag, clears inline styles and resizing attr without saving widths',
      !env.root.hasAttribute(ATTR_RESIZING) &&
        !listEdge.classList.contains('dragging') &&
        !('width' in list.style.props) &&
        !('flex' in list.style.props) &&
        !env.invokeCalls.some((c) => c.cmd === 'set_pane_widths'),
    );
  } finally {
    globalThis.getComputedStyle = origGetComputedStyle;
  }
}

// 10. peek stays open while a visible [role="menu"] is open
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  const main = env.doc.createElement('div');
  main.setAttribute('role', 'main');
  const menu = env.doc.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.rect = { left: 90, top: 100, width: 180, height: 200, right: 270, bottom: 300 };
  env.body.append(list, main, menu);

  const origElement = globalThis.Element;
  globalThis.Element = FakeElement;
  try {
    const sidebar = installSidebar(env.rt, { sidebarCollapseMode: 'peek', sidebarCollapsed: true }, { onChatsPage: () => true });
    sidebar.syncUi();
    const hotzone = env.doc.getElementById(ID_SIDEBAR_HOTZONE);
    hotzone.dispatch('pointerenter', {});
    check('peek opens on hotzone pointerenter', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // Move pointer over main while menu is visible -> peek stays open
    env.doc.dispatch('pointermove', { target: main, clientX: 200 });
    env.flushTimers();
    check('peek stays open while visible [role="menu"] exists', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // Close menu -> pointermove outside collapses peek after timer
    menu.remove();
    env.doc.dispatch('pointermove', { target: main, clientX: 200 });
    env.flushTimers();
    check('peek closes after menu is dismissed and pointer leaves list', !env.root.hasAttribute(ATTR_SIDEBAR_PEEK));
  } finally {
    globalThis.Element = origElement;
  }
}

// 11. chatSummary extracts sender & preview while collapsed (0x0 rects)
{
  const env = makeEnv();
  env.root.setAttribute(ATTR_SIDEBAR_COLLAPSED, '');
  const row = env.doc.createElement('a');
  row.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const avatar = env.doc.createElement('img');
  avatar.alt = 'Alice Avatar';
  avatar.src = 'https://example.invalid/avatar.jpg';
  avatar.setAttribute('width', '48');
  avatar.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const srSpan = env.doc.createElement('span');
  srSpan.setAttribute('aria-hidden', 'true');
  srSpan.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const srText = { nodeType: 3, textContent: 'Hidden badge', parentElement: srSpan };
  const nameSpan = env.doc.createElement('span');
  nameSpan.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const nameText = { nodeType: 3, textContent: 'Alice', parentElement: nameSpan };
  const previewSpan = env.doc.createElement('span');
  previewSpan.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const previewText = { nodeType: 3, textContent: 'See you at 5', parentElement: previewSpan };
  const dotSpan = env.doc.createElement('span');
  dotSpan.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const dotText = { nodeType: 3, textContent: '·', parentElement: dotSpan };
  const ageSpan = env.doc.createElement('span');
  ageSpan.rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const ageText = { nodeType: 3, textContent: '1m', parentElement: ageSpan };
  row.append(avatar, srSpan, nameSpan, previewSpan, dotSpan, ageSpan);
  env.body.append(row);

  const nodes = [avatar, srSpan, srText, nameSpan, nameText, previewSpan, previewText, dotSpan, dotText, ageSpan, ageText];
  env.doc.createTreeWalker = () => {
    let i = 0;
    return { nextNode: () => nodes[i++] ?? null };
  };
  const origNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
  try {
    const summary = extractChatSummary(env.doc, row);
    check(
      'chatSummary extracts sender name and preview while collapsed (skipping avatar and aria-hidden)',
      summary.name === 'Alice' && summary.preview === 'See you at 5',
      summary,
    );
  } finally {
    globalThis.NodeFilter = origNodeFilter;
  }
}

// 12. Rust settings.sidebarCollapsed restores collapsed on boot even with empty sessionStorage
{
  const env = makeEnv({}, {});
  const sidebar = installSidebar(env.rt, { sidebarCollapsed: true, sidebarCollapseMode: 'rail' }, { onChatsPage: () => true });
  check(
    'sidebarCollapsed: true in settings restores collapsed with empty sessionStorage',
    sidebar.isCollapsed() === true &&
      env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED) &&
      env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1',
  );
  sidebar.setCollapsed(false);
  check(
    'setCollapsed(false) persists false via set_sidebar_collapsed IPC',
    sidebar.isCollapsed() === false &&
      env.sessionStorage.getItem('fmess.sidebarCollapsed') === '0' &&
      env.invokeCalls.some((c) => c.cmd === 'set_sidebar_collapsed' && c.args?.collapsed === false),
  );
}

// 13. Closed #fmess-account-menu[data-open="0"] with role="menu" and non-zero rect does NOT pin peek open
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  const main = env.doc.createElement('div');
  main.setAttribute('role', 'main');
  const accountMenu = env.doc.createElement('div');
  accountMenu.id = 'fmess-account-menu';
  accountMenu.setAttribute('role', 'menu');
  accountMenu.setAttribute('data-open', '0');
  accountMenu.rect = { left: 16, top: 64, width: 276, height: 220, right: 292, bottom: 284 };
  env.body.append(list, main, accountMenu);

  const origElement = globalThis.Element;
  globalThis.Element = FakeElement;
  try {
    const sidebar = installSidebar(
      env.rt,
      { sidebarCollapseMode: 'peek', sidebarCollapsed: true },
      { onChatsPage: () => true },
    );
    sidebar.syncUi();
    const hotzone = env.doc.getElementById(ID_SIDEBAR_HOTZONE);
    hotzone.dispatch('pointerenter', {});
    check('peek opens on hotzone pointerenter with closed account menu present', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // When data-open="1", peek stays open
    accountMenu.setAttribute('data-open', '1');
    env.doc.dispatch('pointermove', { target: main, clientX: 200 });
    env.flushTimers();
    check('peek stays open while #fmess-account-menu has data-open="1"', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // Once closed (data-open="0"), even with 276x220 rect, peek closes on pointer leave
    accountMenu.setAttribute('data-open', '0');
    env.doc.dispatch('pointermove', { target: main, clientX: 200 });
    env.flushTimers();
    check(
      'closed #fmess-account-menu[data-open="0"] with non-zero rect does not pin peek open',
      !env.root.hasAttribute(ATTR_SIDEBAR_PEEK),
    );
  } finally {
    globalThis.Element = origElement;
  }
}

// 14. sessionStorage "0" takes precedence over stale baked settings.sidebarCollapsed: true on reload,
//     and syncCollapsedFromSettings updates quietly without animating or re-invoking IPC
{
  const env = makeEnv({ 'fmess.sidebarCollapsed': '0' }, {});
  const sidebar = installSidebar(
    env.rt,
    { sidebarCollapsed: true, sidebarCollapseMode: 'hidden' },
    { onChatsPage: () => true },
  );
  check(
    'sessionStorage "0" overrides stale baked settings.sidebarCollapsed: true on reload',
    sidebar.isCollapsed() === false && !env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED),
  );

  sidebar.syncCollapsedFromSettings(false);
  check(
    'syncCollapsedFromSettings(false) is a quiet no-op when already expanded',
    sidebar.isCollapsed() === false &&
      !env.root.hasAttribute('data-fmess-sidebar-animated') &&
      env.invokeCalls.length === 0,
  );

  sidebar.syncCollapsedFromSettings(true);
  check(
    'syncCollapsedFromSettings(true) collapses quietly without animating or invoking set_sidebar_collapsed',
    sidebar.isCollapsed() === true &&
      env.root.hasAttribute(ATTR_SIDEBAR_COLLAPSED) &&
      env.sessionStorage.getItem('fmess.sidebarCollapsed') === '1' &&
      !env.root.hasAttribute('data-fmess-sidebar-animated') &&
      !env.invokeCalls.some((c) => c.cmd === 'set_sidebar_collapsed'),
  );
}

// 15. Collapsed peek mode skips menu queries on pointermove outside list/hotzone while idle,
//     and preserves hotzone enter, open-menu stay-open, leave-timer cancel, and hide checks.
{
  const env = makeEnv();
  const list = env.doc.createElement('div');
  list.setAttribute(ATTR_LIST_PANE, '');
  const main = env.doc.createElement('div');
  main.setAttribute('role', 'main');
  env.body.append(list, main);

  const origElement = globalThis.Element;
  globalThis.Element = FakeElement;
  try {
    const sidebar = installSidebar(
      env.rt,
      { sidebarCollapseMode: 'peek', sidebarCollapsed: true },
      { onChatsPage: () => true },
    );
    sidebar.syncUi();
    const hotzone = env.doc.getElementById(ID_SIDEBAR_HOTZONE);

    let menuQueries = 0;
    let menuIdLookups = 0;
    const origQS = env.doc.querySelector;
    const origQSA = env.doc.querySelectorAll;
    const origGetById = env.doc.getElementById;
    env.doc.querySelector = (sel) => {
      if (typeof sel === 'string' && sel.includes('[role="menu"]')) menuQueries += 1;
      return origQS.call(env.doc, sel);
    };
    env.doc.querySelectorAll = (sel) => {
      if (typeof sel === 'string' && sel.includes('[role="menu"]')) menuQueries += 1;
      return origQSA.call(env.doc, sel);
    };
    env.doc.getElementById = (id) => {
      if (id === 'fmess-account-menu' || id === 'fmess-pinned-fallback-menu') menuIdLookups += 1;
      return origGetById.call(env.doc, id);
    };

    // Sweep pointer across main chat pane while collapsed in peek mode and not peeking
    for (let x = 120; x <= 720; x += 60) {
      env.doc.dispatch('pointermove', { target: main, clientX: x });
    }
    check(
      'idle peek pointermove on main triggers 0 menu DOM queries',
      menuQueries === 0 && menuIdLookups === 0 && !env.root.hasAttribute(ATTR_SIDEBAR_PEEK),
      { menuQueries, menuIdLookups },
    );

    // Hotzone left-edge pointermove opens peek cleanly
    env.doc.dispatch('pointermove', { target: hotzone, clientX: 4 });
    check('hotzone pointermove at x<=10 opens peek', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // Moving onto main while peeking checks menus and keeps peek open when a menu is open
    const menu = env.doc.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.rect = { left: 90, top: 100, width: 180, height: 200, right: 270, bottom: 300 };
    env.body.append(menu);
    const beforeOpenCheck = menuQueries;
    env.doc.dispatch('pointermove', { target: main, clientX: 300 });
    env.flushTimers();
    check(
      'pointermove while peeking checks open menu and keeps peek open',
      menuQueries > beforeOpenCheck && env.root.hasAttribute(ATTR_SIDEBAR_PEEK),
      { menuQueries, beforeOpenCheck },
    );

    // Removing menu -> pointermove schedules leave timer; moving onto a menu before expiry cancels it
    menu.remove();
    env.doc.dispatch('pointermove', { target: main, clientX: 300 });
    const readdedMenu = env.doc.createElement('div');
    readdedMenu.setAttribute('role', 'menu');
    readdedMenu.rect = { left: 90, top: 100, width: 180, height: 200, right: 270, bottom: 300 };
    env.body.append(readdedMenu);
    env.doc.dispatch('pointermove', { target: readdedMenu, clientX: 120 });
    env.flushTimers();
    check('moving onto menu cancels pending peek leave timer', env.root.hasAttribute(ATTR_SIDEBAR_PEEK));

    // Leaving with no menu closes peek on leave-timer expiry after final menu check
    readdedMenu.remove();
    const beforeHide = menuQueries;
    env.doc.dispatch('pointermove', { target: main, clientX: 300 });
    env.flushTimers();
    check(
      'leave timer checks menus before hiding peek',
      menuQueries > beforeHide && !env.root.hasAttribute(ATTR_SIDEBAR_PEEK),
      { menuQueries, beforeHide },
    );

    // Restoring idle state returns to 0 menu queries on main pointermove
    const afterHideQueries = menuQueries;
    const afterHideIds = menuIdLookups;
    env.doc.dispatch('pointermove', { target: main, clientX: 400 });
    check(
      'idle peek after hide returns to 0 menu DOM queries',
      menuQueries === afterHideQueries && menuIdLookups === afterHideIds,
      { menuQueries, afterHideQueries, menuIdLookups, afterHideIds },
    );

    env.doc.querySelector = origQS;
    env.doc.querySelectorAll = origQSA;
    env.doc.getElementById = origGetById;
  } finally {
    globalThis.Element = origElement;
  }
}

if (failures > 0) {
  console.error(`\n[sidebar] ${failures} check(s) failed`);
  process.exit(1);
}
console.log('\n[sidebar] all checks passed');
