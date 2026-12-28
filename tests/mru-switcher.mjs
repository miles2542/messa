// Unit tests for Ctrl+Tab / Ctrl+Shift+Tab MRU chat cycling and Hybrid HUD.
// `node tests/mru-switcher.mjs`
import assert from 'node:assert/strict';
import {
  createMruSwitcher,
  extractThreadKey,
  ID_MRU_SWITCHER,
  MAX_META_CACHE,
  normalizeThreadHref,
  wrapIndex,
} from '../src-tauri/src/inject/features/mru-switcher.ts';
import { installShortcuts } from '../src-tauri/src/inject/features/shortcuts.ts';

class FakeElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.className = '';
    this.id = '';
    this.src = '';
    this.alt = '';
    this.href = attrs.href ?? '';
    this._textContent = '';
    this.listeners = new Map();
    this.isConnected = false;
    this.focused = false;
    this.clicked = 0;
  }

  get textContent() {
    if (this._textContent) return this._textContent;
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value) {
    this._textContent = String(value ?? '');
    if (value === '') {
      for (const c of this.children) {
        c.parentElement = null;
        c.isConnected = false;
      }
      this.children = [];
    }
  }

  setAttribute(name, value) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'href') this.href = str;
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  hasAttribute(name) {
    return this.attrs.has(name);
  }

  removeAttribute(name) {
    this.attrs.delete(name);
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this;
      node.isConnected = this.isConnected;
      this.children.push(node);
    }
  }

  remove() {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    this.isConnected = false;
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 200, height: 48, right: 200, bottom: 48 };
  }

  focus() {
    this.focused = true;
  }

  click() {
    this.clicked += 1;
    const handlers = this.listeners.get('click') ?? [];
    for (const fn of handlers) fn({ preventDefault() {} });
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (selector === '[role="row"]' && cur.getAttribute('role') === 'row') return cur;
      if (selector === '[role="navigation"]' && cur.getAttribute('role') === 'navigation') return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSimple(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimple(el, selector) {
  if (selector === 'span[dir="auto"]') return el.tagName === 'SPAN' && el.getAttribute('dir') === 'auto';
  if (selector === 'img:not([src*="emoji.php"])') return el.tagName === 'IMG' && !(el.src || '').includes('emoji.php');
  if (selector === 'svg image') return el.tagName === 'IMAGE';
  if (selector === '.fmess-mru-item') return el.className.split(/\s+/).includes('fmess-mru-item');
  if (selector === '.fmess-mru-title') return el.className.split(/\s+/).includes('fmess-mru-title');
  if (selector === '.fmess-mru-avatar') return el.className.split(/\s+/).includes('fmess-mru-avatar');
  if (selector === '.fmess-mru-avatar-img') return el.className.split(/\s+/).includes('fmess-mru-avatar-img');
  if (selector === 'img') return el.tagName === 'IMG';
  return false;
}

function makeRowLink(id, title, avatarUrl, onSelect, prefix = '/messages/t/') {
  const row = new FakeElement('div', { role: 'row' });
  row.isConnected = true;
  const link = new FakeElement('a', { href: `${prefix}${id}/` });
  link.href = `https://www.facebook.com${prefix}${id}/`;
  link.isConnected = true;
  const span = new FakeElement('span', { dir: 'auto' });
  span.textContent = title;
  link.append(span);
  if (avatarUrl) {
    const img = new FakeElement('img', { src: avatarUrl });
    img.src = avatarUrl;
    link.append(img);
  }
  link.addEventListener('click', () => onSelect(id, `${prefix}${id}/`));
  row.append(link);
  return { row, link };
}

function createHarness(initialChats, options = {}) {
  let nowMs = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const navCalls = [];
  const pushStates = [];
  const popStates = [];

  const loc = {
    pathname: initialChats[0] ? `${initialChats[0].prefix ?? '/messages/t/'}${initialChats[0].id}/` : '/messages/',
    href: `https://www.facebook.com${initialChats[0] ? `${initialChats[0].prefix ?? '/messages/t/'}${initialChats[0].id}/` : '/messages/'}`,
  };

  const rootEl = new FakeElement('html');
  rootEl.isConnected = true;
  const composerEl = new FakeElement('div', { role: 'textbox', contenteditable: 'true' });
  composerEl.isConnected = true;

  let visibleChats = [];
  const setVisibleChats = (defs) => {
    visibleChats = defs.map((d) =>
      makeRowLink(
        d.id,
        d.title,
        d.avatarUrl ?? null,
        (id, path) => {
          navCalls.push({ kind: 'click', id, path });
          loc.pathname = path;
          loc.href = `https://www.facebook.com${path}`;
          switcher.recordRoute(path);
        },
        d.prefix ?? '/messages/t/',
      ),
    );
  };

  const doc = {
    documentElement: rootEl,
    body: rootEl,
    activeElement: composerEl,
    hidden: false,
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (sel) => {
      if (sel.includes('[role="grid"]') && sel.includes('a[href*="/messages/"]')) {
        return visibleChats.map((v) => v.link);
      }
      if (sel.includes('[role="navigation"] a[href*="/messages/"]')) {
        return visibleChats.map((v) => v.link);
      }
      return [];
    },
    querySelector: (sel) => {
      if (sel === `#${ID_MRU_SWITCHER}`) {
        return rootEl.children.find((c) => c.id === ID_MRU_SWITCHER) ?? null;
      }
      return null;
    },
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = docListeners.get(type) ?? [];
      docListeners.set(type, list.filter((f) => f !== fn));
    },
  };

  const win = {
    history: {
      pushState(_state, _title, url) {
        pushStates.push(url);
        loc.pathname = String(url);
        loc.href = `https://www.facebook.com${url}`;
      },
    },
    addEventListener: (type, fn) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = winListeners.get(type) ?? [];
      winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      if (ev?.type === 'popstate') popStates.push(loc.pathname);
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };

  const rt = {
    win,
    doc,
    loc,
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: nowMs + ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    requestAnimationFrame: (fn) => {
      const id = nextTimerId++;
      timers.set(id, { fn: () => fn(nowMs), at: nowMs + 16 });
      return id;
    },
    cancelAnimationFrame: (id) => {
      timers.delete(id);
    },
    withRoot: (use) => use(rootEl),
    invoke: () => Promise.resolve(),
    say: (en) => en,
  };

  const privacyState = { hideAvatars: false, redactMode: false };
  let onChats = true;
  let viewerOpen = false;

  const switcher = createMruSwitcher(rt, {
    onChatsPage: () => onChats,
    isViewerOpen: () => viewerOpen,
    getPrivacyState: () => privacyState,
    hudDelayMs: options.hudDelayMs ?? 140,
  });

  const shortcuts = installShortcuts(rt, {
    onChatsPage: () => onChats,
    isViewerOpen: () => viewerOpen,
    onMruTab: switcher.handleTabKeyDown,
  });

  setVisibleChats(initialChats);
  switcher.recordRoute(loc.pathname);

  const advance = (ms) => {
    nowMs += ms;
    while (true) {
      let nextId = null;
      let nextDue = Infinity;
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= nowMs && entry.at < nextDue) {
          nextDue = entry.at;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const entry = timers.get(nextId);
      timers.delete(nextId);
      entry.fn();
    }
  };

  const fireKey = (type, init = {}) => {
    let prevented = false;
    let stopped = false;
    let immediateStopped = false;
    const event = {
      type,
      key: init.key ?? '',
      code: init.code ?? '',
      ctrlKey: Boolean(init.ctrlKey),
      shiftKey: Boolean(init.shiftKey),
      altKey: Boolean(init.altKey),
      metaKey: Boolean(init.metaKey),
      repeat: Boolean(init.repeat),
      isTrusted: init.isTrusted ?? true,
      isComposing: false,
      keyCode: 0,
      get defaultPrevented() {
        return prevented;
      },
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        immediateStopped = true;
      },
    };
    for (const fn of [...(winListeners.get(type) ?? [])]) {
      fn(event);
      if (immediateStopped) break;
    }
    return { event, prevented, stopped, immediateStopped };
  };

  const fireWindow = (type) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type });
  };

  const fireDoc = (type) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn({ type });
  };

  return {
    rt,
    doc,
    rootEl,
    composerEl,
    loc,
    switcher,
    shortcuts,
    privacyState,
    navCalls,
    pushStates,
    popStates,
    setVisibleChats,
    setOnChats: (v) => {
      onChats = v;
    },
    setViewerOpen: (v) => {
      viewerOpen = v;
    },
    advance,
    fireKey,
    fireWindow,
    fireDoc,
    getHud: () => doc.querySelector(`#${ID_MRU_SWITCHER}`),
  };
}

