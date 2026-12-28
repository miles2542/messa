// Unit tests for the observer-backed chatLinks cache in src-tauri/src/inject/dom/queries.ts.
// `node tests/chat-list-cache.mjs`
import assert from 'node:assert/strict';
import { chatLinks, invalidateChatLinksCache } from '../src-tauri/src/inject/dom/queries.ts';
import { ATTR_COMPACT, ATTR_LIST_PANE, ATTR_SIDEBAR_COLLAPSED } from '../src-tauri/src/inject/theme/contract.ts';

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.message || String(err)}`);
  }
}

class FakeEl {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.isConnected = true;
    this.rect = { width: 200, height: 48 };
    this.rectCalls = 0;
    this.qsaCalls = 0;
    for (const c of children) this.append(c);
  }
  append(c) {
    c.parentElement = this;
    c.isConnected = this.isConnected;
    this.children.push(c);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
    this.isConnected = false;
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  hasAttribute(k) {
    return k in this.attrs;
  }
  getBoundingClientRect() {
    this.rectCalls += 1;
    return this.rect;
  }
  matches(sel) {
    return sel.split(',').some((part) => {
      const s = part.trim();
      const tag = s.match(/^([a-z0-9]+)/i)?.[1]?.toUpperCase();
      if (tag && this.tagName !== tag) return false;
      for (const [, name, op, val] of s.matchAll(/\[([\w-]+)(?:(\*?=)"([^"]*)")?\]/g)) {
        const cur = this.getAttribute(name);
        if (cur === null) return false;
        if (op === '=' && cur !== val) return false;
        if (op === '*=' && !cur.includes(val)) return false;
      }
      return true;
    });
  }
  closest(sel) {
    for (let el = this; el; el = el.parentElement) {
      if (el.matches(sel)) return el;
    }
    return null;
  }
  *descendants() {
    for (const c of this.children) {
      yield c;
      yield* c.descendants();
    }
  }
  querySelectorAll(sel) {
    this.qsaCalls += 1;
    const groups = sel.split(',').map((g) => g.trim().split(/\s+/));
    const matchesGroup = (node, tokens) => {
      if (!node.matches(tokens[tokens.length - 1])) return false;
      let anc = node.parentElement;
      let idx = tokens.length - 2;
      while (anc && idx >= 0) {
        if (anc.matches(tokens[idx])) idx -= 1;
        anc = anc.parentElement;
      }
      return idx < 0;
    };
    return [...this.descendants()].filter((el) => groups.some((t) => matchesGroup(el, t)));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function makeWorld({ withObserver = true } = {}) {
  const observers = [];
  const winListeners = new Map();
  class FakeMO {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
    fire(records = []) {
      if (!this.disconnected) this.cb(records, this);
    }
  }

  const link1 = new FakeEl('a', { href: '/messages/t/1' });
  const link2 = new FakeEl('a', { href: '/messages/t/2' });
  const row1 = new FakeEl('div', { role: 'row' }, [link1]);
  const row2 = new FakeEl('div', { role: 'row' }, [link2]);
  const grid = new FakeEl('div', { role: 'grid' }, [row1, row2]);
  const list = new FakeEl('div', { [ATTR_LIST_PANE]: '', role: 'navigation' }, [grid]);
  const root = new FakeEl('html', {}, [list]);

  let docQsaCalls = 0;
  const win = {
    MutationObserver: withObserver ? FakeMO : undefined,
    addEventListener(type, fn) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    fireResize() {
      for (const fn of winListeners.get('resize') ?? []) fn({});
    },
  };
  const doc = {
    documentElement: root,
    defaultView: win,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => {
      docQsaCalls += 1;
      return root.querySelectorAll(sel);
    },
  };
  return {
    doc,
    win,
    root,
    list,
    grid,
    row1,
    row2,
    link1,
    link2,
    observers,
    get docQsaCalls() {
      return docQsaCalls;
    },
  };
}

test('cache hit performs 0 querySelectorAll and 0 getBoundingClientRect calls', () => {
  const w = makeWorld();
  const first = chatLinks(w.doc);
  assert.equal(first.length, 2);
  assert.equal(w.grid.qsaCalls, 1);
  assert.equal(w.link1.rectCalls, 1);
  assert.equal(w.link2.rectCalls, 1);

  const second = chatLinks(w.doc);
  assert.deepEqual(second, first);
  assert.notEqual(second, first, 'returns a defensive copy');
  assert.equal(w.grid.qsaCalls, 1, '0 grid querySelectorAll on cache hit');
  assert.equal(w.docQsaCalls, 0, '0 document querySelectorAll on cache hit');
  assert.equal(w.link1.rectCalls, 1, '0 getBoundingClientRect on cache hit');
  assert.equal(w.link2.rectCalls, 1, '0 getBoundingClientRect on cache hit');
});

test('childList mutation invalidates cache and preserves visibility memo for unchanged rows', () => {
  const w = makeWorld();
  chatLinks(w.doc);
  const link3 = new FakeEl('a', { href: '/messages/t/3' });
  const row3 = new FakeEl('div', { role: 'row' }, [link3]);
  w.grid.append(row3);

  const gridObs = w.observers.find((o) => o.target === w.grid);
  assert.ok(gridObs, 'grid MutationObserver attached');
  gridObs.fire([{ type: 'childList', target: w.grid }]);

  const updated = chatLinks(w.doc);
  assert.equal(updated.length, 3);
  assert.equal(w.link1.rectCalls, 1, 'unchanged row1 skips getBoundingClientRect');
  assert.equal(w.link2.rectCalls, 1, 'unchanged row2 skips getBoundingClientRect');
  assert.equal(link3.rectCalls, 1, 'new row3 measures getBoundingClientRect once');
});

test('style attribute mutation on a row invalidates only that row visibility', () => {
  const w = makeWorld();
  chatLinks(w.doc);
  w.link2.rect = { width: 0, height: 0 };
  const gridObs = w.observers.find((o) => o.target === w.grid);
  gridObs.fire([{ type: 'attributes', target: w.row2 }]);

  const updated = chatLinks(w.doc);
  assert.deepEqual(updated, [w.link1]);
  assert.equal(w.link1.rectCalls, 1, 'unaffected row1 not re-measured');
  assert.equal(w.link2.rectCalls, 2, 'mutated row2 re-measured');
});

test('sidebar collapsed toggle invalidates cache and includes 0-width list links', () => {
  const w = makeWorld();
  w.link1.rect = { width: 0, height: 0 };
  w.link2.rect = { width: 0, height: 0 };
  assert.equal(chatLinks(w.doc).length, 0);

  w.root.setAttribute(ATTR_SIDEBAR_COLLAPSED, '');
  const rootObs = w.observers.find((o) => o.target === w.root);
  assert.ok(rootObs, 'root MutationObserver attached');
  rootObs.fire([{ type: 'attributes', target: w.root }]);

  const collapsedLinks = chatLinks(w.doc);
  assert.equal(collapsedLinks.length, 2);
});

test('grid replacement / disconnect rebinds observer to new grid', () => {
  const w = makeWorld();
  assert.equal(chatLinks(w.doc).length, 2);
  w.grid.remove();

  const newLink = new FakeEl('a', { href: '/messages/t/99' });
  const newGrid = new FakeEl('div', { role: 'grid' }, [new FakeEl('div', { role: 'row' }, [newLink])]);
  w.list.append(newGrid);

  const links = chatLinks(w.doc);
  assert.deepEqual(links, [newLink]);
  assert.ok(w.observers.some((o) => o.target === newGrid && !o.disconnected));
});

test('window resize and invalidateChatLinksCache invalidate cached visibility', () => {
  const w = makeWorld();
  assert.equal(chatLinks(w.doc).length, 2);
  w.link1.rect = { width: 0, height: 0 };
  w.win.fireResize();
  assert.deepEqual(chatLinks(w.doc), [w.link2]);

  w.link1.rect = { width: 200, height: 48 };
  invalidateChatLinksCache(w.doc);
  assert.deepEqual(chatLinks(w.doc), [w.link1, w.link2]);
});

test('compact attribute toggle invalidates cached visibility', () => {
  const w = makeWorld();
  assert.equal(chatLinks(w.doc).length, 2);

  w.root.setAttribute(ATTR_COMPACT, 'chat');
  w.link1.rect = { width: 0, height: 0 };
  w.link2.rect = { width: 0, height: 0 };
  const rootObs = w.observers.find((o) => o.target === w.root);
  assert.ok(rootObs, 'root MutationObserver attached');
  rootObs.fire([{ type: 'attributes', target: w.root }]);

  assert.equal(chatLinks(w.doc).length, 0);
});

test('does not latch onto an unrelated non-chat grid before chat grid mounts', () => {
  const w = makeWorld();
  w.list.remove();
  const unrelatedGrid = new FakeEl('div', { role: 'grid' }, [new FakeEl('div', { role: 'row' })]);
  w.root.append(unrelatedGrid);

  assert.equal(chatLinks(w.doc).length, 0);
  assert.ok(!w.observers.some((o) => o.target === unrelatedGrid), 'must not observe unrelated grid');

  w.root.append(w.list);
  assert.equal(chatLinks(w.doc).length, 2);
  assert.ok(w.observers.some((o) => o.target === w.grid && !o.disconnected), 'binds to real chat grid once mounted');
});

test('graceful fallback when MutationObserver is unavailable', () => {
  const w = makeWorld({ withObserver: false });
  const links = chatLinks(w.doc);
  assert.equal(links.length, 2);
  assert.equal(w.docQsaCalls, 1);
});

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
