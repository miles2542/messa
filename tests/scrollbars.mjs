// Scrollbar indicator behavior (src-tauri/src/inject/features/scrollbars.ts):
// splash suppression, hit-test skipping on main scrollers, single occlusion check
// per scroll burst, dynamic will-change toggling, and CSS containment rules.
// `node tests/scrollbars.mjs`
import { installScrollbars } from '../src-tauri/src/inject/features/scrollbars.ts';
import {
  ATTR_LIST_PANE,
  ATTR_UI,
  ID_SCROLL_INDICATOR,
  ID_SPLASH,
  createEmptyPerfStats,
} from '../src-tauri/src/inject/theme/contract.ts';

class FakeEl {
  constructor(tag, attrs = {}, parent = null) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.parentElement = parent;
    this.children = [];
    this.isConnected = true;
    this.offsetWidth = 100;
    this.clientWidth = 85; // non-overlay scrollbars
    this.scrollHeight = 1200;
    this.clientHeight = 400;
    this.scrollTop = 100;
    this.style = {
      cssText: '',
      opacity: '',
      height: '',
      transform: '',
      willChange: '',
    };
    this.textContent = '';
    this.id = attrs.id ?? '';
    this.rect = { top: 40, left: 0, right: 320, bottom: 440, width: 320, height: 400 };
    this.rectCalls = 0;
    if (parent) parent.children.push(this);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === 'id') this.id = String(value);
  }
  toggleAttribute(name, force) {
    const has = name in this.attrs;
    const on = force === undefined ? !has : Boolean(force);
    if (on) this.attrs[name] = '';
    else delete this.attrs[name];
    return on;
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  attachShadow() {
    return { append: () => {} };
  }
  append(child) {
    if (child && typeof child === 'object') {
      child.parentElement = this;
      this.children.push(child);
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
  contains(other) {
    for (let el = other; el; el = el.parentElement) {
      if (el === this) return true;
    }
    return false;
  }
  matches(selector) {
    return selector.split(',').some((part) => {
      const s = part.trim();
      if (s === `[${ATTR_LIST_PANE}]`) return this.hasAttribute(ATTR_LIST_PANE);
      if (s === '[role="log"]') return this.getAttribute('role') === 'log';
      if (s === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
      if (s === '[role="menu"]') return this.getAttribute('role') === 'menu';
      if (s === `[${ATTR_UI}="search-card"]`) return this.getAttribute(ATTR_UI) === 'search-card';
      return false;
    });
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) {
      if (el.matches(selector)) return el;
    }
    return null;
  }
  getBoundingClientRect() {
    this.rectCalls += 1;
    return this.rect;
  }
}

function createHarness() {
  const prevElement = globalThis.Element;
  globalThis.Element = FakeEl;

  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let nextRafId = 1;
  const rafs = new Map();
  const listeners = new Map();
  const ids = new Map();
  const appended = [];
  let overlays = [];
  let hitTestCalls = 0;
  let hitTestTarget = null;

  const root = new FakeEl('html');
  const doc = {
    documentElement: root,
    createElement: (tag) => {
      const el = new FakeEl(tag);
      appended.push(el);
      return el;
    },
    getElementById: (id) => ids.get(id) ?? null,
    querySelector: (selector) => {
      if (selector.includes('[role="dialog"]')) {
        return overlays.find((el) => el.isConnected) ?? null;
      }
      return null;
    },
    elementFromPoint: () => {
      hitTestCalls += 1;
      return hitTestTarget;
    },
    addEventListener: (type, fn) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };

  const winListeners = new Map();
  const win = {
    opener: null,
    __fmessDebug: true,
    __fmessPerfStats: createEmptyPerfStats(),
    addEventListener: (type, fn) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
  };

  const rt = {
    win,
    doc,
    perf: { now: () => now },
    withRoot: (fn) => fn(root),
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafs.delete(id);
    },
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => {
      if (id != null) timers.delete(id);
    },
  };

  const handle = installScrollbars(rt);
  const styleEl = appended.find((el) => el.tagName === 'STYLE');
  const indicator = appended.find((el) => el.id === ID_SCROLL_INDICATOR);

  return {
    handle,
    win,
    styleEl,
    indicator,
    stats: win.__fmessPerfStats,
    get hitTestCalls() {
      return hitTestCalls;
    },
    get rafCount() {
      return rafs.size;
    },
    setSplash(active) {
      if (active) {
        ids.set(ID_SPLASH, new FakeEl('div', { id: ID_SPLASH }));
      } else {
        ids.delete(ID_SPLASH);
      }
    },
    setOverlay(el) {
      overlays = el ? [el] : [];
    },
    setHitTestTarget(el) {
      hitTestTarget = el;
    },
    fireScroll(target) {
      for (const fn of listeners.get('scroll') ?? []) fn({ target });
    },
    fireResize() {
      for (const fn of winListeners.get('resize') ?? []) fn({});
    },
    flushRaf() {
      const pending = [...rafs.values()];
      rafs.clear();
      for (const cb of pending) cb(now);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextId = null;
        let nextEntry = null;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at)) {
            nextId = id;
            nextEntry = entry;
          }
        }
        if (!nextEntry) break;
        now = nextEntry.at;
        timers.delete(nextId);
        nextEntry.fn();
      }
      now = target;
    },
    cleanup() {
      globalThis.Element = prevElement;
    },
  };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

