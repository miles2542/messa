// Synthetic E2E step 2 (Settings window): verifies initial jump to #sec-about,
// MIT attribution + links, then moves to #sec-general with an active search
// filter while keeping Settings open for step 3 to re-jump via the About route.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

let initialVersion = '';
for (let i = 0; i < 40; i += 1) {
  const nav = document.querySelector('.nav-item[data-target="sec-about"]');
  const ver = document.getElementById('about-version')?.textContent?.trim() || '';
  if (nav?.classList.contains('active') && ver.length > 0) {
    initialVersion = ver;
    break;
  }
  await sleep(100);
}
assert(initialVersion.length > 0, 'Settings did not open directly onto #sec-about');

const aboutSec = document.getElementById('sec-about');
assert(aboutSec && !aboutSec.hidden, '#sec-about missing or hidden');
assert(
  aboutSec.textContent.includes('Based on fMess by Toan Ho (MIT)'),
  'MIT attribution to fMess / Toan Ho missing in #sec-about',
);
const links = [...aboutSec.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
assert(
  links.includes('https://github.com/miles2542/messa'),
  `Messa GitHub link missing: ${JSON.stringify(links)}`,
);
assert(
  links.includes('https://github.com/toanbku/fmess'),
  `Upstream fMess link missing: ${JSON.stringify(links)}`,
);

// Move to another section and apply a search filter while leaving Settings open.
const generalNav = document.querySelector('.nav-item[data-target="sec-general"]');
generalNav?.click();
const search = document.getElementById('search');
assert(search, '#search missing');
search.value = 'font';
search.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(100);
assert(aboutSec.hidden, '#sec-about should be filtered out by search="font"');

return {
  ok: true,
  version: initialVersion,
  linkCount: links.length,
};
