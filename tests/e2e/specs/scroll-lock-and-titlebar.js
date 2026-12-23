// Verifies:
// 1. Logged-in chat view locks document root overflow & overscroll-behavior so
//    wheeling over non-scrollable areas (pane dividers, headers) never scrolls
//    or bobs window.scrollY even when a subpixel/2px child would otherwise overflow.
// 2. Inner pane scrollers ([data-fmess-list] / [role="log"]) still scroll normally.
// 3. Logged-out pages do not lock html overflow.
// 4. set_window_chrome IPC is permitted and succeeds from the main Messenger page.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sendInput = async (steps) => {
  const prev = window.__fmessInputDone || 0;
  window.__fmessInputError = null;
  window.__fmessInputRequest = steps;
  const deadline = Date.now() + 8000;
  while ((window.__fmessInputDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('CDP input timed out');
    await sleep(40);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};

const docEl = document.documentElement;
const body = document.body;

// Simulate Facebook's own `html { overflow-y: scroll }` rule so the test
// proves Messa's injected lock (and not the fixture's base CSS) wins.
const fbStyle = document.createElement('style');
fbStyle.textContent = 'html { overflow-y: scroll; overscroll-behavior-y: auto; }';
document.head.append(fbStyle);

assert(docEl.hasAttribute('data-fmess-chats'), 'expected data-fmess-chats on html');
const csDoc = getComputedStyle(docEl);
const csBody = getComputedStyle(body);
assert(csDoc.overflowY === 'hidden', `expected html overflowY=hidden, got ${csDoc.overflowY}`);
assert(csBody.overflowY === 'hidden', `expected body overflowY=hidden, got ${csBody.overflowY}`);
assert(csDoc.overscrollBehaviorY === 'none', `expected html overscrollBehaviorY=none, got ${csDoc.overscrollBehaviorY}`);

// Force a 2px overflow child onto body to reproduce fractional-DPI subpixel overflow.
const probe = document.createElement('div');
probe.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:calc(100vh + 4px);pointer-events:none;';
body.append(probe);

const edge = document.querySelector('.fmess-pane-edge[data-pane="details"]')
  || document.querySelector('.fmess-pane-edge[data-pane="list"]')
  || document.querySelector('[data-fmess-ui="chat-header"]');
assert(edge, 'expected pane edge or chat header');
const er = edge.getBoundingClientRect();
const ex = Math.round(er.left + Math.max(2, er.width / 2));
const ey = Math.round(er.top + Math.min(200, Math.max(10, er.height / 2)));

let rootScrolled = false;
const onRootScroll = () => {
  if (window.scrollY !== 0 || docEl.scrollTop !== 0) rootScrolled = true;
};
window.addEventListener('scroll', onRootScroll, { passive: true });

await sendInput([
  { wheel: [ex, ey, 0, 240] },
  { wait: 80 },
  { wheel: [ex, ey, 0, -240] },
  { wait: 80 },
]);

window.removeEventListener('scroll', onRootScroll);
probe.remove();

assert(!rootScrolled && window.scrollY === 0 && docEl.scrollTop === 0, `root scrolled during wheel: scrollY=${window.scrollY}, docTop=${docEl.scrollTop}`);

// Verify inner messages scroller ([role="log"]) still scrolls normally via wheel.
const log = document.querySelector('[role="log"]');
assert(log, 'expected [role="log"]');
let spacer = null;
if (log.scrollHeight <= log.clientHeight + 20) {
  spacer = document.createElement('div');
  spacer.style.cssText = 'height:1200px;flex-shrink:0;';
  log.append(spacer);
}
const logBefore = log.scrollTop;
const wheelDy = logBefore > 0 ? -240 : 240;
const lr = log.getBoundingClientRect();
await sendInput([
  { wheel: [Math.round(lr.left + lr.width / 2), Math.round(lr.top + lr.height / 2), 0, wheelDy] },
  { wait: 100 },
]);
const logAfter = log.scrollTop;
spacer?.remove();
assert(logAfter !== logBefore, `expected [role="log"] to remain scrollable (before=${logBefore}, after=${logAfter})`);

// Verify logged-out attribute releases the root overflow lock back to Facebook's scroll.
docEl.setAttribute('data-fmess-logged-out', '');
const loggedOutOverflow = getComputedStyle(docEl).overflowY;
docEl.removeAttribute('data-fmess-logged-out');
fbStyle.remove();
assert(loggedOutOverflow === 'scroll', `expected logged-out html overflowY=scroll, got ${loggedOutOverflow}`);

// Verify set_window_chrome IPC command succeeds from the main Messenger page.
await window.__TAURI_INTERNALS__.invoke('set_window_chrome', { r: 28, g: 28, b: 29 });
await window.__TAURI_INTERNALS__.invoke('set_window_chrome', { r: 255, g: 255, b: 255 });

return {
  rootLocked: true,
  rootScrolled,
  innerScrolled: logAfter !== logBefore,
  loggedOutUnlocked: loggedOutOverflow !== 'hidden',
  chromeIpcOk: true,
};
