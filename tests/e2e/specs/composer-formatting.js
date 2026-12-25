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

// Wait for composer
let composer = null;
for (let i = 0; i < 40; i += 1) {
  composer = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
  if (composer) break;
  await sleep(50);
}
assert(composer, 'composer textbox not found');

const clearBox = async () => {
  composer.focus();
  await sleep(40);
  await sendInput([{ key: 'a', modifiers: ['ctrl'] }, { key: 'Backspace' }]);
  await sleep(40);
};
const boxText = () => (composer.innerText || '').replace(/\u200B/g, '');

// 1. All 6 shortcuts via real CDP keys + toggle unwrap
await clearBox();
await sendInput([{ type: 'hello' }, { key: 'a', modifiers: ['ctrl'] }, { key: 'b', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === '*hello*', `Ctrl+B wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+B unwrap failed: ${JSON.stringify(boxText())}`);

await sendInput([{ key: 'i', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === '_hello_', `Ctrl+I wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 'i', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+I unwrap failed: ${JSON.stringify(boxText())}`);

await sendInput([{ key: 's', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === '~hello~', `Ctrl+Shift+S wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 's', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+Shift+S unwrap failed: ${JSON.stringify(boxText())}`);

await sendInput([{ key: 'Backquote', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === '`hello`', `Ctrl+Backquote wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 'Backquote', modifiers: ['ctrl'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+Backquote unwrap failed: ${JSON.stringify(boxText())}`);

await sendInput([{ key: 'Backquote', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === '```\nhello\n```', `Ctrl+Shift+Backquote wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 'Backquote', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+Shift+Backquote unwrap failed: ${JSON.stringify(boxText())}`);

await sendInput([{ key: 'Period', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === '> hello', `Ctrl+Shift+Period wrap failed: ${JSON.stringify(boxText())}`);
await sendInput([{ key: 'Period', modifiers: ['ctrl', 'shift'] }]);
await sleep(50);
assert(boxText() === 'hello', `Ctrl+Shift+Period unwrap failed: ${JSON.stringify(boxText())}`);

// 2. Bare-key auto-wrap with backtick
await sendInput([{ key: 'a', modifiers: ['ctrl'] }, { key: '`' }]);
await sleep(50);
assert(boxText() === '`hello`', `bare backtick auto-wrap failed: ${JSON.stringify(boxText())}`);
await clearBox();

// 3. Ctrl+B outside composer still toggles sidebar
composer.blur();
document.body.focus();
await sleep(50);
const collapsedBefore = document.documentElement.hasAttribute('data-fmess-sidebar-collapsed');
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(120);
const collapsedAfter = document.documentElement.hasAttribute('data-fmess-sidebar-collapsed');
assert(collapsedAfter !== collapsedBefore, 'Ctrl+B outside composer did not toggle sidebar');
// Restore sidebar
await sendInput([{ key: 'b', modifiers: ['ctrl'] }]);
await sleep(120);

// 4. Ctrl+/ modal shows all 6 formatting rows when enabled
await sendInput([{ key: '/', modifiers: ['ctrl'] }]);
await sleep(160);
const modal = document.getElementById('fmess-shortcut-modal');
assert(modal && modal.getAttribute('data-open') === '1', 'shortcut modal did not open');
const formatIds = [
  'format-bold',
  'format-italic',
  'format-strikethrough',
  'format-code',
  'format-code-block',
  'format-excerpt',
];
const visibleFormatCount = formatIds.filter((id) => modal.querySelector(`[data-shortcut-row="${id}"]`)).length;
assert(visibleFormatCount === 6, `expected 6 formatting rows in modal, got ${visibleFormatCount}`);
await sendInput([{ key: 'Escape' }]);
await sleep(120);

return { ok: true, visibleFormatCount, sidebarToggledOutsideComposer: true };
