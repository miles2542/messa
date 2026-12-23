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

assert(document.documentElement.hasAttribute('data-fmess-redact'), 'data-fmess-redact did not persist across reload');
assert(window.__fmessSettings?.redactMode === true, '__fmessSettings.redactMode did not persist across reload');

await sendInput([{ key: 'X', modifiers: ['ctrl', 'shift'] }]);
await sleep(250);
assert(!document.documentElement.hasAttribute('data-fmess-redact'), 'second Ctrl+Shift+X did not clear data-fmess-redact');
assert(window.__fmessSettings?.redactMode === false, 'second Ctrl+Shift+X did not clear __fmessSettings.redactMode');

return {
  ok: true,
  timeOrigin: performance.timeOrigin,
};
