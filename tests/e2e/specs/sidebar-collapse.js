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

const listEl = () => document.querySelector('[data-fmess-list]');
const listWidth = () => Math.round(listEl()?.getBoundingClientRect().width ?? -1);
const currentThread = () => location.pathname.match(/^\/messages\/(?:e2ee\/)?t\/([^/]+)/)?.[1] || null;

// Disable motion for deterministic geometry assertions.
window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), motion: 'off', sidebarCollapseMode: null });
await sleep(80);

const initialWidth = listWidth();
assert(initialWidth >= 200, `expected expanded list width >= 200, got ${initialWidth}`);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'should start expanded');

// 1. Apply custom paneWidths.list (420px) and verify it takes effect when expanded
window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), paneWidths: { list: 420 } });
await sleep(80);
const customWidth = listWidth();
assert(Math.abs(customWidth - 420) <= 4, `expected custom pane width ~420, got ${customWidth}`);

// 2. Focus outside composer -> Ctrl+B collapses and expands cleanly
const toggleBtn = document.getElementById('fmess-sidebar-toggle');
assert(toggleBtn, 'header toggle button missing');
toggleBtn.focus();
await sleep(40);
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(120);
assert(document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Ctrl+B outside composer should collapse');
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(120);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Ctrl+B outside composer should expand back');

// 3. Focus inside composer -> Ctrl+B must NOT collapse; Ctrl+Shift+E MUST collapse
const composer = document.querySelector('[role="main"] [contenteditable="true"][role="textbox"]');
assert(composer, 'composer textbox missing');
composer.focus();
await sleep(40);
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(100);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Ctrl+B inside composer should not collapse');

await sendInput([{ key: 'E', modifiers: ['ctrl', 'shift'] }]);
await sleep(120);
assert(document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Ctrl+Shift+E inside composer should collapse');
assert(listEl()?.inert === true, 'hidden collapsed list should be inert');
assert(listWidth() === 0, `expected hidden mode width 0 even with custom paneWidths, got ${listWidth()}`);
assert(sessionStorage.getItem('fmess.sidebarCollapsed') === '1', 'sessionStorage should persist 1');

// 4. Ctrl+2 chat navigation still works while collapsed in hidden mode
const threadBefore = currentThread();
await sendInput([{ key: '2', modifiers: ['ctrl'] }]);
await sleep(120);
const threadAfter = currentThread();
assert(threadAfter && threadAfter !== threadBefore, `Ctrl+2 while collapsed failed: ${threadBefore} -> ${threadAfter}`);

// 5. Ctrl+K while collapsed temporarily expands and focuses search; Escape auto-recollapses
await sendInput([{ key: 'k', modifiers: ['ctrl'] }]);
await sleep(140);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Ctrl+K should temporarily expand sidebar');
assert(listEl()?.inert === false, 'Ctrl+K should clear list.inert before focusing search');
assert(listWidth() >= 200, `expected expanded width during Ctrl+K search, got ${listWidth()}`);
assert(sessionStorage.getItem('fmess.sidebarCollapsed') === '1', 'Ctrl+K must not overwrite persisted collapse state');
const searchInput = document.querySelector('input[type="search"]');
assert(document.activeElement === searchInput, 'Ctrl+K should focus search input');

await sendInput([{ key: 'Escape' }]);
await sleep(140);
assert(document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'Escape should auto-recollapse sidebar');
assert(listWidth() === 0, `expected width 0 after Escape recollapse, got ${listWidth()}`);

// 6. Switch to rail mode -> width ~80px
window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), sidebarCollapseMode: 'rail' });
await sleep(100);
const railWidth = listWidth();
assert(Math.abs(railWidth - 80) <= 4, `expected rail width ~80, got ${railWidth}`);

// 7. Switch to peek mode -> fixed off-screen until left-edge hover
window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), sidebarCollapseMode: 'peek' });
await sleep(100);
assert(document.documentElement.getAttribute('data-fmess-sidebar-mode') === 'peek', 'mode attr should be peek');
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-peek'), 'peek should start hidden');
const hotzone = document.getElementById('fmess-sidebar-hotzone');
assert(hotzone, 'hotzone element missing');
hotzone.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, clientX: 2, clientY: 200 }));
await sleep(80);
assert(document.documentElement.hasAttribute('data-fmess-sidebar-peek'), 'hotzone pointerenter should open peek rail');
await sendInput([{ key: 'Escape' }]);
await sleep(80);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-peek'), 'Escape should close peek rail');

// 8. Click header toggle button -> expands and restores custom paneWidths.list (420px)
toggleBtn.click();
await sleep(120);
assert(!document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'toggle button should expand sidebar');
const restoredWidth = listWidth();
assert(Math.abs(restoredWidth - 420) <= 4, `expected restored custom pane width ~420, got ${restoredWidth}`);

// 9. Collapse again, wait for set_sidebar_collapsed IPC persistence, clear sessionStorage,
//    and reload so the next step proves sidebar_collapsed survives a full reload from settings.json.
toggleBtn.click();
await sleep(250);
assert(document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'), 'should recollapse before reload');
try {
  sessionStorage.removeItem('fmess.sidebarCollapsed');
} catch {}
const origin = performance.timeOrigin;
setTimeout(() => location.reload(), 600);

return {
  initialWidth,
  customWidth,
  railWidth,
  restoredWidth,
  switchedWhileCollapsed: `${threadBefore}->${threadAfter}`,
  origin,
  ok: true,
};
