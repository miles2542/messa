// Synthetic E2E step 4 (Settings window, already open): verifies About cleared
// search and jumped back to #sec-about, then triggers Escape (hide + suspend).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const search = document.getElementById('search');
const aboutSec = document.getElementById('sec-about');
for (let i = 0; i < 30; i += 1) {
  const nav = document.querySelector('.nav-item[data-target="sec-about"]');
  if (search?.value === '' && aboutSec && !aboutSec.hidden && nav?.classList.contains('active')) {
    break;
  }
  await sleep(100);
}
assert(search?.value === '', 'Search was not cleared when jumping to About while open');
assert(aboutSec && !aboutSec.hidden, '#sec-about remained hidden after jumping to About');
assert(
  document.querySelector('.nav-item[data-target="sec-about"]')?.classList.contains('active'),
  'About nav item not active after jumping while open',
);

// Trigger Escape close shortly after returning so probe/mod.rs captures our result first.
setTimeout(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}, 500);

return { ok: true, jumpedWhileOpen: true };
