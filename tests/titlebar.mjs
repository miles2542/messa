// Unit tests for titlebar color parsing/resolution/sync (features/titlebar.ts)
// and root scroll-lock layout CSS (features/layout.ts).
// `node tests/titlebar.mjs`
import { installLayout } from '../src-tauri/src/inject/features/layout.ts';
import { installTitlebar, parseCssRgb, resolveTitlebarRgb } from '../src-tauri/src/inject/features/titlebar.ts';
import { ATTR_CHATS, ATTR_DARK, ATTR_LOGGED_OUT, ATTR_MEDIA } from '../src-tauri/src/inject/theme/contract.ts';

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

const eqRgb = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

// 1. parseCssRgb
check('hex 6-digit', eqRgb(parseCssRgb('#1c1c1d'), [28, 28, 29]), parseCssRgb('#1c1c1d'));
check('hex 3-digit', eqRgb(parseCssRgb('#fff'), [255, 255, 255]), parseCssRgb('#fff'));
check('rgb comma syntax', eqRgb(parseCssRgb('rgb(235, 235, 235)'), [235, 235, 235]), parseCssRgb('rgb(235, 235, 235)'));
check(
  'rgba opaque',
  eqRgb(parseCssRgb('rgba(34, 38, 43, 1)'), [34, 38, 43]),
  parseCssRgb('rgba(34, 38, 43, 1)'),
);
check(
  'rgb modern space syntax',
  eqRgb(parseCssRgb('rgb(22 23 23 / 100%)'), [22, 23, 23]),
  parseCssRgb('rgb(22 23 23 / 100%)'),
);
check('rgba transparent rejected', parseCssRgb('rgba(0, 0, 0, 0)') === null, parseCssRgb('rgba(0, 0, 0, 0)'));
check('rgba semi-transparent rejected', parseCssRgb('rgba(255, 255, 255, 0.5)') === null, parseCssRgb('rgba(255, 255, 255, 0.5)'));
check('invalid string rejected', parseCssRgb('transparent') === null && parseCssRgb('') === null, parseCssRgb('transparent'));
check('out-of-range rejected', parseCssRgb('rgb(256, 0, 0)') === null, parseCssRgb('rgb(256, 0, 0)'));

// 2. resolveTitlebarRgb precedence
function makeMockDom({ attrs = {}, rootBg = 'rgba(0, 0, 0, 0)', bodyBg = 'rgb(255, 255, 255)', vars = {}, fmessDark = false } = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const root = {
    hasAttribute: (k) => attrMap.has(k),
    setAttribute: (k, v) => attrMap.set(k, v),
    removeAttribute: (k) => attrMap.delete(k),
    toggleAttribute: (k, force) => {
      const on = force === undefined ? !attrMap.has(k) : Boolean(force);
      if (on) attrMap.set(k, '');
      else attrMap.delete(k);
      return on;
    },
    append: () => {},
  };
  const body = {};
  const doc = { documentElement: root, body };
  const win = {
    __fmessDark: fmessDark,
    getComputedStyle(el) {
      if (el === root) {
        return {
          backgroundColor: rootBg,
          getPropertyValue: (name) => vars[name] ?? '',
        };
      }
      if (el === body) {
        return {
          backgroundColor: bodyBg,
          getPropertyValue: () => '',
        };
      }
      return { backgroundColor: 'rgba(0, 0, 0, 0)', getPropertyValue: () => '' };
    },
  };
  return { doc, win, root };
}