// 1. Stylesheet rules: keeps scrollbar-width: none for Chromium 121+ themed scrollers, drops permanent will-change, has contain & display:none.
{
  const h = createHarness();
  try {
    const css = h.styleEl?.textContent ?? '';
    check('css hides standard scrollbar-width on non-overlay WebView2', /scrollbar-width:\s*none\s*!important/.test(css), css);
    check('css adds contain: layout style size paint on indicator', /contain:\s*layout style size paint/.test(css), css);
    check('css removes permanent will-change from indicator', !/will-change\s*:/.test(css), css);
    check('css hides ::-webkit-scrollbar with display: none', /::-webkit-scrollbar[^{]*\{[^}]*display:\s*none/.test(css), css);
    check('indicator starts without willChange', h.indicator?.style.willChange === '', h.indicator?.style);
  } finally {
    h.cleanup();
  }
}

// 2. Scroll events while #fmess-splash is connected produce 0 writes, 0 hit-tests, 0 rAFs.
{
  const h = createHarness();
  try {
    const scroller = new FakeEl('div', { [ATTR_LIST_PANE]: '' });
    h.setSplash(true);
    h.setHitTestTarget(scroller);
    h.fireScroll(scroller);
    h.advance(16);
    h.flushRaf();
    h.fireScroll(scroller);
    h.flushRaf();
    check(
      'splash active: 0 indicator writes, 0 hit-tests, 0 rAFs',
      h.stats.scrollbarIndicatorWrites === 0 &&
        h.stats.scrollbarHitTests === 0 &&
        h.hitTestCalls === 0 &&
        h.rafCount === 0 &&
        h.handle.getLastScrollAt() === -Infinity,
      { writes: h.stats.scrollbarIndicatorWrites, statsHits: h.stats.scrollbarHitTests, hitTestCalls: h.hitTestCalls },
    );

    h.setSplash(false);
    h.fireScroll(scroller);
    h.flushRaf();
    check(
      'after splash removed: indicator renders and toggles willChange on',
      h.indicator.style.opacity === '1' && h.indicator.style.willChange === 'transform, opacity',
      h.indicator.style,
    );
  } finally {
    h.cleanup();
  }
}

// 3. [data-fmess-list] (and descendant) and [role="log"] scrolling without overlays: 0 elementFromPoint calls.
{
  const h = createHarness();
  try {
    const listPane = new FakeEl('div', { [ATTR_LIST_PANE]: '' });
    const listChild = new FakeEl('div', {}, listPane);
    const log = new FakeEl('div', { role: 'log' });
    h.setHitTestTarget(listChild);

    h.fireScroll(listChild);
    h.flushRaf();
    check('list child scroll without overlay: 0 hit-tests', h.hitTestCalls === 0 && h.stats.scrollbarHitTests === 0, h.hitTestCalls);
    check('list child scroll without overlay: indicator visible', h.indicator.style.opacity === '1', h.indicator.style);

    h.fireScroll(log);
    h.flushRaf();
    check('log scroll without overlay: 0 hit-tests', h.hitTestCalls === 0 && h.stats.scrollbarHitTests === 0, h.hitTestCalls);
    check('log scroll without overlay: indicator visible', h.indicator.style.opacity === '1', h.indicator.style);

    h.advance(800);
    check(
      'hide timeout sets opacity=0 and willChange=auto',
      h.indicator.style.opacity === '0' && h.indicator.style.willChange === 'auto',
      h.indicator.style,
    );
  } finally {
    h.cleanup();
  }
}

// 4. Overlay open triggers single occlusion check per scroll burst (not repeated every 500ms) and resets after 800ms.
{
  const h = createHarness();
  try {
    const log = new FakeEl('div', { role: 'log' });
    const overlay = new FakeEl('div', { role: 'dialog' });
    h.setOverlay(overlay);
    h.setHitTestTarget(log); // uncovered

    h.fireScroll(log);
    h.flushRaf();
    const hitsAfterFirst = h.stats.scrollbarHitTests;
    const callsAfterFirst = h.hitTestCalls;
    check('overlay open: first scroll runs 1 occlusion check', hitsAfterFirst === 1 && callsAfterFirst === 3, {
      hitsAfterFirst,
      callsAfterFirst,
    });
    check('overlay open (uncovered): indicator visible with willChange on', h.indicator.style.opacity === '1' && h.indicator.style.willChange === 'transform, opacity', h.indicator.style);

    // Advance 600ms (< 800ms hide timeout) — previously > 500ms triggered another hit-test.
    h.advance(600);
    log.scrollTop = 260;
    h.fireScroll(log);
    h.flushRaf();
    check(
      'overlay open: scrolling again at +600ms does NOT re-run elementFromPoint',
      h.stats.scrollbarHitTests === 1 && h.hitTestCalls === 3,
      { statsHits: h.stats.scrollbarHitTests, calls: h.hitTestCalls },
    );

    // Let hide timeout expire -> cover state resets, indicator hides, willChange resets to auto.
    h.advance(800);
    check('after 800ms idle: indicator hides and willChange resets to auto', h.indicator.style.opacity === '0' && h.indicator.style.willChange === 'auto', h.indicator.style);

    // Next burst checks once again and hides when covered by overlay element.
    h.setHitTestTarget(overlay);
    log.scrollTop = 320;
    h.fireScroll(log);
    h.flushRaf();
    check(
      'new burst after reset: checks once and hides when covered',
      h.stats.scrollbarHitTests === 2 && h.indicator.style.opacity === '0' && h.indicator.style.willChange === 'auto',
      { statsHits: h.stats.scrollbarHitTests, style: h.indicator.style },
    );

    // Mid-burst covered scroll stays cached (no re-check at +600ms).
    h.advance(600);
    log.scrollTop = 360;
    h.fireScroll(log);
    h.flushRaf();
    check(
      'covered burst at +600ms does NOT re-run elementFromPoint',
      h.stats.scrollbarHitTests === 2,
      h.stats.scrollbarHitTests,
    );

    // After 800ms idle, overlay removed -> new burst shows indicator again.
    h.advance(800);
    h.setOverlay(null);
    log.scrollTop = 400;
    h.fireScroll(log);
    h.flushRaf();
    check(
      'after covered burst resets and overlay closes: indicator shows with 0 new hit-tests',
      h.stats.scrollbarHitTests === 2 && h.indicator.style.opacity === '1' && h.indicator.style.willChange === 'transform, opacity',
      { statsHits: h.stats.scrollbarHitTests, style: h.indicator.style },
    );
  } finally {
    h.cleanup();
  }
}

// 5. Mid-burst overlay open on previously uncovered list scroller detects overlay immediately.
{
  const h = createHarness();
  try {
    const list = new FakeEl('div', { [ATTR_LIST_PANE]: '' });
    const searchCard = new FakeEl('div', { [ATTR_UI]: 'search-card' });
    h.setHitTestTarget(searchCard);

    h.fireScroll(list);
    h.flushRaf();
    check('initial list scroll has 0 hit-tests and shows indicator', h.stats.scrollbarHitTests === 0 && h.indicator.style.opacity === '1', h.stats.scrollbarHitTests);

    h.advance(200);
    h.setOverlay(searchCard);
    list.scrollTop = 220;
    h.fireScroll(list);
    h.flushRaf();
    check(
      'search-card opening mid-burst triggers 1 hit-test and hides indicator',
      h.stats.scrollbarHitTests === 1 && h.indicator.style.opacity === '0' && h.indicator.style.willChange === 'auto',
      { statsHits: h.stats.scrollbarHitTests, style: h.indicator.style },
    );
  } finally {
    h.cleanup();
  }
}

// 6. Disconnecting scroller mid-visibility hides indicator and clears willChange.
{
  const h = createHarness();
  try {
    const list = new FakeEl('div', { [ATTR_LIST_PANE]: '' });
    h.fireScroll(list);
    h.flushRaf();
    check('visible before disconnect', h.indicator.style.opacity === '1' && h.indicator.style.willChange === 'transform, opacity', h.indicator.style);
    list.isConnected = false;
    h.fireScroll(list);
    h.flushRaf();
    check('disconnected scroller hides indicator and resets willChange', h.indicator.style.opacity === '0' && h.indicator.style.willChange === 'auto', h.indicator.style);
  } finally {
    h.cleanup();
  }
}

// 7. Non-main scroller checks occlusion once per burst.
{
  const h = createHarness();
  try {
    const other = new FakeEl('div');
    h.setHitTestTarget(other);
    h.fireScroll(other);
    h.flushRaf();
    h.advance(600);
    other.scrollTop = 240;
    h.fireScroll(other);
    h.flushRaf();
    check('non-main scroller checks occlusion once per burst', h.stats.scrollbarHitTests === 1 && h.indicator.style.opacity === '1', {
      statsHits: h.stats.scrollbarHitTests,
      opacity: h.indicator.style.opacity,
    });
  } finally {
    h.cleanup();
  }
}

// 8. Burst rect caching, resize invalidation, integer translate3d, and 2px height hysteresis.
{
  const h = createHarness();
  try {
    const list = new FakeEl('div', { [ATTR_LIST_PANE]: '' });
    list.rect = { top: 40.4, left: 0, right: 320.6, bottom: 440.4, width: 320.6, height: 400 };
    list.clientHeight = 400;
    list.scrollHeight = 1600; // exact height = 100px
    list.scrollTop = 100;

    h.fireScroll(list);
    h.flushRaf();
    check('burst rect cache: first frame measures getBoundingClientRect once', list.rectCalls === 1, list.rectCalls);
    check('uses integer translate3d transform', /^translate3d\(\d+px, \d+px, 0\)$/.test(h.indicator.style.transform), h.indicator.style.transform);
    check('initial rounded height is 100px', h.indicator.style.height === '100px', h.indicator.style.height);

    // Second & third frames in same burst: 0 additional getBoundingClientRect calls.
    // Also test 1px height jitter (1600 -> 1585 gives 100.9 -> rounds to 101, delta 1px < 2px): height NOT rewritten.
    const writesAfterFirst = h.stats.scrollbarIndicatorWrites;
    list.scrollHeight = 1585;
    list.scrollTop = 250;
    h.fireScroll(list);
    h.flushRaf();
    check('burst rect cache: second frame reuses cached rect (0 new reads)', list.rectCalls === 1, list.rectCalls);
    check('height hysteresis: 1px rounded delta does not rewrite indicator.style.height', h.indicator.style.height === '100px' && h.stats.scrollbarIndicatorWrites === writesAfterFirst + 1, {
      height: h.indicator.style.height,
      writesDelta: h.stats.scrollbarIndicatorWrites - writesAfterFirst,
    });

    // >= 2px height change DOES rewrite indicator.style.height.
    list.scrollHeight = 1520; // 400*400/1520 = 105.26 -> 105px (delta 5px >= 2px)
    list.scrollTop = 400;
    h.fireScroll(list);
    h.flushRaf();
    check('height hysteresis: >=2px delta updates indicator.style.height', h.indicator.style.height === '105px', h.indicator.style.height);
    check('burst rect cache: still 1 getBoundingClientRect call in same burst', list.rectCalls === 1, list.rectCalls);

    // Window resize invalidates cached rect immediately.
    h.fireResize();
    list.rect = { top: 40, left: 0, right: 360, bottom: 440, width: 360, height: 400 };
    list.scrollTop = 450;
    h.fireScroll(list);
    h.flushRaf();
    check('resize invalidates cached rect and updates transform x', list.rectCalls === 2 && h.indicator.style.transform.startsWith('translate3d(351px,'), {
      rectCalls: list.rectCalls,
      transform: h.indicator.style.transform,
    });

    // 800ms hide timeout also invalidates cached rect.
    h.advance(800);
    list.scrollTop = 500;
    h.fireScroll(list);
    h.flushRaf();
    check('800ms idle reset invalidates cached rect for next burst', list.rectCalls === 3, list.rectCalls);
  } finally {
    h.cleanup();
  }
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
