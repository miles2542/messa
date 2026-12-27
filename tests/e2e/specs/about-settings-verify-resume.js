// Synthetic E2E step 4 (Settings window after suspend + About reopen): verifies
// Settings resumed cleanly directly on #sec-about.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

for (let i = 0; i < 30; i += 1) {
  const nav = document.querySelector('.nav-item[data-target="sec-about"]');
  if (nav?.classList.contains('active')) break;
  await sleep(100);
}
const nav = document.querySelector('.nav-item[data-target="sec-about"]');
const aboutSec = document.getElementById('sec-about');
const version = document.getElementById('about-version')?.textContent?.trim() || '';
const bodyRect = document.body.getBoundingClientRect();
assert(nav?.classList.contains('active'), 'reopened Settings did not activate #sec-about');
assert(aboutSec && !aboutSec.hidden, 'reopened Settings #sec-about hidden');
assert(version.length > 0, 'reopened Settings #about-version empty');
assert(bodyRect.width > 100 && bodyRect.height > 100, `reopened Settings collapsed: ${bodyRect.width}x${bodyRect.height}`);

return {
  ok: true,
  version,
  activeTarget: nav.dataset.target,
};
