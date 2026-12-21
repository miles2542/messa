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

const input = document.querySelector('[role="navigation"] input[type="search"]');
assert(input, 'sidebar search input missing');
const r = input.getBoundingClientRect();
await sendInput([
  { click: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] },
  { type: 'a' },
]);

let card = null;
let scroller = null;
for (let i = 0; i < 30; i += 1) {
  card = document.querySelector('[data-fmess-ui="search-card"]');
  scroller = document.querySelector('[data-fmess-ui="search-scroller"]');
  if (card && scroller) break;
  await sleep(80);
}
assert(card, 'search-card mark not stamped by dom/marks.ts');
assert(scroller, 'search-scroller mark not stamped by dom/marks.ts');

const searchTop = card.style.getPropertyValue('--fmess-search-top').trim();
assert(searchTop, '--fmess-search-top CSS property not set on search-card');

const cardRect = card.getBoundingClientRect();
const bottomGapPx = Math.round((window.innerHeight - cardRect.bottom) * 100) / 100;
assert(
  Math.abs(bottomGapPx) <= 2,
  `expected search-card to stretch to innerHeight (${window.innerHeight}), got bottom=${cardRect.bottom} (bottomGapPx=${bottomGapPx})`,
);

// Clear and press Escape -> marks & CSS variable must be removed.
await sendInput([{ key: 'Escape' }]);
await sleep(250);

assert(!document.querySelector('[data-fmess-ui="search-card"]'), 'search-card mark remained after Escape');
assert(!document.querySelector('[data-fmess-ui="search-scroller"]'), 'search-scroller mark remained after Escape');
assert(!card.style.getPropertyValue('--fmess-search-top').trim(), '--fmess-search-top remained after Escape');

return {
  innerHeight: window.innerHeight,
  cardTop: Math.round(cardRect.top * 100) / 100,
  cardBottom: Math.round(cardRect.bottom * 100) / 100,
  bottomGapPx,
  searchTop,
  cleanedUp: true,
};
