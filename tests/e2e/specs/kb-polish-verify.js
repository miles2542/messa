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

// Wait for live settings patch to propagate to main window
for (let i = 0; i < 30; i += 1) {
  if (
    window.__fmessSettings?.shortcutHintDelayMs === 0 &&
    window.__fmessSettings?.hideSidebarToggle === true
  ) {
    break;
  }
  await sleep(80);
}
assert(
  window.__fmessSettings?.shortcutHintDelayMs === 0,
  `expected shortcutHintDelayMs=0 in main, got ${JSON.stringify(window.__fmessSettings?.shortcutHintDelayMs)}`,
);
assert(
  window.__fmessSettings?.hideSidebarToggle === true,
  `expected hideSidebarToggle=true in main, got ${JSON.stringify(window.__fmessSettings?.hideSidebarToggle)}`,
);

// 1. Holding Ctrl when delay=0 (Off) must show 0 badges
await sendInput([{ keyDown: 'Control', modifiers: ['ctrl'] }]);
await sleep(320);
const badgesWhileOff = document.querySelectorAll('.fmess-jump-badge').length;
await sendInput([{ keyUp: 'Control' }]);
await sleep(100);
assert(badgesWhileOff === 0, `expected 0 badges when shortcutHintDelayMs=0, got ${badgesWhileOff}`);

// 2. Sidebar toggle buttons stay hidden, while Ctrl+Shift+E still collapses & expands sidebar
const headerBtn = document.getElementById('fmess-sidebar-toggle');
assert(!headerBtn || headerBtn.hidden === true, 'header sidebar toggle should be hidden');

const wasCollapsed = document.documentElement.hasAttribute('data-fmess-sidebar-collapsed');
await sendInput([{ key: 'E', modifiers: ['ctrl', 'shift'] }]);
await sleep(200);
const afterToggle = document.documentElement.hasAttribute('data-fmess-sidebar-collapsed');
assert(afterToggle !== wasCollapsed, 'Ctrl+Shift+E did not toggle sidebar while toggle button is hidden');

const floatBtn = document.getElementById('fmess-sidebar-toggle-float');
assert(!floatBtn || floatBtn.hidden === true, 'floating sidebar toggle should remain hidden');

// Restore sidebar state
await sendInput([{ key: 'E', modifiers: ['ctrl', 'shift'] }]);
await sleep(180);

return {
  ok: true,
  badgesWhileOff,
  headerHidden: !headerBtn || headerBtn.hidden === true,
  floatHidden: !floatBtn || floatBtn.hidden === true,
  keyboardToggleWorked: afterToggle !== wasCollapsed,
};
