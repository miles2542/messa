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

// Wait for chat rows & composer to be ready
for (let i = 0; i < 40; i += 1) {
  if (
    document.querySelector('[role="grid"] [role="row"] a[href*="/messages/"]') &&
    document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]')
  ) {
    break;
  }
  await sleep(50);
}

// 1. Ctrl+/ opens the keyboard shortcuts modal, Esc closes it cleanly
await sendInput([{ key: '/', modifiers: ['ctrl'] }]);
await sleep(160);
const modal = document.getElementById('fmess-shortcut-modal');
assert(modal && modal.getAttribute('data-open') === '1', 'Ctrl+/ did not open shortcut modal');
const rows = modal.querySelectorAll('.sm-row');
assert(rows.length >= 19, `expected >= 19 shortcut rows, got ${rows.length}`);
assert(modal.querySelector('[data-shortcut-action="toggle-sidebar"]'), 'missing toggle-sidebar row in shortcut modal');

// 2. Click-to-rebind "Jump to message box" (focus-composer) to Ctrl+Shift+L, verify Reset defaults
const focusBtn = modal.querySelector('[data-shortcut-action="focus-composer"]');
assert(focusBtn, 'missing focus-composer rebind button');
const fbRect = focusBtn.getBoundingClientRect();
await sendInput([{ click: [Math.round(fbRect.left + fbRect.width / 2), Math.round(fbRect.top + fbRect.height / 2)] }]);
await sleep(80);
assert(
  modal.querySelector('[data-shortcut-action="focus-composer"]')?.getAttribute('data-recording') === '1',
  'focus-composer did not enter recording state',
);

await sendInput([{ key: 'L', modifiers: ['ctrl', 'shift'] }]);
await sleep(100);
const reboundBtn = modal.querySelector('[data-shortcut-action="focus-composer"]');
assert(
  reboundBtn && reboundBtn.textContent.includes('Shift') && reboundBtn.textContent.includes('L'),
  `expected rebound chord, got ${reboundBtn?.textContent}`,
);

const resetBtn = modal.querySelector('.sm-reset');
assert(resetBtn, 'Reset defaults button should be rendered after rebinding');

// Close modal with Esc
await sendInput([{ key: 'Escape' }]);
await sleep(220);
assert(modal.getAttribute('data-open') !== '1', 'Esc did not close shortcut modal');

// 3. Rebound Ctrl+Shift+L jumps focus to composer
document.body.focus();
const composer = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(composer, 'composer missing');
composer.blur();
assert(document.activeElement !== composer, 'composer should be blurred before shortcut test');
await sendInput([{ key: 'L', modifiers: ['ctrl', 'shift'] }]);
await sleep(80);
assert(document.activeElement === composer || composer.contains(document.activeElement), 'rebound Ctrl+Shift+L did not focus composer');

// Re-open modal and reset defaults
await sendInput([{ key: '/', modifiers: ['ctrl'] }]);
await sleep(160);
const resetRect = document.querySelector('#fmess-shortcut-modal .sm-reset').getBoundingClientRect();
await sendInput([{ click: [Math.round(resetRect.left + resetRect.width / 2), Math.round(resetRect.top + resetRect.height / 2)] }]);
await sleep(100);
assert(!document.querySelector('#fmess-shortcut-modal .sm-reset'), 'Reset defaults should disappear after resetting');
await sendInput([{ key: 'Escape' }]);
await sleep(220);

// 4. Default Ctrl+L and bare Esc fallback both focus composer
composer.blur();
await sendInput([{ key: 'l', modifiers: ['ctrl'] }]);
await sleep(80);
assert(document.activeElement === composer || composer.contains(document.activeElement), 'Ctrl+L did not focus composer');

composer.blur();
await sendInput([{ key: 'Escape' }]);
await sleep(80);
assert(document.activeElement === composer || composer.contains(document.activeElement), 'Esc fallback did not focus composer');

// 5. Alt+Down / Alt+Up navigate chat list
if (!currentThread()) {
  await sendInput([{ key: 'ArrowDown', modifiers: ['alt'] }]);
  await sleep(120);
}
const startThread = currentThread();
assert(startThread, 'expected active thread before Alt+Down navigation check');
await sendInput([{ key: 'ArrowDown', modifiers: ['alt'] }]);
await sleep(120);
const nextThread = currentThread();
assert(nextThread && nextThread !== startThread, `Alt+Down did not switch chat (stayed on ${startThread})`);
await sendInput([{ key: 'ArrowUp', modifiers: ['alt'] }]);
await sleep(120);
assert(currentThread() === startThread, `Alt+Up did not return to ${startThread} (got ${currentThread()})`);

// 6. Ctrl+Shift+A opens account menu with Keyboard shortcuts row; closed menu does not block Esc refocus
await sendInput([{ key: 'A', modifiers: ['ctrl', 'shift'] }]);
await sleep(120);
const accMenu = document.getElementById('fmess-account-menu');
assert(accMenu && accMenu.getAttribute('data-open') === '1', 'Ctrl+Shift+A did not open account menu');
assert(accMenu.textContent.includes('Keyboard shortcuts'), 'Account menu missing Keyboard shortcuts row');
await sendInput([{ key: 'Escape' }]);
await sleep(120);
assert(accMenu.getAttribute('data-open') === '0', 'Esc did not close account menu');
document.body.focus();
composer.blur();
assert(document.activeElement !== composer, 'composer should be blurred after closing account menu');
await sendInput([{ key: 'Escape' }]);
await sleep(80);
assert(
  document.activeElement === composer || composer.contains(document.activeElement),
  'closed #fmess-account-menu[data-open="0"] blocked Esc composer refocus',
);

// 7. Hold Ctrl >220ms shows 1..9 badges on sidebar chat rows; release clears them
await sendInput([{ keyDown: 'Control', modifiers: ['ctrl'] }]);
await sleep(280);
const badges = document.querySelectorAll('.fmess-jump-badge');
assert(badges.length >= 2, `expected >= 2 hold-Ctrl badges, got ${badges.length}`);
assert(badges[0].textContent === '1', `expected first badge "1", got ${badges[0].textContent}`);
await sendInput([{ keyUp: 'Control' }]);
await sleep(160);
assert(document.querySelectorAll('.fmess-jump-badge').length === 0, 'hold-Ctrl badges did not clear on keyup');

// 8. Ctrl+Shift+X toggles redactMode via scoped set_privacy_toggle IPC (persisted across reload in step 1)
assert(!document.documentElement.hasAttribute('data-fmess-redact'), 'redactMode should start off');
await sendInput([{ key: 'X', modifiers: ['ctrl', 'shift'] }]);
await sleep(250);
assert(document.documentElement.hasAttribute('data-fmess-redact'), 'Ctrl+Shift+X did not set data-fmess-redact');
assert(window.__fmessSettings?.redactMode === true, 'Ctrl+Shift+X did not update __fmessSettings.redactMode');

const origin = performance.timeOrigin;
setTimeout(() => location.reload(), 600);

return {
  ok: true,
  shortcutRows: rows.length,
  badgesShown: badges.length,
  origin,
};
