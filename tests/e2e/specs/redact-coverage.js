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

// Wait for 08-panes/09-marks to stamp data-fmess-ui="details".
let details = null;
for (let i = 0; i < 30; i += 1) {
  details = document.querySelector('[data-fmess-ui="details"]');
  if (details) break;
  await sleep(100);
}
assert(details, 'details sidebar was not marked with data-fmess-ui="details"');

// Seed an account name attribute to verify redaction clears and restores it.
document.documentElement.setAttribute('data-fmess-name', 'Test User');

// Open sidebar search so [role="listbox"] [role="option"] exists in DOM.
const sidebarSearch = document.querySelector('[role="navigation"] input[type="search"]');
assert(sidebarSearch, 'sidebar search input missing');
const sr = sidebarSearch.getBoundingClientRect();
await sendInput([
  { click: [Math.round(sr.left + sr.width / 2), Math.round(sr.top + sr.height / 2)] },
  { type: 'a' },
]);
await sleep(150);
const searchOptions = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
assert(searchOptions.length > 0, 'sidebar search listbox options missing');

// Enable Redact Mode via __fmessApplySettings.
window.__fmessApplySettings({ ...(window.__fmessSettings || {}), redactMode: true });
await sleep(250);

const html = document.documentElement;
assert(html.hasAttribute('data-fmess-redact'), 'html[data-fmess-redact] missing');
const avatarVar = getComputedStyle(html).getPropertyValue('--fmess-avatar').trim();
assert(avatarVar.includes('linear-gradient'), `expected --fmess-avatar masked, got ${JSON.stringify(avatarVar)}`);
assert(html.getAttribute('data-fmess-name') === '', `expected data-fmess-name cleared, got ${JSON.stringify(html.getAttribute('data-fmess-name'))}`);

// Verify sidebar search options are visually redacted (transparent color).
const optLabel = searchOptions[0].querySelector('[dir="auto"]');
assert(optLabel, 'search option label missing');
const optColor = getComputedStyle(optLabel).webkitTextFillColor;
assert(optColor === 'rgba(0, 0, 0, 0)' || optColor === 'transparent', `expected search option redacted, got ${optColor}`);

// Verify Details search positive h3 hits get data-fmess-redact-item while aria-expanded accordions do NOT.
const detailSearch = details.querySelector('input[type="search"]');
assert(detailSearch, 'details search input missing');
const resultButtons = [...details.querySelectorAll('.fx-details-result[role="button"]')];
assert(resultButtons.length > 0, 'details search result rows missing');
const redactItemCount = resultButtons.filter((b) => b.hasAttribute('data-fmess-redact-item')).length;
assert(redactItemCount === resultButtons.length, `expected ${resultButtons.length} data-fmess-redact-item hits, got ${redactItemCount}`);

const accordions = [...details.querySelectorAll('[role="button"][aria-expanded]')];
assert(accordions.length >= 2, 'details accordion buttons missing');
const redactedAccordions = accordions.filter((b) => b.hasAttribute('data-fmess-redact-item')).length;
assert(redactedAccordions === 0, `expected 0 accordions redacted, got ${redactedAccordions}`);

// Disable Redact Mode and verify complete cleanup + name restoration.
window.__fmessApplySettings({ ...(window.__fmessSettings || {}), redactMode: false });
await sleep(250);

assert(!html.hasAttribute('data-fmess-redact'), 'data-fmess-redact was not removed');
assert(html.getAttribute('data-fmess-name') === 'Test User', `expected data-fmess-name restored to 'Test User', got ${JSON.stringify(html.getAttribute('data-fmess-name'))}`);
const leftoverRedactItems = document.querySelectorAll('[data-fmess-redact-item]').length;
const leftoverUnredact = document.querySelectorAll('[data-fmess-unredact]').length;
assert(leftoverRedactItems === 0, `leftover data-fmess-redact-item count: ${leftoverRedactItems}`);
assert(leftoverUnredact === 0, `leftover data-fmess-unredact count: ${leftoverUnredact}`);
const optColorAfter = getComputedStyle(optLabel).webkitTextFillColor;
assert(optColorAfter !== 'rgba(0, 0, 0, 0)' && optColorAfter !== 'transparent', `search option remained redacted after disable: ${optColorAfter}`);

return {
  avatarVar,
  searchOptionCount: searchOptions.length,
  optColorRedacted: optColor,
  optColorRestored: optColorAfter,
  redactItemCount,
  accordionCount: accordions.length,
  redactedAccordions,
  leftoverRedactItems,
  leftoverUnredact,
  nameRestored: html.getAttribute('data-fmess-name'),
};
