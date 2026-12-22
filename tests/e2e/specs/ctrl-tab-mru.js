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
    await sleep(30);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};

const currentThread = () => location.pathname.match(/^\/messages\/(?:e2ee\/)?t\/([^/]+)/)?.[1] || null;
const waitForLink = async (id) => {
  for (let i = 0; i < 40; i += 1) {
    const link = [...document.querySelectorAll('[role="grid"] [role="row"] a[href*="/messages/"]')].find((a) =>
      (a.getAttribute('href') || a.href || '').includes(`/t/${id}`),
    );
    if (link) return link;
    await sleep(50);
  }
  const found = [...document.querySelectorAll('a[href*="/messages/"]')].map((a) => a.getAttribute('href'));
  throw new Error(`chat link ${id} missing (found=${JSON.stringify(found)})`);
};
const clickThread = async (id) => {
  const link = await waitForLink(id);
  const r = link.getBoundingClientRect();
  await sendInput([{ click: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] }]);
  await sleep(100);
  assert(currentThread() === id, `expected thread ${id} after click, got ${currentThread()}`);
};

// Seed MRU order: 200002 -> 200004 -> 200003 (so MRU is [200003, 200004, 200002, 200005])
await clickThread('200002');
await clickThread('200004');
await clickThread('200003');

// 1. Quick single Ctrl+Tab tap: instant A<->B switch with zero HUD flicker
let hudSeenDuringQuickTap = false;
const quickObs = new MutationObserver(() => {
  if (document.getElementById('fmess-mru-switcher')) hudSeenDuringQuickTap = true;
});
quickObs.observe(document.documentElement, { childList: true });

await sendInput([
  { keyDown: 'Control', modifiers: ['ctrl'] },
  { key: 'Tab', modifiers: ['ctrl'] },
  { keyUp: 'Control' },
]);
await sleep(120);
quickObs.disconnect();

assert(!hudSeenDuringQuickTap, 'HUD flickered during quick Ctrl+Tab tap');
assert(currentThread() === '200004', `quick tap 1 expected 200004, got ${currentThread()}`);

// Flip right back A<->B
await sendInput([
  { keyDown: 'Control', modifiers: ['ctrl'] },
  { key: 'Tab', modifiers: ['ctrl'] },
  { keyUp: 'Control' },
]);
await sleep(120);
assert(currentThread() === '200003', `quick tap 2 expected 200003, got ${currentThread()}`);

// 2. Hold Ctrl past 150ms -> HUD appears; step to 3rd entry; release Ctrl -> single navigation
await sendInput([
  { keyDown: 'Control', modifiers: ['ctrl'] },
  { key: 'Tab', modifiers: ['ctrl'] },
]);
await sleep(220);

const hud = document.getElementById('fmess-mru-switcher');
assert(hud && hud.getAttribute('data-open') === '1', 'HUD did not appear after holding Ctrl past delay');
assert(currentThread() === '200003', 'navigated prematurely before Ctrl release');
const items1 = [...hud.querySelectorAll('.fmess-mru-item')];
assert(items1.length >= 3, `expected >= 3 HUD items, got ${items1.length}`);
assert(items1[1].getAttribute('aria-selected') === 'true', 'index 1 should be selected after first Tab');

// Step forward once more while holding Ctrl -> selects index 2 (200002)
await sendInput([{ key: 'Tab', modifiers: ['ctrl'] }]);
await sleep(80);
assert(currentThread() === '200003', 'still should not navigate before Ctrl release');
const items2 = [...document.getElementById('fmess-mru-switcher').querySelectorAll('.fmess-mru-item')];
assert(items2[2].getAttribute('aria-selected') === 'true', 'index 2 should be selected after second Tab');

// Release Ctrl -> HUD unmounts and navigates once to 200002
await sendInput([{ keyUp: 'Control' }]);
await sleep(120);
assert(!document.getElementById('fmess-mru-switcher'), 'HUD did not unmount on Ctrl release');
assert(currentThread() === '200002', `expected 200002 after Ctrl release, got ${currentThread()}`);

// 3. Escape cancels active HUD without navigating
await sendInput([
  { keyDown: 'Control', modifiers: ['ctrl'] },
  { key: 'Tab', modifiers: ['ctrl'] },
]);
await sleep(200);
assert(document.getElementById('fmess-mru-switcher'), 'HUD should be open before Escape');
await sendInput([
  { key: 'Escape', modifiers: ['ctrl'] },
  { keyUp: 'Control' },
]);
await sleep(100);
assert(!document.getElementById('fmess-mru-switcher'), 'HUD did not close on Escape');
assert(currentThread() === '200002', `Escape should not navigate, got ${currentThread()}`);

// 4. Privacy modes: redactMode + hideAvatars inside HUD
window.__fmessApplySettings({ ...(window.__fmessSettings || {}), redactMode: true });
await sleep(80);
await sendInput([
  { keyDown: 'Control', modifiers: ['ctrl'] },
  { key: 'Tab', modifiers: ['ctrl'] },
]);
await sleep(200);
const redactHud = document.getElementById('fmess-mru-switcher');
assert(redactHud && redactHud.getAttribute('data-redacted') === '1', 'HUD missing data-redacted=1 in redactMode');
assert(redactHud.querySelectorAll('img').length === 0, 'HUD rendered <img> in redactMode');
const redactedTitleEl = redactHud.querySelector('.fmess-mru-title');
const redactedFill = getComputedStyle(redactedTitleEl).webkitTextFillColor;
assert(
  redactedFill === 'rgba(0, 0, 0, 0)' || redactedFill === 'transparent',
  `expected transparent redacted HUD title fill, got ${redactedFill}`,
);

// Switch to hideAvatars only while HUD is open -> live syncPrivacy()
window.__fmessApplySettings({ ...(window.__fmessSettings || {}), redactMode: false, hideAvatars: true });
await sleep(80);
assert(redactHud.querySelectorAll('img').length === 0, 'HUD rendered <img> in hideAvatars mode');
const firstInitial = redactHud.querySelector('.fmess-mru-avatar')?.textContent?.trim();
assert(firstInitial && firstInitial.length === 1, `expected single initial in hideAvatars mode, got ${JSON.stringify(firstInitial)}`);

await sendInput([
  { key: 'Escape', modifiers: ['ctrl'] },
  { keyUp: 'Control' },
]);
window.__fmessApplySettings({ ...(window.__fmessSettings || {}), redactMode: false, hideAvatars: false });
await sleep(80);

// 5. Linear Ctrl+Shift+] preserved (from 200002 -> 200003 in list order)
await sendInput([{ key: 'BracketRight', modifiers: ['ctrl', 'shift'] }]);
await sleep(120);
assert(currentThread() === '200003', `Ctrl+Shift+] expected linear 200003, got ${currentThread()}`);

return {
  quickTapNoFlicker: !hudSeenDuringQuickTap,
  hudItemCount: items1.length,
  escapeCancelled: true,
  redactChecked: true,
  hideAvatarsChecked: true,
  linearPreserved: true,
};