{
  const { doc, win } = makeMockDom({ attrs: { [ATTR_MEDIA]: '' }, bodyBg: 'rgb(255, 255, 255)' });
  check('media viewer forces black chrome', eqRgb(resolveTitlebarRgb(doc, win), [0, 0, 0]), resolveTitlebarRgb(doc, win));
}
{
  const { doc, win } = makeMockDom({
    bodyBg: 'rgb(255, 255, 255)',
    vars: { '--fmess-titlebar-bg': '#e5e7eb' },
  });
  check('custom --fmess-titlebar-bg overrides body', eqRgb(resolveTitlebarRgb(doc, win), [229, 231, 235]), resolveTitlebarRgb(doc, win));
}
{
  const { doc, win } = makeMockDom({ bodyBg: 'rgb(22, 23, 23)' });
  check('opaque body bg used directly', eqRgb(resolveTitlebarRgb(doc, win), [22, 23, 23]), resolveTitlebarRgb(doc, win));
}
{
  const { doc, win } = makeMockDom({
    bodyBg: 'rgba(0, 0, 0, 0)',
    rootBg: 'rgba(0, 0, 0, 0)',
    vars: { '--surface-background': '#22262b' },
  });
  check('falls back to --surface-background when body transparent', eqRgb(resolveTitlebarRgb(doc, win), [34, 38, 43]), resolveTitlebarRgb(doc, win));
}
{
  const { doc, win } = makeMockDom({
    attrs: { [ATTR_DARK]: '' },
    bodyBg: 'rgba(0, 0, 0, 0)',
    rootBg: 'rgba(0, 0, 0, 0)',
  });
  check('falls back to dark splash color when ATTR_DARK set', eqRgb(resolveTitlebarRgb(doc, win), [28, 28, 29]), resolveTitlebarRgb(doc, win));
}

// 3. installTitlebar deduplication & reactive updates
{
  const { doc, win, root } = makeMockDom({ bodyBg: 'rgb(255, 255, 255)' });
  const invokes = [];
  const rafQueue = [];
  let observerCb = null;
  win.MutationObserver = class {
    constructor(cb) {
      observerCb = cb;
    }
    observe() {}
  };
  win.addEventListener = () => {};
  win.matchMedia = () => ({ addEventListener: () => {} });

  const rt = {
    win,
    doc,
    withRoot: (fn) => fn(root),
    requestAnimationFrame: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    invoke: (cmd, args) => {
      invokes.push({ cmd, args });
      return Promise.resolve();
    },
  };

  const handle = installTitlebar(rt);
  while (rafQueue.length) rafQueue.shift()();
  check('initial sync invokes set_window_chrome with white', invokes.length === 1 && invokes[0].cmd === 'set_window_chrome' && invokes[0].args.r === 255, invokes);

  // Calling sync again without color change must not re-invoke IPC.
  handle.sync();
  while (rafQueue.length) rafQueue.shift()();
  check('unchanged color is deduplicated', invokes.length === 1, invokes);

  // Opening media viewer triggers MutationObserver -> black chrome.
  root.setAttribute(ATTR_MEDIA, '');
  observerCb?.();
  while (rafQueue.length) rafQueue.shift()();
  check('media viewer mutation updates chrome to black', invokes.length === 2 && invokes[1].args.r === 0 && invokes[1].args.g === 0 && invokes[1].args.b === 0, invokes);

  // Closing media viewer restores white chrome.
  root.removeAttribute(ATTR_MEDIA);
  observerCb?.();
  while (rafQueue.length) rafQueue.shift()();
  check('closing media viewer restores white chrome', invokes.length === 3 && invokes[2].args.r === 255, invokes);
}

// 4. installLayout emits root scroll lock scoped to logged-in chats
{
  const styles = [];
  const root = {
    toggleAttribute: () => {},
    append: (el) => styles.push(el.textContent),
  };
  const rt = {
    win: { addEventListener: () => {} },
    doc: {
      documentElement: root,
      createElement: () => ({ textContent: '' }),
    },
    currentUserId: () => '10001',
    onCurrentUserReady: () => {},
    withRoot: (fn) => fn(root),
  };
  installLayout(rt);
  const css = styles.join('\n');
  check(
    'layout locks root overflow on logged-in chats',
    css.includes(`html[${ATTR_CHATS}]:not([${ATTR_LOGGED_OUT}])`) &&
      /overflow:\s*hidden\s*!important/.test(css) &&
      /overscroll-behavior:\s*none\s*!important/.test(css),
    css.slice(0, 400),
  );
}

const failed = results.filter((line) => line.startsWith('FAIL'));
for (const line of results) console.log(line);
if (failed.length) process.exit(1);