const results = [];
const run = (name, fn) => {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.message || err}`);
  }
};

run('extractThreadKey and normalizeThreadHref handle standard and e2ee routes', () => {
  assert.equal(extractThreadKey('/messages/t/12345/'), '12345');
  assert.equal(extractThreadKey('/messages/e2ee/t/987654321'), '987654321');
  assert.equal(extractThreadKey('https://www.facebook.com/messages/e2ee/t/555/?ref=abc'), '555');
  assert.equal(extractThreadKey('/messages/new/'), null);
  assert.equal(normalizeThreadHref('/messages/e2ee/t/555', '555'), '/messages/e2ee/t/555/');
  assert.equal(normalizeThreadHref(null, '777'), '/messages/t/777/');
  assert.equal(wrapIndex(-1, 4), 3);
  assert.equal(wrapIndex(4, 4), 0);
});

run('cold-start seeding + quick single Ctrl+Tab tap flips A<->B with zero HUD flicker', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  // Quick tap: Ctrl+Tab then Ctrl up at 40ms (< 140ms)
  const down = h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  assert.equal(down.prevented, true);
  assert.equal(h.switcher.isActive(), true);
  assert.equal(h.switcher.isHudVisible(), false);
  assert.equal(h.getHud(), null);

  h.advance(40);
  assert.equal(h.getHud(), null);
  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });

  assert.equal(h.switcher.isActive(), false);
  assert.equal(h.getHud(), null);
  assert.equal(h.loc.pathname, '/messages/t/102/');
  assert.deepEqual(h.switcher.getHistory(), ['102', '101']);

  // Second quick tap flips right back to 101 (A<->B)
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(30);
  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });
  assert.equal(h.loc.pathname, '/messages/t/101/');
  assert.deepEqual(h.switcher.getHistory(), ['101', '102']);
  assert.equal(h.navCalls.length, 2);
});

run('holding Ctrl past 140ms shows HUD and navigates once on Ctrl release', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(100);
  assert.equal(h.switcher.isHudVisible(), false);
  h.advance(50);
  assert.equal(h.switcher.isHudVisible(), true);
  assert.ok(h.getHud(), 'HUD element should be mounted after delay');
  assert.equal(h.navCalls.length, 0, 'no navigation while Ctrl is still held');

  // Step forward again to 103
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  assert.equal(h.navCalls.length, 0, 'still no navigation while cycling');
  // MRU history remains frozen until release
  assert.deepEqual(h.switcher.getHistory(), ['101']);

  // Release Ctrl -> single navigation to 103 and commit to top
  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });
  assert.equal(h.getHud(), null);
  assert.equal(h.navCalls.length, 1);
  assert.equal(h.loc.pathname, '/messages/t/103/');
  assert.deepEqual(h.switcher.getHistory(), ['103', '101']);
});

run('second fast Tab press shows HUD immediately before delay elapses', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(20);
  assert.equal(h.switcher.isHudVisible(), false);
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  assert.equal(h.switcher.isHudVisible(), true);
  assert.ok(h.getHud());
  assert.deepEqual(
    h.switcher.getSnapshot(),
    [
      { key: '101', selected: false },
      { key: '102', selected: false },
      { key: '103', selected: true },
    ],
  );
  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });
  assert.equal(h.loc.pathname, '/messages/t/103/');
});

run('Ctrl+Shift+Tab cycles backward with wrap-around and Shift release does not prematurely commit', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  // Ctrl+Shift+Tab from index 0 wraps to last (index 2 -> 103)
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true });
  // Release Shift while still holding Ctrl: must NOT commit yet!
  h.fireKey('keyup', { key: 'Shift', code: 'ShiftLeft', ctrlKey: true, shiftKey: false });
  assert.equal(h.switcher.isActive(), true);
  assert.equal(h.navCalls.length, 0);

  // Step backward again to index 1 -> 102
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true });
  assert.equal(h.switcher.isHudVisible(), true);
  assert.equal(h.switcher.getSnapshot().find((s) => s.selected)?.key, '102');

  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });
  assert.equal(h.loc.pathname, '/messages/t/102/');
});

run('Escape cancels active session without navigating and restores focus', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  h.composerEl.focused = false;
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  assert.equal(h.switcher.isHudVisible(), true);

  const esc = h.fireKey('keydown', { key: 'Escape', code: 'Escape', ctrlKey: true });
  assert.equal(esc.prevented, true);
  assert.equal(esc.immediateStopped, true);
  assert.equal(h.switcher.isActive(), false);
  assert.equal(h.getHud(), null);
  assert.equal(h.navCalls.length, 0);
  assert.equal(h.loc.pathname, '/messages/t/101/');
  assert.equal(h.composerEl.focused, true);
});

run('window blur and document hidden cancel session cleanly without navigating', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
  ]);

  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  assert.equal(h.switcher.isHudVisible(), true);
  h.fireWindow('blur');
  assert.equal(h.switcher.isActive(), false);
  assert.equal(h.getHud(), null);
  assert.equal(h.navCalls.length, 0);

  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  h.doc.hidden = true;
  h.fireDoc('visibilitychange');
  assert.equal(h.switcher.isActive(), false);
  assert.equal(h.getHud(), null);
  assert.equal(h.navCalls.length, 0);
});

run('Alt+Down and Alt+Up perform linear list stepping', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
    { id: '103', title: 'Cara' },
  ]);

  // Visit 103 so MRU is [103, 101] while linear list is [101, 102, 103]
  h.loc.pathname = '/messages/t/103/';
  h.switcher.recordRoute('/messages/t/103/');

  // Alt+Up moves linearly from 103 -> 102 (NOT MRU 101)
  h.fireKey('keydown', { key: 'ArrowUp', code: 'ArrowUp', altKey: true });
  assert.equal(h.loc.pathname, '/messages/t/102/');

  // Alt+Down moves linearly from 102 -> 103
  h.fireKey('keydown', { key: 'ArrowDown', code: 'ArrowDown', altKey: true });
  assert.equal(h.loc.pathname, '/messages/t/103/');
});

run('respects page gating and media viewer gating', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob' },
  ]);

  h.setViewerOpen(true);
  const v = h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  assert.equal(v.prevented, false);
  assert.equal(h.switcher.isActive(), false);

  h.setViewerOpen(false);
  h.setOnChats(false);
  const p = h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  assert.equal(p.prevented, false);
  assert.equal(h.switcher.isActive(), false);
});

run('privacy modes hide avatars and redact titles/avatars inside the HUD', () => {
  const h = createHarness([
    { id: '101', title: 'Alice Secret', avatarUrl: 'https://cdn.example/alice.jpg' },
    { id: '102', title: 'Bob Private', avatarUrl: 'https://cdn.example/bob.jpg' },
  ]);

  // 1. hideAvatars=true -> no <img> tags rendered, initials shown instead
  h.privacyState.hideAvatars = true;
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  const hudHide = h.getHud();
  assert.ok(hudHide);
  assert.equal(hudHide.querySelectorAll('img').length, 0, 'hideAvatars must not render photo <img>');
  const avatars = hudHide.querySelectorAll('.fmess-mru-avatar');
  assert.equal(avatars[0].textContent, 'A');
  assert.equal(avatars[1].textContent, 'B');

  // 2. redactMode=true toggled live via syncPrivacy() -> masks titles & avatars completely
  h.privacyState.redactMode = true;
  h.switcher.syncPrivacy();
  const hudRedact = h.getHud();
  assert.equal(hudRedact.getAttribute('data-redacted'), '1');
  assert.equal(hudRedact.querySelectorAll('img').length, 0, 'redactMode must not render photo <img>');
  const titles = hudRedact.querySelectorAll('.fmess-mru-title').map((el) => el.textContent);
  assert.ok(titles.every((t) => !t.includes('Alice') && !t.includes('Bob')), `leaked title: ${JSON.stringify(titles)}`);
  const redactAvatars = hudRedact.querySelectorAll('.fmess-mru-avatar').map((el) => el.textContent);
  assert.ok(redactAvatars.every((a) => a === ''), `leaked initial in redactMode: ${JSON.stringify(redactAvatars)}`);
  h.switcher.cancel();
});

run('unmounted/virtualized MRU target navigates via pushState + popstate without reload', () => {
  const h = createHarness([
    { id: '101', title: 'Alice' },
    { id: '102', title: 'Bob', prefix: '/messages/e2ee/t/' },
    { id: '103', title: 'Cara' },
  ]);

  // Visit 102 (e2ee), then 103
  h.loc.pathname = '/messages/e2ee/t/102/';
  h.switcher.recordRoute('/messages/e2ee/t/102/');
  h.loc.pathname = '/messages/t/103/';
  h.switcher.recordRoute('/messages/t/103/');

  // Simulate virtualized chat list scrolling 102 out of DOM
  h.setVisibleChats([
    { id: '101', title: 'Alice' },
    { id: '103', title: 'Cara' },
  ]);

  // Ctrl+Tab quick tap -> target is 102 (unmounted)
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.fireKey('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false });

  assert.deepEqual(h.pushStates, ['/messages/e2ee/t/102/']);
  assert.deepEqual(h.popStates, ['/messages/e2ee/t/102/']);
  assert.equal(h.loc.pathname, '/messages/e2ee/t/102/');
});

run('metaByKey stays bounded after scanning >200 rows while preserving MRU, visible, and active session entries', () => {
  const initial = Array.from({ length: 10 }, (_, i) => ({
    id: `mru-${i}`,
    title: `MRU ${i}`,
    avatarUrl: `https://cdn.example/mru-${i}.jpg`,
  }));
  const h = createHarness(initial);

  // Visit 5 rows so mruKeys holds ['mru-4', 'mru-3', 'mru-2', 'mru-1', 'mru-0'].
  for (let i = 1; i <= 4; i += 1) {
    h.loc.pathname = `/messages/t/mru-${i}/`;
    h.switcher.recordRoute(h.loc.pathname);
  }
  assert.deepEqual(h.switcher.getHistory(), ['mru-4', 'mru-3', 'mru-2', 'mru-1', 'mru-0']);

  // Scroll through 220 distinct non-MRU rows across 22 visible batches of 10.
  for (let batch = 0; batch < 22; batch += 1) {
    const rows = Array.from({ length: 10 }, (_, j) => {
      const idx = batch * 10 + j;
      return { id: `scan-${idx}`, title: `Scan ${idx}`, avatarUrl: `https://cdn.example/scan-${idx}.jpg` };
    });
    h.setVisibleChats(rows);
    // Trigger scanVisibleChats + pruneMeta while staying on current MRU chat.
    h.switcher.recordRoute('/messages/t/mru-4/');
  }

  assert.ok(
    h.switcher.getMetaCacheSize() <= MAX_META_CACHE,
    `expected meta cache <= ${MAX_META_CACHE}, got ${h.switcher.getMetaCacheSize()}`,
  );

  // Open HUD and verify all MRU entries retained original titles and visible rows retained theirs.
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  const hud = h.getHud();
  assert.ok(hud);
  const titles = hud.querySelectorAll('.fmess-mru-title').map((el) => el.textContent);
  // First 5 are MRU (mru-4..mru-0); next 3 are the first 3 currently visible rows (scan-210..scan-212).
  assert.deepEqual(titles, ['MRU 4', 'MRU 3', 'MRU 2', 'MRU 1', 'MRU 0', 'Scan 210', 'Scan 211', 'Scan 212']);

  // Even if the DOM changes while the switcher is open, the active session snapshot keeps its entries intact.
  h.setVisibleChats([{ id: 'other-1', title: 'Other 1' }]);
  h.switcher.syncPrivacy();
  const titlesWhileOpen = h.getHud().querySelectorAll('.fmess-mru-title').map((el) => el.textContent);
  assert.deepEqual(titlesWhileOpen, ['MRU 4', 'MRU 3', 'MRU 2', 'MRU 1', 'MRU 0', 'Scan 210', 'Scan 211', 'Scan 212']);
  h.switcher.cancel();

  // An evicted row (scan-0: not in mruKeys, not visible, not in session) loses cached metadata -> fallback title.
  h.loc.pathname = '/messages/t/scan-0/';
  h.switcher.recordRoute('/messages/t/scan-0/');
  h.fireKey('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true });
  h.advance(160);
  const evictedTitle = h.getHud().querySelectorAll('.fmess-mru-title')[0]?.textContent;
  assert.equal(evictedTitle, 'Conversation');
  h.switcher.cancel();

  // Simultaneously visible rows exceeding MAX_META_CACHE are all retained while visible, then pruned after scrolling past.
  const largeVisible = Array.from({ length: 80 }, (_, i) => ({
    id: `big-${i}`,
    title: `Big ${i}`,
  }));
  h.setVisibleChats(largeVisible);
  h.switcher.recordRoute('/messages/t/mru-4/');
  assert.ok(h.switcher.getMetaCacheSize() >= 80, `expected >= 80 visible rows kept, got ${h.switcher.getMetaCacheSize()}`);

  h.setVisibleChats([{ id: 'tail-1', title: 'Tail 1' }]);
  h.switcher.recordRoute('/messages/t/mru-4/');
  assert.ok(
    h.switcher.getMetaCacheSize() <= MAX_META_CACHE,
    `expected meta cache pruned <= ${MAX_META_CACHE}, got ${h.switcher.getMetaCacheSize()}`,
  );

  h.switcher.dispose();
  assert.equal(h.switcher.getMetaCacheSize(), 0);
});

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
