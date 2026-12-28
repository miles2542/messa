// Unit tests for theme/hooks.ts lifecycle fast path, active caching, hover
// transition deduplication, Teams collapsed --fmess-buttons: none, WhatsApp
// negative bottom offsets, search-box lifecycle, and quick-reaction dedupe.
// `node tests/theme-hooks.mjs`
import { installThemeHooks } from '../src-tauri/src/inject/theme/hooks.ts';

const compound = (text) => {
  const tag = text.match(/^[a-z0-9]+/i)?.[0]?.toUpperCase() ?? null;
  const attrs = [...text.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map(([, name, value]) => [name, value]);
  const classes = [...text.matchAll(/\.([\w-]+)/g)].map(([, cls]) => cls);
  const idMatch = text.match(/#([\w-]+)/)?.[1] ?? null;
  return (el) =>
    (!tag || el.tagName === tag) &&
    (!idMatch || el.id === idMatch) &&
    classes.every((c) => el.classList.contains(c)) &&
    attrs.every(([name, value]) => (value === undefined ? name in el.attrs : el.attrs[name] === value));
};

class FakeNode {
  constructor() {
    this.parentElement = null;
  }
}

class FakeElement extends FakeNode {
  constructor(tag, attrs = {}, children = []) {
    super();
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.dataset = {};
    this.placeholder = attrs.placeholder ?? '';
    this.textContent = '';
    this.listeners = new Map();
    const self = this;
    this.style = {
      props: {},
      writes: 0,
      removes: 0,
      setProperty(k, v) {
        this.props[k] = String(v);
        this.writes += 1;
      },
      removeProperty(k) {
        if (k in this.props) {
          delete this.props[k];
          this.removes += 1;
        }
      },
      getPropertyValue(k) {
        return this.props[k] ?? '';
      },
      get cursor() {
        return this.props.cursor ?? '';
      },
      set cursor(v) {
        this.setProperty('cursor', v);
      },
    };
    this.classList = {
      contains: (c) => (self.attrs.class ?? '').split(/\s+/).includes(c),
    };
    this.rectReads = 0;
    this.rect = { left: 0, top: 0, width: 320, height: 600, right: 320, bottom: 600 };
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
  append(child) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
  }
  prepend(child) {
    child.remove();
    child.parentElement = this;
    this.children.unshift(child);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : Boolean(force);
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
    return on;
  }
  contains(other) {
    for (let el = other; el; el = el.parentElement) if (el === this) return true;
    return false;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((s) => this.matches(s));
    const trimmed = selector.trim();
    if (trimmed.startsWith(':scope > ')) {
      const rest = compound(trimmed.slice(':scope > '.length));
      return rest(this);
    }
    const parts = trimmed.split(/\s+(?![^[]*\])/).map(compound);
    if (!parts.at(-1)(this)) return false;
    let at = parts.length - 2;
    for (let el = this.parentElement; el && at >= 0; el = el.parentElement) if (parts[at](el)) at--;
    return at < 0;
  }
  querySelectorAll(selector) {
    if (selector.startsWith(':scope > ')) {
      const rest = compound(selector.slice(':scope > '.length));
      return this.children.filter(rest);
    }
    return [...this.descendants()].filter((el) => el.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }
  getBoundingClientRect() {
    this.rectReads += 1;
    return { ...this.rect };
  }
  addEventListener(type, fn, opts) {
    const entry = { fn, capture: Boolean(typeof opts === 'boolean' ? opts : opts?.capture) };
    const list = this.listeners.get(type) ?? [];
    list.push(entry);
    this.listeners.set(type, list);
    if (opts && typeof opts === 'object' && opts.signal) {
      opts.signal.addEventListener('abort', () => {
        const cur = this.listeners.get(type) ?? [];
        this.listeners.set(type, cur.filter((e) => e !== entry));
      }, { once: true });
    }
  }
  dispatch(type, event = {}) {
    for (const entry of [...(this.listeners.get(type) ?? [])]) {
      entry.fn(event);
    }
  }
  listenerCount() {
    let n = 0;
    for (const list of this.listeners.values()) n += list.length;
    return n;
  }
}

class FakeMutationObserver {
  static instances = [];
  constructor(cb) {
    this.cb = cb;
    this.targets = [];
    FakeMutationObserver.instances.push(this);
  }
  observe(target, opts) {
    this.targets.push({ target, opts });
  }
  disconnect() {
    this.targets = [];
  }
  fire(records = []) {
    this.cb(records, this);
  }
}

const origElement = globalThis.Element;
const origNode = globalThis.Node;
globalThis.Element = FakeElement;
globalThis.Node = FakeNode;

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
}

function createHarness({ session = {}, local = {} } = {}) {
  const root = new FakeElement('html', { 'data-fmess-chats': '' });
  const body = new FakeElement('body');
  root.append(body);
  const list = new FakeElement('div', { role: 'navigation', 'data-fmess-list': '' });
  const searchInput = new FakeElement('input', { type: 'search', placeholder: 'Search Messenger' });
  list.append(searchInput);
  body.append(list);

  const cssVars = new Map();
  const rafQueue = [];
  const timers = new Map();
  let nextTimerId = 1;
  let intervalCount = 0;
  let styleReadCount = 0;

  const doc = {
    documentElement: root,
    body,
    listeners: new Map(),
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    getElementById: (id) => root.querySelector(`#${id}`),
    addEventListener(type, fn, opts) {
      const entry = { fn, capture: Boolean(typeof opts === 'boolean' ? opts : opts?.capture) };
      const arr = this.listeners.get(type) ?? [];
      arr.push(entry);
      this.listeners.set(type, arr);
      if (opts && typeof opts === 'object' && opts.signal) {
        opts.signal.addEventListener('abort', () => {
          const cur = this.listeners.get(type) ?? [];
          this.listeners.set(type, cur.filter((e) => e !== entry));
        }, { once: true });
      }
    },
    dispatch(type, event = {}) {
      for (const entry of [...(this.listeners.get(type) ?? [])]) entry.fn(event);
    },
    listenerCount() {
      let n = 0;
      for (const arr of this.listeners.values()) n += arr.length;
      return n;
    },
  };

  const sessionStore = createMemoryStorage(session);
  const localStore = createMemoryStorage(local);
  const winListeners = new Map();
  const win = {
    __fmessDebug: true,
    innerWidth: 1280,
    innerHeight: 800,
    sessionStorage: sessionStore,
    localStorage: localStore,
    MutationObserver: FakeMutationObserver,
    getComputedStyle(el) {
      styleReadCount += 1;
      const map = cssVars.get(el) ?? {};
      return {
        getPropertyValue: (k) => (typeof map[k] === 'function' ? map[k]() : (map[k] ?? '')),
      };
    },
    addEventListener(type, fn, opts) {
      const entry = { fn, capture: Boolean(typeof opts === 'boolean' ? opts : opts?.capture) };
      const arr = winListeners.get(type) ?? [];
      arr.push(entry);
      winListeners.set(type, arr);
      if (opts && typeof opts === 'object' && opts.signal) {
        opts.signal.addEventListener('abort', () => {
          const cur = winListeners.get(type) ?? [];
          winListeners.set(type, cur.filter((e) => e !== entry));
        }, { once: true });
      }
    },
    dispatch(type, event = {}) {
      for (const entry of [...(winListeners.get(type) ?? [])]) entry.fn(event);
    },
    listenerCount() {
      let n = 0;
      for (const arr of winListeners.values()) n += arr.length;
      return n;
    },
  };

  const rt = {
    win,
    doc,
    withRoot: (fn) => fn(root),
    invoke: async () => {},
    requestAnimationFrame: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: () => {
      intervalCount += 1;
      return intervalCount;
    },
    clearInterval: () => {},
    waitFor: async () => null,
  };

  const flushRaf = () => {
    while (rafQueue.length) rafQueue.shift()(16);
  };

  const hooks = installThemeHooks(rt, {
    onSearch: () => {},
    getCurrentAccount: () => ({ name: 'Test User', initial: 'T', picture: '' }),
    onScheduleSearchSync: () => {},
  });

  return {
    root,
    body,
    list,
    searchInput,
    doc,
    win,
    sessionStore,
    localStore,
    cssVars,
    timers,
    getIntervalCount: () => intervalCount,
    getStyleReadCount: () => styleReadCount,
    resetStyleReadCount: () => {
      styleReadCount = 0;
    },
    flushRaf,
    hooks,
  };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

try {
  // 1. Inactive fast path: zero intervals, zero listeners, zero style reads.
  {
    const h = createHarness();
    h.hooks.setActive(false);
    check('inactive: 0 setInterval timers created (no 500ms search polling)', h.getIntervalCount() === 0, h.getIntervalCount());
    check('inactive: 0 doc/win listeners attached', h.doc.listenerCount() === 0 && h.win.listenerCount() === 0, [h.doc.listenerCount(), h.win.listenerCount()]);
    h.doc.dispatch('mousemove', { target: h.list, clientX: 20, clientY: 60 });
    h.flushRaf();
    check('inactive: 0 style reads on mousemove', h.getStyleReadCount() === 0 && (h.win.__fmessPerfStats?.themeHookStyleReads ?? 0) === 0, h.win.__fmessPerfStats);
  }

  // 2. Active Teams: hover caching, transition deduplication, search box sync, collapsed sidebar --fmess-buttons: none.
  {
    FakeMutationObserver.instances.length = 0;
    const h = createHarness();
    h.cssVars.set(h.root, {
      '--fmess-window-buttons': 'settings -53 8 32, account -12 8 32, sidebar 108 8 32',
      '--fmess-search-box': '1',
      '--fmess-quick-reactions': '1f44d 2764',
    });
    h.cssVars.set(h.list, {
      '--fmess-buttons': () =>
        h.root.hasAttribute('data-fmess-sidebar-collapsed')
          ? 'none'
          : 'chat 12 46 44, meet 12 90 44',
    });

    h.hooks.setActive(true);
    const searchBox = h.doc.getElementById('fmess-search-box');
    check('teams: search box created with placeholder', Boolean(searchBox) && searchBox.textContent === 'Search Messenger', searchBox?.textContent);
    h.hooks.syncSearchBox('Find chats');
    check('teams: search box placeholder updates via callback', searchBox?.textContent === 'Find chats', searchBox?.textContent);

    // Move onto chat button (12+22=34, 46+22=68)
    h.resetStyleReadCount();
    h.list.rectReads = 0;
    h.doc.dispatch('mousemove', { target: h.list, clientX: 34, clientY: 68 });
    h.flushRaf();
    check('teams: hover lights chat button', h.list.getAttribute('data-fmess-hover') === 'chat' && h.list.style.getPropertyValue('--fmess-hover-left') === '12px' && h.list.style.getPropertyValue('--fmess-hover-top') === '46px', h.list.style.props);

    const writesAfterLit = h.list.style.writes;
    const readsAfterLit = h.getStyleReadCount();
    const rectsAfterLit = h.list.rectReads;

    // Repeated moves inside same button: 0 style reads, 0 rect reads, 0 style writes!
    for (let i = 0; i < 5; i += 1) {
      h.doc.dispatch('mousemove', { target: h.list, clientX: 30 + i, clientY: 65 + i });
      h.flushRaf();
    }
    check(
      'teams: repeated mousemove inside button does 0 extra reads/writes',
      h.getStyleReadCount() === readsAfterLit && h.list.rectReads === rectsAfterLit && h.list.style.writes === writesAfterLit,
      { reads: [readsAfterLit, h.getStyleReadCount()], rects: [rectsAfterLit, h.list.rectReads], writes: [writesAfterLit, h.list.style.writes] },
    );

    // Move off button -> unlight once; subsequent misses do 0 removes!
    h.doc.dispatch('mousemove', { target: h.list, clientX: 250, clientY: 250 });
    h.flushRaf();
    const removesAfterUnlight = h.list.style.removes;
    check('teams: leaving button removes hover attr and vars', !h.list.hasAttribute('data-fmess-hover') && !h.list.style.getPropertyValue('--fmess-hover-left') && !h.list.style.getPropertyValue('--fmess-hover-top'), h.list.style.props);
    h.doc.dispatch('mousemove', { target: h.list, clientX: 255, clientY: 255 });
    h.flushRaf();
    check('teams: repeated miss does 0 unlight mutations', h.list.style.removes === removesAfterUnlight, [removesAfterUnlight, h.list.style.removes]);

    // Light again, then toggle sidebar collapsed -> rootObserver refreshes config and clears hover & sets --fmess-buttons: none.
    h.doc.dispatch('mousemove', { target: h.list, clientX: 34, clientY: 68 });
    h.flushRaf();
    check('teams: re-lit chat before collapse', h.list.getAttribute('data-fmess-hover') === 'chat');
    h.root.setAttribute('data-fmess-sidebar-collapsed', '');
    const rootObs = FakeMutationObserver.instances.find((o) => o.targets.some((t) => t.target === h.root));
    rootObs.fire([{ type: 'attributes', attributeName: 'data-fmess-sidebar-collapsed', target: h.root }]);
    h.doc.dispatch('mousemove', { target: h.list, clientX: 34, clientY: 68 });
    h.flushRaf();
    check('teams collapsed: --fmess-buttons: none disables nav hover', !h.list.hasAttribute('data-fmess-hover'), h.list.getAttribute('data-fmess-hover'));

    // Deactivate: removes listeners, search box, hover vars, but PRESERVES data-fmess-sidebar-collapsed.
    h.hooks.setActive(false);
    check('deactivate: aborts listeners', h.doc.listenerCount() === 0 && h.win.listenerCount() === 0, [h.doc.listenerCount(), h.win.listenerCount()]);
    check('deactivate: removes #fmess-search-box', !h.doc.getElementById('fmess-search-box'));
    check('deactivate: preserves data-fmess-sidebar-collapsed', h.root.hasAttribute('data-fmess-sidebar-collapsed'));
  }

  // 3. WhatsApp negative bottom offsets.
  {
    const h = createHarness();
    h.list.rect = { left: 0, top: 0, width: 320, height: 600, right: 320, bottom: 600 };
    h.cssVars.set(h.root, {});
    h.cssVars.set(h.list, {
      '--fmess-buttons': 'chats 12 10 40, media 12 -54 40, account 12 -8 40',
    });
    h.hooks.setActive(true);
    // account: top = 600 - 8 - 40 = 552, height 40 -> y = 572
    h.doc.dispatch('mousemove', { target: h.list, clientX: 30, clientY: 572 });
    h.flushRaf();
    check(
      'whatsapp: negative bottom offset hits account button',
      h.list.getAttribute('data-fmess-hover') === 'account' && h.list.style.getPropertyValue('--fmess-hover-top') === '552px',
      [h.list.getAttribute('data-fmess-hover'), h.list.style.getPropertyValue('--fmess-hover-top')],
    );
  }

  // 4. Quick reactions mouseover deduplication & stop-retrying once attached.
  {
    const h = createHarness();
    h.cssVars.set(h.root, { '--fmess-quick-reactions': '1f44d 2764' });
    h.cssVars.set(h.list, {});
    const main = new FakeElement('div', { role: 'main' });
    const row = new FakeElement('div', { 'data-scope': 'messages_table' });
    const child = new FakeElement('span');
    row.append(child);
    main.append(row);
    h.body.append(main);
    h.hooks.setActive(true);

    h.doc.dispatch('mouseover', { target: row });
    const timersAfterFirst = h.timers.size;
    h.doc.dispatch('mouseover', { target: child });
    check('quick-reactions: descendant mouseover ignores duplicate timers', timersAfterFirst === 2 && h.timers.size === 2, [timersAfterFirst, h.timers.size]);

    // Mouseout cancels pending timers.
    h.doc.dispatch('mouseout', { target: row, relatedTarget: h.body });
    check('quick-reactions: mouseout cancels pending retry timers', h.timers.size === 0, h.timers.size);

    // When toolbar react button is already present, attaches synchronously and schedules 0 retry timers.
    const toolbar = new FakeElement('div', { role: 'toolbar' });
    const reactBtn = new FakeElement('div', { role: 'button' });
    const svg = new FakeElement('svg');
    const path = new FakeElement('path', { d: 'M111 203a9.5' });
    svg.append(path);
    reactBtn.append(svg);
    const wrap = new FakeElement('div');
    wrap.append(reactBtn);
    const replyBtn = new FakeElement('div', { role: 'button' });
    toolbar.append(wrap);
    toolbar.append(replyBtn);
    row.append(toolbar);

    h.doc.dispatch('mouseover', { target: row });
    check('quick-reactions: attaches immediately with 0 retry timers', Boolean(toolbar.querySelector('.fmess-quick-reactions')) && h.timers.size === 0, h.timers.size);
  }

  // 4b. Quick reactions: Dec 2026 React SVG prefix and non-matching prefix.
  {
    const h = createHarness();
    h.cssVars.set(h.root, { '--fmess-quick-reactions': '1f44d 2764' });
    h.cssVars.set(h.list, {});
    const main = new FakeElement('div', { role: 'main' });
    const rowDec = new FakeElement('div', { 'data-scope': 'messages_table' });
    const toolbarDec = new FakeElement('div', { role: 'toolbar' });
    const reactBtnDec = new FakeElement('div', { role: 'button' });
    const svgDec = new FakeElement('svg');
    svgDec.append(new FakeElement('path', { d: 'M13.5 10a1.5 1.5 0 1 1 3 0' }));
    reactBtnDec.append(svgDec);
    const wrapDec = new FakeElement('div');
    wrapDec.append(reactBtnDec);
    toolbarDec.append(wrapDec);
    toolbarDec.append(new FakeElement('div', { role: 'button' }));
    rowDec.append(toolbarDec);
    main.append(rowDec);

    const rowOther = new FakeElement('div', { 'data-scope': 'messages_table' });
    const toolbarOther = new FakeElement('div', { role: 'toolbar' });
    const otherBtn = new FakeElement('div', { role: 'button' });
    const svgOther = new FakeElement('svg');
    svgOther.append(new FakeElement('path', { d: 'M0 0L10 10' }));
    otherBtn.append(svgOther);
    const wrapOther = new FakeElement('div');
    wrapOther.append(otherBtn);
    toolbarOther.append(wrapOther);
    toolbarOther.append(new FakeElement('div', { role: 'button' }));
    rowOther.append(toolbarOther);
    main.append(rowOther);

    h.body.append(main);
    h.hooks.setActive(true);

    h.doc.dispatch('mouseover', { target: rowDec });
    check(
      'quick-reactions: Dec 2026 react SVG prefix attaches immediately',
      Boolean(toolbarDec.querySelector('.fmess-quick-reactions')) && h.timers.size === 0,
      h.timers.size,
    );

    h.doc.dispatch('mouseover', { target: rowOther });
    check(
      'quick-reactions: non-matching SVG prefix does not attach',
      !toolbarOther.querySelector('.fmess-quick-reactions'),
      Boolean(toolbarOther.querySelector('.fmess-quick-reactions')),
    );
  }

  // 4c. data-fmess-rested: 150ms pointer rest off buttons, jitter tolerance, reset, clear on button/drag/deactivate.
  {
    const h = createHarness();
    h.cssVars.set(h.root, {});
    h.cssVars.set(h.list, {});
    const main = new FakeElement('div', { role: 'main' });
    const row = new FakeElement('div', { 'data-scope': 'messages_table' });
    const toolbar = new FakeElement('div', { role: 'toolbar' });
    const strip = new FakeElement('div', { role: 'presentation' });
    const btn = new FakeElement('div', { role: 'button' });
    strip.append(btn);
    toolbar.append(strip);
    row.append(toolbar);
    main.append(row);
    h.body.append(main);
    h.hooks.setActive(true);

    const runTimers = () => {
      for (const [id, t] of [...h.timers.entries()]) {
        h.timers.delete(id);
        t.fn();
      }
    };

    // Move onto empty strip of toolbar (no button pressed).
    h.doc.dispatch('mousemove', { target: strip, clientX: 100, clientY: 100, buttons: 0 });
    check('rested: schedules single 150ms timer off button', h.timers.size === 1 && [...h.timers.values()][0].ms === 150, [...h.timers.values()].map((t) => t.ms));
    const firstTimerId = [...h.timers.keys()][0];

    // Tiny jitter (< 4px) does not reset timer.
    h.doc.dispatch('mousemove', { target: strip, clientX: 102, clientY: 102, buttons: 0 });
    check('rested: jitter <4px keeps existing timer', h.timers.size === 1 && h.timers.has(firstTimerId), [...h.timers.keys()]);

    // Larger move (>= 4px) resets timer.
    h.doc.dispatch('mousemove', { target: strip, clientX: 110, clientY: 100, buttons: 0 });
    const secondTimerId = [...h.timers.keys()][0];
    check('rested: move >=4px resets timer', h.timers.size === 1 && secondTimerId !== firstTimerId, [firstTimerId, secondTimerId]);

    // Timer firing stamps data-fmess-rested.
    runTimers();
    check('rested: stamps data-fmess-rested after 150ms', toolbar.hasAttribute('data-fmess-rested'), toolbar.attrs);

    // Moving onto a button clears data-fmess-rested immediately and schedules no timer.
    h.doc.dispatch('mousemove', { target: btn, clientX: 115, clientY: 100, buttons: 0 });
    check('rested: moving onto button clears attr and cancels timer', !toolbar.hasAttribute('data-fmess-rested') && h.timers.size === 0, [toolbar.attrs, h.timers.size]);

    // Holding a mouse button (dragging) cancels timer and does not stamp attr.
    h.doc.dispatch('mousemove', { target: strip, clientX: 120, clientY: 100, buttons: 0 });
    check('rested: timer scheduled again off button', h.timers.size === 1, h.timers.size);
    h.doc.dispatch('mousemove', { target: strip, clientX: 130, clientY: 100, buttons: 1 });
    check('rested: drag (buttons!=0) cancels timer', h.timers.size === 0 && !toolbar.hasAttribute('data-fmess-rested'), [h.timers.size, toolbar.attrs]);

    // Moving outside toolbar cancels pending timer.
    h.doc.dispatch('mousemove', { target: strip, clientX: 140, clientY: 100, buttons: 0 });
    check('rested: timer scheduled before leaving', h.timers.size === 1, h.timers.size);
    h.doc.dispatch('mousemove', { target: h.body, clientX: 20, clientY: 20, buttons: 0 });
    check('rested: leaving toolbar cancels pending timer', h.timers.size === 0, h.timers.size);

    // Deactivate clears pending timer and removes stamped data-fmess-rested.
    h.doc.dispatch('mousemove', { target: strip, clientX: 150, clientY: 100, buttons: 0 });
    runTimers();
    check('rested: stamped before deactivate', toolbar.hasAttribute('data-fmess-rested'));
    h.doc.dispatch('mousemove', { target: strip, clientX: 160, clientY: 100, buttons: 0 });
    h.hooks.setActive(false);
    check('rested: deactivate clears timer and removes attr', h.timers.size === 0 && !toolbar.hasAttribute('data-fmess-rested'), [h.timers.size, toolbar.attrs]);
  }

  // 5. Search box waits for document.body when theme activates before body exists.
  {
    FakeMutationObserver.instances.length = 0;
    const h = createHarness();
    h.body.remove();
    h.doc.body = null;
    h.cssVars.set(h.root, { '--fmess-search-box': '1' });
    h.hooks.setActive(true);
    check('search-box: safely defers when body missing', !h.doc.getElementById('fmess-search-box'));
    h.doc.body = h.body;
    h.root.append(h.body);
    const bodyObs = FakeMutationObserver.instances.find((o) =>
      o.targets.some((t) => t.target === h.root && t.opts?.childList),
    );
    bodyObs?.fire([]);
    check('search-box: creates box once body appears', Boolean(h.doc.getElementById('fmess-search-box')));
  }

  // 6. sidebarCollapsed: theme hooks no longer duplicate boot storage; clicking
  //    a theme's sidebar window button toggles the root attribute (or delegates
  //    to deps.onToggleSidebar when provided).
  {
    const hToggle = createHarness();
    hToggle.cssVars.set(hToggle.root, {
      '--fmess-window-buttons': 'sidebar 108 8 32',
    });
    hToggle.hooks.setActive(true);
    const noopEvent = {
      clientX: 120,
      clientY: 20,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    hToggle.win.dispatch('click', noopEvent);
    check(
      'sidebarCollapsed: fallback toggle ON sets root attr',
      hToggle.root.hasAttribute('data-fmess-sidebar-collapsed'),
      { attr: hToggle.root.hasAttribute('data-fmess-sidebar-collapsed') },
    );
    hToggle.win.dispatch('click', noopEvent);
    check(
      'sidebarCollapsed: fallback toggle OFF removes root attr',
      !hToggle.root.hasAttribute('data-fmess-sidebar-collapsed'),
      { attr: hToggle.root.hasAttribute('data-fmess-sidebar-collapsed') },
    );
  }
  // 7. Message action toolbar marks on mouseover/focusin, open menu hold, active-msg z-index wrap, and cleanup.
  {
    FakeMutationObserver.instances.length = 0;
    const h = createHarness();
    const mkBtn = (d, extra = {}) =>
      new FakeElement('div', { role: 'button', ...extra }, [
        new FakeElement('svg', {}, [new FakeElement('path', { d })]),
      ]);
    const reactBtn = mkBtn('M13.5 10a1.5 1.5');
    const reactItem = new FakeElement('div', {}, [new FakeElement('span', {}, [new FakeElement('div', {}, [reactBtn])])]);
    const moreBtn = mkBtn('M8.25 4a1.75');
    const moreItem = new FakeElement('div', {}, [new FakeElement('span', {}, [new FakeElement('div', {}, [moreBtn])])]);
    const group = new FakeElement('div', { role: 'presentation' }, [reactItem, moreItem]);
    const toolbar = new FakeElement('div', { role: 'toolbar' }, [new FakeElement('div', { role: 'presentation' }, [group])]);
    const msgRow = new FakeElement('div', { 'data-scope': 'messages_table' }, [toolbar]);
    const article = new FakeElement('div', { role: 'article' }, [msgRow]);
    const none = new FakeElement('div', { role: 'none' }, [article]);
    const inner = new FakeElement('div', {}, [none]);
    const outer = new FakeElement('div', {}, [inner]);
    const log = new FakeElement('div', { role: 'log' }, [outer]);
    const main = new FakeElement('div', { role: 'main' }, [log]);
    h.body.append(main);
    h.hooks.setActive(true);

    // Keyboard focusin marks action-group, buttons, and active-msg wrapper.
    h.doc.dispatch('focusin', { target: reactBtn });
    check(
      'actions: focusin marks group, react/more, and active-msg wrap',
      group.getAttribute('data-fmess-ui') === 'action-group' &&
        reactBtn.getAttribute('data-fmess-ui') === 'action-react' &&
        moreBtn.getAttribute('data-fmess-ui') === 'action-more' &&
        outer.hasAttribute('data-fmess-active-msg'),
      [group.attrs, reactBtn.attrs, moreBtn.attrs, outer.attrs],
    );

    // Setting aria-expanded="true" sets data-fmess-actions-open and keeps it across mouseout.
    reactBtn.setAttribute('aria-expanded', 'true');
    const rowObs = FakeMutationObserver.instances.find((o) =>
      o.targets.some((t) => t.target === msgRow),
    );
    rowObs?.fire([]);
    check('actions: aria-expanded="true" sets data-fmess-actions-open', msgRow.hasAttribute('data-fmess-actions-open'));
    h.doc.dispatch('mouseout', { target: msgRow, relatedTarget: h.body });
    check('actions: open menu holds data-fmess-actions-open across mouseout', msgRow.hasAttribute('data-fmess-actions-open'));

    // Closing menu clears data-fmess-actions-open.
    reactBtn.setAttribute('aria-expanded', 'false');
    rowObs?.fire([]);
    check('actions: closing menu clears data-fmess-actions-open', !msgRow.hasAttribute('data-fmess-actions-open'));

    // Deactivate clears active-msg and actions-open.
    reactBtn.setAttribute('aria-expanded', 'true');
    rowObs?.fire([]);
    h.hooks.setActive(false);
    check(
      'actions: deactivate clears active-msg and actions-open',
      !outer.hasAttribute('data-fmess-active-msg') && !msgRow.hasAttribute('data-fmess-actions-open'),
      [outer.attrs, msgRow.attrs],
    );
  }
} finally {
  globalThis.Element = origElement;
  globalThis.Node = origNode;
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
