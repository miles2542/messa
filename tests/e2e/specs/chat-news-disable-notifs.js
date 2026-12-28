const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

let cb = null;
for (let i = 0; i < 40; i += 1) {
  cb = document.querySelector('input[type="checkbox"][data-key="notifications"]');
  if (cb) break;
  await sleep(100);
}
assert(cb, 'notifications checkbox not found in settings.html');
const before = cb.checked;
if (cb.checked) {
  cb.checked = false;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(400);
}

return {
  before,
  after: cb.checked,
};
