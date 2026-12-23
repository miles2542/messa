// Unit tests for Splash Screen (default 3-layer SVG, custom-icon fallback,
// slow-boot EN/VI caption, motion override, and .done teardown) and Offline
// Fallback (ui/index.html structure, copy, motion override, and retry wiring).
// `node tests/splash-and-offline.mjs`
import { readFileSync } from 'node:fs';
import { installSplash } from '../src-tauri/src/inject/features/splash.ts';

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

function makeFakeElement(tag) {
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    innerHTML: '',
    textContent: '',
    isConnected: false,
    children,
    classList: {
      add: (c) => classes.add(c),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    append: (...nodes) => {
      for (const n of nodes) {
        n.isConnected = true;
        children.push(n);
      }
    },
    remove: () => {
      el.isConnected = false;
      const idx = children.indexOf(el);
      if (idx >= 0) children.splice(idx, 1);
    },
  };
  return el;
}

function makeSplashWorld({ customIcon = false, lang = 'en', motion = null, dark = false } = {}) {
  const timers = [];
  let nextId = 1;
  let hasRow = false;
  let pinnedReady = false;
  const root = makeFakeElement('html');
  const created = [];

  const doc = {
    documentElement: root,
    createElement: (tag) => {
      const el = makeFakeElement(tag);
      created.push(el);
      return el;
    },
    querySelector: (sel) => {
      if (sel === '[role="grid"] [role="row"]' && hasRow) return {};
      return null;
    },
  };

  const win = {
    opener: null,
    __fmessSplashLogo: 'data:image/png;base64,AAA=',
    __fmessCustomIcon: customIcon,
    __fmessDark: dark,
    __fmessSettings: { lang, motion },
  };

  const rt = {
    win,
    doc,
    loc: { pathname: '/messages/t/123' },
    say: (en, vi) => (lang === 'vi' ? vi : en),
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, fn, ms, cleared: false, fired: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    requestAnimationFrame: (fn) => {
      const id = nextId++;
      timers.push({ id, fn, ms: 16, cleared: false, fired: false });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    withRoot: (fn) => fn(root),
  };

  const handle = installSplash(rt, { isPinnedReady: () => pinnedReady });
  return {
    root,
    created,
    timers,
    handle,
    setReady: () => {
      hasRow = true;
      pinnedReady = true;
      handle.notifyReady();
    },
    fireByMs: (ms) => {
      for (const t of timers) {
        if (!t.cleared && !t.fired && t.ms === ms) {
          t.fired = true;
          t.fn();
        }
      }
    },
  };
}

// 1. Default SVG splash + motion="on" + slow-boot EN caption + clean .done teardown
{
  const w = makeSplashWorld({ customIcon: false, lang: 'en', motion: 'on', dark: true });
  const style = w.created.find((e) => e.tagName === 'STYLE');
  const splash = w.created.find((e) => e.id === 'fmess-splash');
  check(
    'default splash renders 3-layer SVG, wordmark, and ribbon',
    Boolean(
      splash &&
        splash.innerHTML.includes('fmess-splash-svg') &&
        splash.innerHTML.includes('fmess-splash-word') &&
        splash.innerHTML.includes('fmess-splash-ribbon') &&
        !splash.innerHTML.includes('fmess-splash-custom'),
    ),
    splash?.innerHTML.slice(0, 120),
  );
  check(
    'motion="on" propagates to #fmess-splash[data-motion="on"] and CSS guards reduced-motion',
    splash?.getAttribute('data-motion') === 'on' &&
      Boolean(style?.textContent.includes(':not([data-motion="on"])')),
    splash?.getAttribute('data-motion'),
  );
  w.fireByMs(2200);
  check(
    'slow-boot timer sets data-slow-boot="true" with EN caption',
    splash?.getAttribute('data-slow-boot') === 'true' &&
      Boolean(splash?.innerHTML.includes('Opening your chats…')),
    splash?.getAttribute('data-slow-boot'),
  );
  w.setReady();
  check('ready adds .done immediately', Boolean(splash?.classList.contains('done')), true);
  w.fireByMs(280);
  check(
    '.done exit removes splash and style after 280ms',
    splash?.isConnected === false && style?.isConnected === false,
    { splashConnected: splash?.isConnected, styleConnected: style?.isConnected },
  );
}

// 2. Custom-icon fallback + VI slow-boot caption
{
  const w = makeSplashWorld({ customIcon: true, lang: 'vi', motion: 'off', dark: false });
  const splash = w.created.find((e) => e.id === 'fmess-splash');
  check(
    'custom-icon splash renders <img> fallback without 3-layer SVG',
    Boolean(
      splash &&
        splash.innerHTML.includes('fmess-splash-custom') &&
        splash.innerHTML.includes('data:image/png;base64,AAA=') &&
        !splash.innerHTML.includes('fmess-splash-svg'),
    ),
    splash?.innerHTML.slice(0, 120),
  );
  check(
    'VI slow-boot caption and motion="off" set',
    splash?.getAttribute('data-motion') === 'off' &&
      Boolean(splash?.innerHTML.includes('Đang mở cuộc trò chuyện…')),
    splash?.getAttribute('data-motion'),
  );
}

// 3. Offline fallback ui/index.html checks
{
  const offlineHtml = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  check(
    'offline fallback has Dormant Quartz + color crystal layers and parted arcs',
    offlineHtml.includes('crystal-layer--quartz') &&
      offlineHtml.includes('crystal-layer--color') &&
      offlineHtml.includes('off-dual-arc'),
    true,
  );
  check(
    'offline fallback includes EN/VI copy, Enter shortcut, motion override, and Tauri preflight/retry wiring',
    offlineHtml.includes("You're offline") &&
      offlineHtml.includes('Đang ngoại tuyến') &&
      offlineHtml.includes("e.key === 'Enter'") &&
      offlineHtml.includes('data-fmess-motion') &&
      offlineHtml.includes("invoke('check_connection')") &&
      offlineHtml.includes("invoke('open_messages')") &&
      offlineHtml.includes('visibilitychange') &&
      offlineHtml.includes('document.hidden'),
    true,
  );
}

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
