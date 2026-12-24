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

// Verify Ctrl+/ hides the 6 composer formatting rows when disabled
await sendInput([{ key: '/', modifiers: ['ctrl'] }]);
await sleep(160);
const modal = document.getElementById('fmess-shortcut-modal');
assert(modal && modal.getAttribute('data-open') === '1', 'shortcut modal did not open');
const hiddenCheck = modal.querySelectorAll('[data-shortcut-row^="format-"]').length;
assert(hiddenCheck === 0, `expected 0 format-* rows when disabled, got ${hiddenCheck}`);
await sendInput([{ key: 'Escape' }]);
await sleep(120);

// Verify Ctrl+B inside composer does NOT format when disabled
const composer = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(composer, 'composer missing');
composer.focus();
await sleep(40);
await sendInput([{ type: 'plain' }, { key: 'a', modifiers: ['ctrl'] }, { key: 'b', modifiers: ['ctrl'] }]);
await sleep(60);
const text = (composer.innerText || '').replace(/\u200B/g, '');
assert(text === 'plain', `Ctrl+B should not format when disabled, got ${JSON.stringify(text)}`);
await sendInput([{ key: 'a', modifiers: ['ctrl'] }, { key: 'Backspace' }]);

return { ok: true, formatRowsWhenDisabled: hiddenCheck };
