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

// 1. Trigger reply bar, verify Escape dismisses it and preserves composer focus.
const replyBtn = document.querySelector('[role="log"] .fx-msg-action-btn');
assert(replyBtn, 'reply button missing');
const replyRect = replyBtn.getBoundingClientRect();
await sendInput([{ click: [Math.round(replyRect.left + replyRect.width / 2), Math.round(replyRect.top + replyRect.height / 2)] }]);
await sleep(120);

const textbox = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(textbox, 'composer textbox missing');
assert(document.querySelector('.fx-reply-bar'), 'reply bar did not appear');
assert(document.activeElement === textbox, 'composer textbox not focused when reply started');

await sendInput([{ key: 'Escape' }]);
await sleep(150);
assert(!document.querySelector('.fx-reply-bar'), 'Escape did not dismiss reply bar');
assert(document.activeElement === textbox, 'Escape did not preserve composer focus after dismissing reply');

// 2. Open emoji picker via real CDP click, press Escape, verify focus restored
//    even after fixture's intentional 30ms focus bounce back to trigger (#88).
const trigger = document.querySelector('[role="main"] [role="region"] [role="button"][aria-expanded]');
assert(trigger, 'picker trigger button missing');
const trigRect = trigger.getBoundingClientRect();
await sendInput([{ click: [Math.round(trigRect.left + trigRect.width / 2), Math.round(trigRect.top + trigRect.height / 2)] }]);
await sleep(120);

assert(trigger.getAttribute('aria-expanded') === 'true', 'picker trigger aria-expanded not true');
assert(document.querySelector('.fx-picker-dialog'), 'picker dialog did not open');

await sendInput([{ key: 'Escape' }]);
// Wait past the fixture's 30ms focus bounce AND the 150ms guard window.
await sleep(220);

assert(!document.querySelector('.fx-picker-dialog'), 'Escape did not close picker dialog');
assert(trigger.getAttribute('aria-expanded') === 'false', 'picker trigger aria-expanded did not reset');
assert(
  document.activeElement === textbox,
  `composer focus lost after picker Escape + 30ms trigger bounce (activeElement=${document.activeElement?.tagName}.${document.activeElement?.className})`,
);

return {
  replyDismissed: true,
  replyKeptFocus: true,
  pickerClosed: true,
  focusSurvivedBounce: true,
  activeTag: document.activeElement?.tagName || '',
  activeRole: document.activeElement?.getAttribute?.('role') || '',
};
